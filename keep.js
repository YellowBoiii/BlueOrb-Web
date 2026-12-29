// Copies the player's game into the browser's private folder, so it can be played again without its file or a network.
const BLOCK = 8 << 20;
onmessage = async ({ data: { file, name } }) => {
  let access = null, folder = null;
  try {
    folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('games', { create: true });
    access = await (await folder.getFileHandle(name, { create: true })).createSyncAccessHandle();
    access.truncate(0);
    for (let at = 0; at < file.size;) {
      const block = new Uint8Array(await file.slice(at, at + BLOCK).arrayBuffer());
      if (!block.length || access.write(block, { at }) !== block.length) throw new DOMException('', 'QuotaExceededError');
      at += block.length;
      postMessage({ done: at / file.size });
    }
    access.flush();
    access.close();
    postMessage({ kept: true });
  } catch (error) {
    try { access?.close(); await folder?.removeEntry(name); } catch { /* nothing was written */ }
    postMessage({ error: error.name === 'QuotaExceededError' ? 'place' : String(error.message || error.name) });
  }
};
