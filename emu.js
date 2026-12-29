// The emulation worker: runs the game, draws both screens, feeds the sound ring and keeps the saves.
import { Files, RomFile, wasi } from './wasi.js';
import { renderer } from './gl.js';
import * as storage from './storage.js';
import * as S from './shared.js';

// graphics drawn by the processor, when the browser can't or may not use the graphics card
const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render|software/i;
const FRAME = 1000 * 4481136 / 268111856;
let game, gpu, memory, files, control, contexts, images, counters, samples, instance;
let threadsReady = null;
let running = false, keyboardOpen = false;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

// Biggest memory the browser agrees to reserve, phones often refuse 2 GiB.
function reserve() {
  for (const maximum of [32768, 24576, 16384]) {
    try { return new WebAssembly.Memory({ initial: 1024, maximum, shared: true }); } catch (error) { console.warn(error); }
  }
  throw new Error('Ce navigateur ne donne pas assez de mémoire au jeu.');
}

async function start(options) {
  const { rom, threads, language, name, consoleId, title } = options;
  ({ control, counters, samples } = options);
  memory = reserve();
  if (options.gpu !== false) {
    const fragment = await (await fetch(new URL('./raster.glsl', import.meta.url))).text();
    gpu = renderer({ memory, fragment, canvases: options.canvases, scale: options.scale });
    if (gpu && options.adapt && SOFTWARE.test(gpu.name)) gpu.resize(1);
  }
  if (!gpu) {
    // no WebGL2: the processor draws, slowly
    contexts = options.canvases.map((canvas) => canvas.getContext('2d', { alpha: false }));
    images = [new ImageData(400, 240), new ImageData(320, 240)];
  }
  files = new Files();
  files.addFolder('data/user/savedata');
  for (const [path, data] of await storage.under('data/')) files.add(path, data);
  files.add('rom/game.3ds', new RomFile(rom));

  const env = {
    RAYON_NUM_THREADS: String(threads),
    RUST_MIN_STACK: String(2 << 20),
    UTC_OFFSET_SECONDS: String(-new Date().getTimezoneOffset() * 60),
    // the drawing's vertices are worked out on another thread while the game goes on
    ZAKURO_SHADE_AHEAD: gpu && threads > 1 ? '1' : '0',
    ...options.env,
  };
  // the threads are made before the game starts, a busy worker cannot make any
  const module = await WebAssembly.compileStreaming(fetch(new URL("./zakuro.wasm", import.meta.url)));
  const slots = threads + 4, table = new Int32Array(new SharedArrayBuffer(slots * 16));
  // by the page: Safari on iPhone does not load a worker made by a worker
  await new Promise((done) => { threadsReady = done; postMessage({ kind: 'threads', slots, start: { module, memory, table, env } }); });
  let lastThread = 0;
  const spawn = (argument) => {
    for (let slot = 0; slot < table.length; slot += 4) {
      if (Atomics.compareExchange(table, slot, 0, 1) === 0) {
        Atomics.store(table, slot + 1, ++lastThread);
        Atomics.store(table, slot + 2, argument);
        Atomics.store(table, slot, 2);
        Atomics.notify(table, slot);
        return lastThread;
      }
    }
    return -1;
  };
  instance = await WebAssembly.instantiate(module, wasi({ memory, jit: translator(), env, files, spawn, gl: gpu, print: (line) => console.warn(line) }));
  game = instance.exports;
  game._initialize();
  give(`/rom/game.3ds\n${name}`);
  if (game.start(language, BigInt(consoleId)) !== 0) throw new Error(text());
  if (gpu) game.use_gpu();
  if (options.skin) await wear(options.skin);
  adapt = options.adapt === true;
  calm = 5;
  running = true;
  postMessage({ kind: 'started', software: !gpu || SOFTWARE.test(gpu.name), memory: memory.buffer.byteLength, title, gpu: gpu && gpu.name });
  loop();
}

// the player's own model in place of the hero, '' for the hero
async function wear(name) {
  const data = name ? await storage.read(`skins/${name}`) : '';
  let error = data === undefined ? 'fichier introuvable' : '';
  if (!error) {
    give(data);
    if (game.wear()) error = text();
  }
  postMessage({ kind: 'skin', name, error });
}

// compiles in the background what the game's most used code got translated to, on this computer only
function translator() {
  let imports, table;
  const free = (first, count) => { for (let i = first; i < first + count; i++) table.set(i, null); };
  const compile = (ticket, at, length, count) => {
    if (!imports) {
      table = game.__indirect_function_table;
      imports = { e: { m: memory, r1: game.jit_read8, r2: game.jit_read16, r4: game.jit_read32, w1: game.jit_write8, w2: game.jit_write16, w4: game.jit_write32, s: game.jit_step } };
    }
    WebAssembly.instantiate(new Uint8Array(memory.buffer).slice(at >>> 0, (at >>> 0) + length), imports).then(({ instance }) => {
      const first = table.grow(count);
      for (let i = 0; i < count; i++) table.set(first + i, instance.exports[i]);
      if (!game.jit_ready(ticket, first)) free(first, count);
    }).catch((error) => { console.warn(error); game.jit_ready(ticket, 0); });
  };
  return { compile, free };
}

function give(value) {
  const raw = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const at = game.inbox(raw.length) >>> 0;
  new Uint8Array(memory.buffer).set(raw, at);
}

function text() {
  const at = game.text_ptr() >>> 0;
  return new TextDecoder().decode(new Uint8Array(memory.buffer).slice(at, at + game.text_len()));
}

function draw() {
  for (const which of [0, 1]) {
    if (gpu && game.present(which)) continue;
    const at = game.screen(which) >>> 0;
    if (!at) continue;
    if (gpu) { gpu.picture(which, new Uint8Array(memory.buffer, at, (which ? 320 : 400) * 240 * 4)); continue; }
    const image = images[which];
    image.data.set(new Uint8Array(memory.buffer, at, image.data.length));
    contexts[which].putImageData(image, 0, 0);
  }
}

function play() {
  const count = game.sound_len(), at = game.sound_ptr() >>> 0;
  if (!count || Atomics.load(control, S.MUTED)) return;
  const source = new Int16Array(memory.buffer, at, count * 2);
  let write = Atomics.load(counters, 0);
  const room = S.RING - ((write - Atomics.load(counters, 1)) | 0);
  // with no one listening the ring stays full, and what does not fit is dropped
  for (let i = 0; i < Math.min(count, room - 1); i++, write++) {
    const to = (write % S.RING) * 2;
    samples[to] = source[i * 2] / 32768;
    samples[to + 1] = source[i * 2 + 1] / 32768;
  }
  Atomics.store(counters, 0, write);
}

// Stores what the game wrote once it stops writing for a moment, all at once.
// the console's own files, and those of the multiplayer modules
const KEPT = /^data\/(user\/|coop_zones\/|blueorb-)/;
let quietFrames = 0, storing = Promise.resolve();
function keep(now = false) {
  if (!files.changed.size) { quietFrames = 0; return storing; }
  if (!now && ++quietFrames < 20) return storing;
  quietFrames = 0;
  const changes = [];
  for (const path of files.changed) {
    if (!KEPT.test(path) || path.endsWith('/')) continue;
    const node = files.files.get(path);
    changes.push([path, node ? node.bytes() : null]);
  }
  files.changed.clear();
  if (changes.length) {
    storing = storing.then(() => storage.writeAll(changes)).then(
      () => postMessage({ kind: 'saved', paths: changes.map(([path]) => path) }),
      (error) => postMessage({ kind: 'failed', error: `La sauvegarde n'a pas pu être gardée : ${error}` }),
    );
  }
  return storing;
}

// playing together: the page holds the data channels, bytes for and from each member pass by here
let together = false, members = new Set(), told = '';
function exchange() {
  for (const id of members) {
    const size = game.room_take(id);
    if (size) {
      const at = game.room_out() >>> 0, data = new Uint8Array(memory.buffer).slice(at, at + size).buffer;
      postMessage({ kind: 'bytes', id, data }, [data]);
    }
    if (!game.room_linked(id)) { members.delete(id); postMessage({ kind: 'unlink', id }); }
  }
  const now = game.room_state(), state = text();
  if (now === 2) { together = false; members.clear(); postMessage({ kind: 'room-over', why: state }); }
  else if (state !== told) { told = state; postMessage({ kind: 'together', state: JSON.parse(state) }); }
}
function room({ what, nick, most }) {
  members = new Set(what === 'join' ? [0] : []);
  told = '';
  if (what === 'leave') { game.room_leave(); together = false; return; }
  give(nick);
  what === 'open' ? game.room_open(most) : game.room_join();
  together = true;
}

// Lowers the sharpness by a step when this computer's graphics can't follow, down to the console's own, never below.
const SLOW = 45; // milliseconds the GPU is behind at which pictures start to come late
let lags = [], bad = [], adapt = false, calm = 0, pictures = 0, skipped = 0;
function watchGpu() {
  const lag = gpu.lag();
  if (lag !== null) lags.push(lag);
}
function judge(cpu, fps) {
  const middle = lags.sort((a, b) => a - b)[lags.length >> 1] ?? 0;
  lags = [];
  const missed = (gpu.counts.skipped - skipped) / Math.max(1, gpu.counts.pictures - pictures);
  ({ pictures, skipped } = gpu.counts);
  if (calm > 0) { calm--; return middle; }
  // behind for the graphics' sake: not when the processor alone takes the time
  bad.push((missed > .05 && cpu < 12) || middle > SLOW || (fps < 54 && cpu < 12 && middle > 25));
  if (bad.length > 5) bad.shift();
  if (adapt && gpu.scale() > 1 && bad.filter(Boolean).length >= 3) { sharpen(gpu.scale() - 1); postMessage({ kind: 'scale', scale: gpu.scale() }); }
  return middle;
}
function sharpen(scale) {
  if (!gpu) return;
  gpu.resize(scale);
  bad = [];
  calm = 3;
}

const channel = new MessageChannel();
let resume = null;
channel.port1.onmessage = () => { const next = resume; resume = null; next(); };
const breathe = () => new Promise((done) => { resume = done; channel.port2.postMessage(0); });

async function loop() {
  let due = performance.now(), frames = 0, busy = 0, drawing = 0, slowest = 0, since = due, shown = 0, gpuTime = 0;
  while (running) {
    if (Atomics.load(control, S.PAUSED) || keyboardOpen) {
      await keep(true);
      if (together) { game.room_pump(); exchange(); }
      await new Promise((done) => setTimeout(done, 50));
      due = since = performance.now();
      lags = [];
      calm = 2;
      frames = busy = drawing = slowest = shown = 0;
      continue;
    }
    const speed = Atomics.load(control, S.SPEED) || 1; // -1 runs with no limit
    const x = Atomics.load(control, S.CIRCLE_X) / 1000, y = Atomics.load(control, S.CIRCLE_Y) / 1000;
    game.set_input(Atomics.load(control, S.BUTTONS), x, y, Atomics.load(control, S.TOUCH_X), Atomics.load(control, S.TOUCH_Y));
    const started = performance.now();
    const outcome = game.frame();
    const ran = performance.now();
    if (outcome) {
      running = false;
      game.status();
      await keep(true);
      postMessage({ kind: 'stopped', outcome, status: text() });
      return;
    }
    if (speed === 1) play();
    frames++;
    busy += ran - started;
    slowest = Math.max(slowest, ran - started);
    due += speed > 0 ? FRAME / speed : 0;
    // a picture is skipped when late, but one out of four always goes up
    const late = speed < 0 ? frames % 4 !== 0 : ran > due + FRAME && frames % 4 !== 0;
    if (!late) { draw(); shown++; }
    if (gpu) {
      game.end_drawing();
      watchGpu();
      // the game keeps its speed, with fewer pictures
      game.late(speed > 0 && !gpu.mustDraw() && (ran > due + FRAME * 1.5 || gpu.behind()) ? 1 : 0);
    }
    if (together) exchange();
    drawing += performance.now() - ran;
    if (game.keyboard()) {
      keyboardOpen = true;
      postMessage({ kind: 'keyboard', request: JSON.parse(text()) });
    }
    keep();
    const now = performance.now();
    if (now - since >= 1000) {
      const lag = gpu ? judge(busy / frames, frames * 1000 / (now - since)) : 0;
      postMessage({ kind: 'speed', lag, scale: gpu ? gpu.scale() : 1, fps: frames * 1000 / (now - since), shown: shown * 1000 / (now - since), busy: busy / frames, drawing: drawing / frames, ...(gpu ? gpu.counts : {}), slowest, gpu: (game.drawing_time() - gpuTime) / frames, memory: memory.buffer.byteLength });
      frames = busy = drawing = slowest = shown = 0;
      gpuTime = game.drawing_time();
      since = now;
    }
    // far behind, the lost time is let go
    if (speed < 0 || now > due + 100) due = now;
    const ahead = due - now;
    if (ahead > 6) await new Promise((done) => setTimeout(done, ahead - 5));
    const left = due - performance.now();
    if (left > 0) Atomics.wait(sleeper, 0, 0, left);
    await breathe();
  }
}

onmessage = async ({ data }) => {
  try {
    if (data.kind === 'threads') { threadsReady(); return; }
    if (data.kind === 'start') await start(data);
    else if (data.kind === 'keyboard') {
      give(data.text);
      if (game.answer_keyboard(data.button)) { keyboardOpen = false; postMessage({ kind: 'keyboard-done' }); }
      else postMessage({ kind: 'keyboard-refused' });
    } else if (data.kind === 'scale') { adapt = data.adapt; sharpen(data.scale); }
    else if (data.kind === 'wear') { if (running) await wear(data.name); }
    else if (data.kind === 'bytes') { if (running && members.has(data.id)) { give(new Uint8Array(data.data)); game.room_feed(data.id); } }
    else if (data.kind === 'act') { if (running) { give(data.text); game.room_act(); } }
    else if (data.kind === 'room') { if (running) room(data); }
    else if (data.kind === 'link') {
      if (running && together) { data.on ? members.add(data.id) : members.delete(data.id); game.room_link(data.id, data.on); }
    } else if (data.kind === 'keep') { if (files) await keep(true); postMessage({ kind: 'kept' }); }
    else if (data.kind === 'status') { game.status(); postMessage({ kind: 'status', text: text() }); }
  } catch (error) {
    running = false;
    postMessage({ kind: 'failed', error: String(error.message || error), stack: error.stack });
  }
};
