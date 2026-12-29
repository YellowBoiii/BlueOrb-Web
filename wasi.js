// The few system calls the emulator makes, answered from memory: a small file tree, the clock and the threads.
// Only the emulation worker has files; the other threads get the clock, random bytes and stderr.

const OK = 0, BADF = 8, EXIST = 20, INVAL = 28, ISDIR = 31, NOENT = 44, NOSYS = 52, NOTDIR = 54, NOTEMPTY = 55;
const ROM_BLOCK = 256 * 1024, ROM_BLOCKS = 96;

// The player's ROM, read from disk a block at a time, never whole.
export class RomFile {
  constructor(file) {
    this.file = file;
    this.size = file.size;
    this.reader = new FileReaderSync();
    this.blocks = new Map();
    this.bytesRead = 0;
  }
  block(index) {
    let block = this.blocks.get(index);
    if (block) {
      this.blocks.delete(index);
    } else {
      const at = index * ROM_BLOCK;
      block = new Uint8Array(this.reader.readAsArrayBuffer(this.file.slice(at, at + ROM_BLOCK)));
      this.bytesRead += block.length;
      if (this.blocks.size >= ROM_BLOCKS) this.blocks.delete(this.blocks.keys().next().value);
    }
    this.blocks.set(index, block);
    return block;
  }
  read(at, out) {
    let done = 0;
    while (done < out.length && at < this.size) {
      // a long read goes straight to its place, without pushing the cache out
      if (out.length - done >= ROM_BLOCK * 4) {
        const end = Math.min(this.size, at + (out.length - done));
        const data = new Uint8Array(this.reader.readAsArrayBuffer(this.file.slice(at, end)));
        this.bytesRead += data.length;
        out.set(data, done);
        return done + data.length;
      }
      const block = this.block(Math.floor(at / ROM_BLOCK));
      const from = at % ROM_BLOCK;
      const count = Math.min(out.length - done, block.length - from);
      if (count <= 0) break;
      out.set(block.subarray(from, from + count), done);
      done += count;
      at += count;
    }
    return done;
  }
}

// A file kept in memory, in a buffer that grows by doubling.
class MemoryFile {
  constructor(data) {
    this.data = data || new Uint8Array(0);
    this.size = this.data.length;
    this.modified = Date.now();
  }
  read(at, out) {
    const count = Math.max(0, Math.min(out.length, this.size - at));
    if (count) out.set(this.data.subarray(at, at + count));
    return count;
  }
  resize(size) {
    if (size > this.data.length) {
      const grown = new Uint8Array(Math.max(size, this.data.length * 2, 1024));
      grown.set(this.data.subarray(0, this.size));
      this.data = grown;
    }
    if (size < this.size) this.data.fill(0, size, this.size);
    this.size = size;
    this.modified = Date.now();
  }
  write(at, bytes) {
    if (at + bytes.length > this.size) this.resize(at + bytes.length);
    this.data.set(bytes, at);
    this.modified = Date.now();
  }
  bytes() {
    return this.data.slice(0, this.size);
  }
}

// The file tree: paths have no leading slash, "" is the root.
export class Files {
  constructor() {
    this.files = new Map();
    this.folders = new Set(['']);
    this.changed = new Set(); // paths written or removed since the page last saved them
  }
  addFolder(path) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) this.folders.add(parts.slice(0, i).join('/'));
  }
  add(path, data) {
    const cut = path.lastIndexOf('/');
    if (cut > 0) this.addFolder(path.slice(0, cut));
    this.files.set(path, data instanceof Uint8Array ? new MemoryFile(data) : data);
  }
  children(folder) {
    const start = folder ? folder + '/' : '';
    const own = (path) => path.startsWith(start) && path.length > start.length && !path.slice(start.length).includes('/');
    const names = [];
    for (const path of this.folders) if (own(path)) names.push([path.slice(start.length), 3]);
    for (const path of this.files.keys()) if (own(path)) names.push([path.slice(start.length), 4]);
    return names;
  }
}

export function wasi({ memory, env = {}, files = null, spawn = () => -1, gl = null, jit = null, print = console.log }) {
  let bytes, view;
  const refresh = () => {
    if (!bytes || bytes.buffer !== memory.buffer) {
      bytes = new Uint8Array(memory.buffer);
      view = new DataView(memory.buffer);
    }
  };
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  const text = (at, len) => { refresh(); return decoder.decode(bytes.slice(at, at + len)); };
  const u32 = (at, value) => { refresh(); view.setUint32(at, value, true); };
  const u64 = (at, value) => { refresh(); view.setBigUint64(at, BigInt(value), true); };
  const variables = Object.entries(env).map(([key, value]) => encoder.encode(`${key}=${value}\0`));
  const handles = new Map([[3, { path: '', folder: true }]]);
  let nextHandle = 4, line = '';
  const block = new Int32Array(new SharedArrayBuffer(4));

  const full = (fd, at, len) => {
    const base = handles.get(fd);
    if (!base) return null;
    const parts = base.path ? base.path.split('/') : [];
    for (const part of text(at, len).split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return parts.join('/');
  };
  const stat = (out, folder, size, modified = 0) => {
    refresh();
    bytes.fill(0, out, out + 64);
    view.setUint8(out + 16, folder ? 3 : 4);
    view.setBigUint64(out + 24, 1n, true);
    view.setBigUint64(out + 32, BigInt(size), true);
    for (const at of [40, 48, 56]) view.setBigUint64(out + at, BigInt(modified) * 1000000n, true);
  };
  const vectors = (at, count) => {
    refresh();
    const list = [];
    for (let i = 0; i < count; i++) list.push([view.getUint32(at + i * 8, true), view.getUint32(at + i * 8 + 4, true)]);
    return list;
  };
  const readAt = (handle, at, iovs, count) => {
    let done = 0;
    for (const [to, len] of vectors(iovs, count)) {
      const got = handle.node.read(at + done, bytes.subarray(to, to + len));
      done += got;
      if (got < len) break;
    }
    return done;
  };
  const writeAt = (handle, at, iovs, count) => {
    let done = 0;
    for (const [from, len] of vectors(iovs, count)) {
      handle.node.write(at + done, bytes.subarray(from, from + len));
      done += len;
    }
    files.changed.add(handle.path);
    return done;
  };
  const opened = (fd) => {
    const handle = handles.get(fd);
    return handle && handle.node ? handle : null;
  };

  const calls = {
    args_sizes_get: (count, size) => { u32(count, 0); u32(size, 0); return OK; },
    args_get: () => OK,
    environ_sizes_get: (count, size) => {
      u32(count, variables.length);
      u32(size, variables.reduce((sum, v) => sum + v.length, 0));
      return OK;
    },
    environ_get: (list, at) => {
      refresh();
      variables.forEach((v, i) => { u32(list + i * 4, at); bytes.set(v, at); at += v.length; });
      return OK;
    },
    clock_res_get: (id, out) => { u64(out, 1000); return OK; },
    clock_time_get: (id, precision, out) => {
      const now = id === 0 ? Date.now() : performance.timeOrigin + performance.now();
      u64(out, BigInt(Math.round(now * 1000)) * 1000n);
      return OK;
    },
    random_get: (at, len) => {
      const random = crypto.getRandomValues(new Uint8Array(Math.min(len, 65536)));
      refresh();
      for (let done = 0; done < len; done += random.length) bytes.set(random.subarray(0, Math.min(random.length, len - done)), at + done);
      return OK;
    },
    sched_yield: () => OK,
    proc_exit: (code) => { throw new Error(`the emulator stopped (${code})`); },
    poll_oneoff: (input, output, count, done) => {
      refresh();
      // only sleeps are asked for
      let wait = Infinity;
      for (let i = 0; i < count; i++) {
        const at = input + i * 48;
        if (view.getUint8(at + 8) !== 0) return NOSYS;
        let nanos = Number(view.getBigUint64(at + 24, true));
        if (view.getUint16(at + 40, true) & 1) {
          const id = view.getUint32(at + 16, true);
          nanos -= (id === 0 ? Date.now() : performance.timeOrigin + performance.now()) * 1e6;
        }
        wait = Math.min(wait, nanos / 1e6);
      }
      if (wait > 0 && wait < Infinity) Atomics.wait(block, 0, 0, wait);
      refresh();
      bytes.fill(0, output, output + 32);
      bytes.set(bytes.slice(input, input + 8), output);
      u32(done, 1);
      return OK;
    },
    fd_write: (fd, iovs, count, out) => {
      if (fd === 1 || fd === 2) {
        let done = 0;
        for (const [at, len] of vectors(iovs, count)) { line += text(at, len); done += len; }
        const lines = line.split('\n');
        line = lines.pop();
        for (const l of lines) print(l);
        u32(out, done);
        return OK;
      }
      const handle = opened(fd);
      if (!handle || !handle.node.write) return BADF;
      if (handle.append) handle.at = handle.node.size;
      const done = writeAt(handle, handle.at, iovs, count);
      handle.at += done;
      u32(out, done);
      return OK;
    },
    fd_pwrite: (fd, iovs, count, at, out) => {
      const handle = opened(fd);
      if (!handle || !handle.node.write) return BADF;
      u32(out, writeAt(handle, Number(at), iovs, count));
      return OK;
    },
    fd_read: (fd, iovs, count, out) => {
      const handle = opened(fd);
      if (!handle) return BADF;
      const done = readAt(handle, handle.at, iovs, count);
      handle.at += done;
      u32(out, done);
      return OK;
    },
    fd_pread: (fd, iovs, count, at, out) => {
      const handle = opened(fd);
      if (!handle) return BADF;
      u32(out, readAt(handle, Number(at), iovs, count));
      return OK;
    },
    fd_seek: (fd, offset, whence, out) => {
      const handle = opened(fd);
      if (!handle) return BADF;
      const at = Number(offset) + (whence === 0 ? 0 : whence === 1 ? handle.at : handle.node.size);
      if (at < 0) return INVAL;
      handle.at = at;
      u64(out, at);
      return OK;
    },
    fd_tell: (fd, out) => { const handle = opened(fd); if (!handle) return BADF; u64(out, handle.at); return OK; },
    fd_close: (fd) => (handles.delete(fd) ? OK : BADF),
    fd_sync: () => OK,
    fd_datasync: () => OK,
    fd_advise: () => OK,
    fd_allocate: () => OK,
    fd_fdstat_set_flags: (fd, flags) => { const handle = handles.get(fd); if (handle) handle.append = !!(flags & 1); return OK; },
    fd_fdstat_get: (fd, out) => {
      const handle = handles.get(fd);
      if (!handle && fd > 2) return BADF;
      refresh();
      bytes.fill(0, out, out + 24);
      view.setUint8(out, fd <= 2 ? 2 : handle.folder ? 3 : 4);
      view.setUint16(out + 2, handle && handle.append ? 1 : 0, true);
      view.setBigUint64(out + 8, 0xFFFFFFFFn, true);
      view.setBigUint64(out + 16, 0xFFFFFFFFn, true);
      return OK;
    },
    fd_filestat_get: (fd, out) => {
      const handle = handles.get(fd);
      if (!handle) return BADF;
      stat(out, handle.folder, handle.folder ? 0 : handle.node.size, handle.node?.modified);
      return OK;
    },
    fd_filestat_set_size: (fd, size) => {
      const handle = opened(fd);
      if (!handle || !handle.node.resize) return BADF;
      handle.node.resize(Number(size));
      files.changed.add(handle.path);
      return OK;
    },
    fd_filestat_set_times: () => OK,
    fd_prestat_get: (fd, out) => { if (fd !== 3 || !files) return BADF; u32(out, 0); u32(out + 4, 1); return OK; },
    fd_prestat_dir_name: (fd, at) => { refresh(); bytes[at] = 47; return OK; },
    fd_readdir: (fd, at, len, cookie, out) => {
      const handle = handles.get(fd);
      if (!handle || !handle.folder) return NOTDIR;
      if (cookie === 0n || !handle.list) handle.list = files.children(handle.path);
      refresh();
      let used = 0;
      for (let i = Number(cookie); i < handle.list.length && used < len; i++) {
        const [name, kind] = handle.list[i];
        const raw = encoder.encode(name);
        const entry = new Uint8Array(24 + raw.length), head = new DataView(entry.buffer);
        head.setBigUint64(0, BigInt(i + 1), true);
        head.setBigUint64(8, BigInt(i + 1), true);
        head.setUint32(16, raw.length, true);
        head.setUint8(20, kind);
        entry.set(raw, 24);
        const part = entry.subarray(0, len - used);
        bytes.set(part, at + used);
        used += part.length;
      }
      u32(out, used);
      return OK;
    },
    path_open: (fd, look, at, len, flags, rights, inheriting, fdflags, out) => {
      const path = full(fd, at, len);
      if (path === null) return BADF;
      const create = flags & 1, folder = flags & 2, exclusive = flags & 4, truncate = flags & 8;
      let handle;
      if (files.folders.has(path)) {
        if (create && exclusive) return EXIST;
        handle = { path, folder: true };
      } else {
        if (folder) return files.files.has(path) ? NOTDIR : NOENT;
        let node = files.files.get(path);
        if (node && create && exclusive) return EXIST;
        if (!node) {
          if (!create) return NOENT;
          if (!files.folders.has(path.slice(0, Math.max(0, path.lastIndexOf('/'))))) return NOENT;
          node = new MemoryFile();
          files.files.set(path, node);
          files.changed.add(path);
        }
        if (truncate && node.resize) { node.resize(0); files.changed.add(path); }
        handle = { path, node, at: 0, append: !!(fdflags & 1) };
      }
      handles.set(nextHandle, handle);
      u32(out, nextHandle++);
      return OK;
    },
    path_filestat_get: (fd, look, at, len, out) => {
      const path = full(fd, at, len);
      if (path === null) return BADF;
      if (files.folders.has(path)) { stat(out, true, 0); return OK; }
      const node = files.files.get(path);
      if (!node) return NOENT;
      stat(out, false, node.size, node.modified);
      return OK;
    },
    path_filestat_set_times: () => OK,
    path_create_directory: (fd, at, len) => {
      const path = full(fd, at, len);
      if (files.folders.has(path) || files.files.has(path)) return EXIST;
      if (!files.folders.has(path.slice(0, Math.max(0, path.lastIndexOf('/'))))) return NOENT;
      files.folders.add(path);
      files.changed.add(path + '/');
      return OK;
    },
    path_remove_directory: (fd, at, len) => {
      const path = full(fd, at, len);
      if (!files.folders.has(path)) return NOENT;
      if (files.children(path).length) return NOTEMPTY;
      files.folders.delete(path);
      files.changed.add(path + '/');
      return OK;
    },
    path_unlink_file: (fd, at, len) => {
      const path = full(fd, at, len);
      if (files.folders.has(path)) return ISDIR;
      if (!files.files.delete(path)) return NOENT;
      files.changed.add(path);
      return OK;
    },
    path_rename: (fd, at, len, toFd, toAt, toLen) => {
      const from = full(fd, at, len), to = full(toFd, toAt, toLen);
      if (files.files.has(from)) {
        files.files.set(to, files.files.get(from));
        files.files.delete(from);
        files.changed.add(from).add(to);
        return OK;
      }
      if (!files.folders.has(from)) return NOENT;
      for (const path of [...files.folders]) {
        if (path === from || path.startsWith(from + '/')) {
          files.folders.delete(path);
          files.folders.add(to + path.slice(from.length));
          files.changed.add(path + '/').add(to + path.slice(from.length) + '/');
        }
      }
      for (const [path, node] of [...files.files]) {
        if (path.startsWith(from + '/')) {
          files.files.delete(path);
          files.files.set(to + path.slice(from.length), node);
          files.changed.add(path).add(to + path.slice(from.length));
        }
      }
      return OK;
    },
  };
  const preview1 = new Proxy(calls, { get: (all, name) => all[name] || ((...args) => { print(`missing call ${String(name)}`); return NOSYS; }) });
  return { wasi_snapshot_preview1: preview1, wasi: { 'thread-spawn': spawn }, env: { memory }, gl: { run: gl ? gl.run : () => {} }, jit: jit || { compile() {}, free() {} } };
}
