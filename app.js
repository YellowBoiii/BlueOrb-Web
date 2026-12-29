// The page: choosing the game, the player's saves, skins and settings, and what surrounds the game while it runs.
import * as S from './shared.js';
import * as storage from './storage.js';
import { Controls, KEYS } from './controls.js';
import { Multi } from './multi.js';

const $ = (id) => document.getElementById(id);
const GAMES = [['Rubis Oméga', '000400000011C400'], ['Saphir Alpha', '000400000011C500']];
const SAVE_SIZE = 483328, MAX_SKIN = 64 * 1024 * 1024;
const savePath = (id) => `data/user/savedata/${id}/main`;
// what the console writes beside a save it has formatted: block size, folders, files, and if both copies are kept
const FORMAT = Uint8Array.of(0, 0, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0);

$('panels').append($('panels-template').content);

// settings
const defaults = { scale: 0, layout: 'auto', language: 2, pad: 'auto', volume: 80, skin: '', muted: false, keys: {}, nick: '', together: true, follow: false, keepGame: matchMedia('(pointer: coarse)').matches, mover: 'stick', tall: 'big', wide: 'beside', glass: '0.55', size: '1', buzz: 'on' };
let settings = defaults;
try { settings = { ...defaults, ...JSON.parse(localStorage.getItem('blueorb') || '{}') }; } catch { /* a broken setting is a default one */ }
const keep = () => { try { localStorage.setItem('blueorb', JSON.stringify(settings)); } catch { /* private window */ } };
if (!localStorage.getItem('blueorb-id')) localStorage.setItem('blueorb-id', String(1e12 + Math.floor(Math.random() * 8e12)));

const control = new Int32Array(self.crossOriginIsolated ? new SharedArrayBuffer(S.CONTROL_SIZE * 4) : new ArrayBuffer(S.CONTROL_SIZE * 4));
control[S.TOUCH_X] = control[S.TOUCH_Y] = -1;
control[S.SPEED] = 1;
const controls = new Controls(control, settings.keys);

function say(id, message) {
  $(id).textContent = message || '';
  $(id).hidden = !message;
}

// isolation: shared memory needs two headers GitHub Pages does not send, the service worker adds them after one reload
const ready = (async () => {
  if (self.crossOriginIsolated) { follow(); return true; }
  if (!('serviceWorker' in navigator) || !self.isSecureContext) return false;
  await navigator.serviceWorker.register('./coi.js');
  await navigator.serviceWorker.ready;
  if (sessionStorage.getItem('reloaded') === '1') return false;
  sessionStorage.setItem('reloaded', '1');
  location.reload();
  return new Promise(() => {});
})().catch(() => false);

// a new version of the site is taken only from the home page, never under a running game
function follow() {
  if (!('serviceWorker' in navigator)) return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./coi.js').then((registration) => {
    const take = (next) => {
      const go = () => { if (next.state === 'installed' && registration.active && !worker && !copying) next.postMessage('replace'); };
      next.addEventListener('statechange', go);
      go();
    };
    if (registration.waiting) take(registration.waiting);
    registration.addEventListener('updatefound', () => take(registration.installing));
  }, () => { /* no network */ });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !worker && !copying) location.reload(); });
}

function missing() {
  if (!self.isSecureContext) return 'Ouvrez cette page en https : le navigateur bloque sinon ce dont le jeu a besoin.';
  if (typeof WebAssembly !== 'object' || typeof OffscreenCanvas !== 'function') return 'Ce navigateur est trop ancien pour le jeu. Essayez une version récente de Chrome, Edge ou Firefox.';
  return "Ce navigateur bloque la mémoire partagée dont le jeu a besoin. Rechargez la page ; si rien ne change, essayez Chrome ou Edge, hors navigation privée.";
}

// what the emulator says about a file it cannot run
function explain(error) {
  if (/encrypt/i.test(error)) return 'Cette copie du jeu est chiffrée. Il faut un fichier déchiffré (« decrypted »), comme pour BlueOrb sur PC.';
  if (/unrecognized ROM|bad magic|no executable|past end|BLZ|RomFS|too small/i.test(error)) return `Ce fichier n'est pas un jeu 3DS lisible, ou il est abîmé. (${error})`;
  if (/memory|mémoire|RangeError/i.test(error)) return `Il n'y a pas assez de mémoire libre. Fermez les autres applications et onglets, puis rouvrez BlueOrb. Choisissez aussi la qualité « Performance » dans les réglages. (${error})`;
  return error;
}

// the game
let copying = null;
let worker = null, loading = false, sound = null, awake = null, scaleShown = 1;

// the emulator's helpers, made by the page one after the other: Safari fails to load workers that start together
// through a service worker (WebKit bug 322883), with an error event that says nothing. Another address, another try
let threads = [];
function stopWorkers() {
  worker?.terminate();
  for (const thread of threads) thread.terminate();
  worker = null;
  threads = [];
}
async function startThreads({ slots, start }) {
  const owner = worker;
  const load = (slot, attempt) => new Promise((done) => {
    const thread = new Worker(`./threads.js?${slot}-${attempt}`, { type: 'module' });
    let ready = false;
    thread.onmessage = () => { ready = true; done(thread); };
    thread.onerror = (event) => {
      if (ready) { if (worker === owner) fail(`fil d'exécution : ${event.message || 'arrêté'}`); return; }
      thread.terminate();
      done(null);
    };
    thread.postMessage({ ...start, slot: slot * 4 });
  });
  for (let slot = 0; slot < slots; slot++) {
    let thread = null;
    for (let attempt = 0; attempt < 4 && !thread; attempt++) {
      if (attempt) await new Promise((done) => setTimeout(done, 150 * attempt));
      thread = await load(slot, attempt);
      // the player left meanwhile
      if (worker !== owner) { thread?.terminate(); return; }
    }
    if (!thread) { fail("Le navigateur n'a pas pu charger une partie du jeu. Fermez complètement la page, rouvrez-la et réessayez."); return; }
    threads.push(thread);
  }
  owner.postMessage({ kind: 'threads' });
}

async function play(file) {
  say('problem');
  if (!(await ready)) { say('problem', missing()); return; }
  stopWorkers();
  for (const [slot, id] of [['upper', 'top'], ['lower', 'bottom']]) {
    // a canvas can be handed to a worker only once
    const canvas = document.createElement('canvas');
    canvas.id = id;
    canvas.width = 400;
    canvas.height = 240;
    $(slot).replaceChildren(canvas);
  }
  $('home').hidden = true;
  document.documentElement.classList.add('playing');
  $('play').hidden = false;
  loading = true;
  showPaused();
  if (!$('drawer-panels').firstChild) $('drawer-panels').append(...$('panels').children);
  fit();
  if (touching() && !installed() && !document.fullscreenElement) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  startSound();
  navigator.storage?.persist?.().catch(() => {});
  const canvases = [$('top'), $('bottom')].map((canvas) => canvas.transferControlToOffscreen());
  const cores = navigator.hardwareConcurrency || 4;
  control[S.PAUSED] = 0;
  worker = new Worker('./emu.js', { type: 'module' });
  const mine = worker;
  worker.onmessage = ({ data }) => { if (worker === mine) hear(data); };
  worker.onerror = (event) => fail(event.message || 'Le jeu ne démarre pas.');
  worker.postMessage({
    kind: 'start', rom: file, canvases, control, scale: sharpness(), adapt: !Number(settings.scale), language: Number(settings.language), name: 'BlueOrb',
    consoleId: localStorage.getItem('blueorb-id'), threads: Math.max(2, Math.min(4, cores - 2)), skin: settings.skin,
    counters: sound.counters, samples: sound.samples,
  }, canvases);
  document.title = 'BlueOrb';
  stayAwake();
}

// how many times the console's resolution is drawn: as asked, or what fits the screen and this device was seen to follow
function sharpness() {
  const fits = Math.min(matchMedia('(pointer: coarse)').matches ? 2 : 3, Math.round(scaleShown * devicePixelRatio), Number(localStorage.getItem('blueorb-sharp')) || 3);
  return Number(settings.scale) || Math.max(1, fits);
}

let noticeTime = 0;
function notice(message) {
  say('notice', message);
  clearTimeout(noticeTime);
  noticeTime = setTimeout(() => say('notice', ''), 12000);
}

function hear(data) {
  if (data.kind === 'bytes') { multi.hear(data); return; }
  if (data.kind === 'threads') { startThreads(data); return; }
  multi.hear(data);
  if (data.kind === 'started') {
    loading = false;
    showPaused();
    multi.started();
    if (data.software) notice("Ce navigateur n'utilise pas la carte graphique, le jeu sera lent. Activez « accélération graphique » dans ses réglages (Système), puis relancez-le.");
  } else if (data.kind === 'scale') { try { localStorage.setItem('blueorb-sharp', data.scale); } catch { /* private window */ } }
  else if (data.kind === 'speed') $('speed').textContent = `${Math.round(data.fps)} images/s`;
  else if (data.kind === 'saved') { if (data.paths.some((path) => path.endsWith('/main'))) listSaves(); }
  else if (data.kind === 'keyboard') askText(data.request);
  else if (data.kind === 'keyboard-refused') $('keyboard-problem').hidden = false;
  else if (data.kind === 'keyboard-done') $('keyboard').close();
  else if (data.kind === 'skin') say('skin-problem', data.error && `${data.name} : ${data.error}`);
  else if (data.kind === 'stopped') fail(data.outcome === 1 ? 'Le jeu s\'est fermé.' : `Le jeu s'est arrêté sur une erreur. Votre dernière sauvegarde est gardée. (${data.status})`);
  else if (data.kind === 'failed') { if (data.running) say('skin-problem', data.error); else fail(data.error); }
  self.dispatchEvent(new CustomEvent('blueorb', { detail: data }));
}

function fail(error) {
  multi.leave();
  stopWorkers();
  for (const id of ['together', 'trade']) if ($(id).open) $(id).close();
  if ($('drawer').open) $('drawer').close();
  if ($('keyboard').open) $('keyboard').close();
  if (document.fullscreenElement) document.exitFullscreen();
  $('panels').append(...$('drawer-panels').children);
  $('play').hidden = true;
  document.documentElement.classList.remove('playing');
  $('home').hidden = false;
  awake?.release().catch(() => {});
  sound?.context.suspend();
  say('problem', explain(String(error)));
}

// writes what is left to write, then lets the page go
async function leave() {
  multi.leave();
  if (worker) {
    await new Promise((done) => {
      self.addEventListener('blueorb', ({ detail }) => detail.kind === 'kept' && done());
      worker.postMessage({ kind: 'keep' });
      setTimeout(done, 3000);
    });
    stopWorkers();
  }
}

function startSound() {
  if (!sound) {
    const ring = new SharedArrayBuffer(8 + S.RING * 8);
    sound = { ring, counters: new Int32Array(ring, 0, 2), samples: new Float32Array(ring, 8), context: new AudioContext({ latencyHint: 'interactive' }) };
    sound.volume = sound.context.createGain();
    sound.volume.connect(sound.context.destination);
    sound.context.audioWorklet.addModule('./sound.js').then(() => {
      new AudioWorkletNode(sound.context, 'player', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { ring, size: S.RING, rate: S.SOUND_RATE } }).connect(sound.volume);
    }, (error) => console.warn(error));
  }
  sound.context.resume();
  setVolume();
}

function setVolume() {
  if (sound) sound.volume.gain.value = settings.muted ? 0 : (settings.volume / 100) ** 2;
  $('mute').textContent = settings.muted ? 'Remettre le son' : 'Couper le son';
}

async function stayAwake() {
  try { awake = await navigator.wakeLock.request('screen'); } catch { /* the phone may sleep */ }
}

// pausing: the player's own pause, the menu and a hidden page each hold the game
const holds = new Set();
const multi = new Multi({
  settings, keep,
  tell: (message, transfer = []) => worker?.postMessage(message, transfer),
  changed: (on) => { if (on) holds.delete('player'); hold('room', false); },
});
$('multi').onclick = () => { controls.release(); hold('menu', true); $('together').showModal(); };
$('together').addEventListener('close', () => hold('menu', false));
function hold(why, on) {
  on ? holds.add(why) : holds.delete(why);
  // the others would wait: nothing pauses the game in a room
  Atomics.store(control, S.PAUSED, holds.size && !multi.on ? 1 : 0);
  controls.release();
  showPaused();
}
function showPaused() {
  const paused = holds.has('player');
  $('pause').disabled = multi.on;
  $('pause').textContent = paused ? 'Reprendre' : 'Pause';
  $('wait').hidden = !loading && !paused;
  $('wait').textContent = loading ? 'Chargement du jeu…' : 'En pause';
  if (sound) (paused || holds.has('hidden')) && !multi.on ? sound.context.suspend() : sound.context.resume();
}
document.addEventListener('visibilitychange', () => {
  hold('hidden', document.hidden);
  if (!document.hidden && worker) stayAwake();
});

$('pause').onclick = () => hold('player', !holds.has('player'));
$('mute').onclick = () => { settings.muted = !settings.muted; keep(); setVolume(); };
$('fast').onclick = () => {
  const fast = control[S.SPEED] === 1;
  Atomics.store(control, S.SPEED, fast ? 2 : 1);
  $('fast').setAttribute('aria-pressed', fast);
};
$('menu').onclick = () => { hold('menu', true); $('drawer').showModal(); };
$('drawer').addEventListener('close', () => hold('menu', false));
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {}));
const TALL = ['big', 'stack', 'one'], WIDE = ['beside', 'full', 'alone', 'both'];
const LAYOUTS = ['auto', 'stack', 'side', 'big', 'one'];
$('layout').onclick = () => {
  const wide = $('play').classList.contains('wide');
  const [name, all] = wide ? ['wide', WIDE] : $('play').classList.contains('touch') ? ['tall', TALL] : ['layout', LAYOUTS];
  settings[name] = all[(all.indexOf(settings[name]) + 1) % all.length];
  $(`set-${name}`).value = settings[name];
  keep();
  fit();
};
const quit = document.createElement('button');
quit.type = 'button';
quit.textContent = 'Quitter le jeu';
quit.style.cssText = 'width:100%;margin-top:.6rem';
quit.onclick = async () => {
  if (!confirm("Quitter le jeu ? Ce qui n'a pas été sauvegardé dans le jeu sera perdu.")) return;
  await leave();
  location.reload();
};
$('drawer').querySelector('form').append(quit);

// both screens as big as the room allows
const touching = () => settings.pad === 'on' || (settings.pad === 'auto' && matchMedia('(pointer: coarse)').matches);
const installed = () => navigator.standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
let front = 'upper';
function fit() {
  if ($('play').hidden) return;
  const touch = touching(), box = $('play').getBoundingClientRect(), wide = touch && box.width > box.height && box.height <= 600;
  $('play').classList.toggle('touch', touch);
  $('play').classList.toggle('wide', wide);
  $('play').style.setProperty('--u', `${Math.min(1, wide ? box.height / 360 : Math.min(box.width / 360, box.height / 700)) * settings.size}px`);
  $('pad').classList.toggle('cross', settings.mover === 'cross');
  $('mover').textContent = settings.mover === 'cross' ? 'Stick' : 'Croix';
  const over = wide && settings.wide !== 'beside';
  $('play').classList.toggle('over', over);
  $('play').style.setProperty('--glass', over ? settings.glass : 1);
  const { clientWidth: w, clientHeight: h } = $('stage');
  const stack = Math.min(w / 400, h / 480), side = Math.min(w / 720, h / 240);
  let layout = settings.layout;
  // a phone on its side has no room for both: one fills the middle, the other waits in the corner
  if (wide) layout = settings.wide === 'both' ? 'side' : 'one';
  else if (touch) layout = settings.tall;
  else if (layout === 'auto') layout = side > stack ? 'side' : 'stack';
  const back = front === 'upper' ? 'lower' : 'upper', wides = { upper: 400, lower: 320 };
  const sizes = { upper: layout === 'big' ? Math.min(w / 560, h / 240) : layout === 'side' ? side : stack };
  sizes.lower = layout === 'big' ? sizes.upper / 2 : sizes.upper;
  if (touch && !wide && layout === 'big') {
    // the upper one as wide as the phone, the lower one with what is left, never too small to touch
    sizes.upper = Math.min(w / 400, h * 0.64 / 240);
    sizes.lower = Math.min(w / 320, (h - 240 * sizes.upper) / 240);
  }
  if (layout === 'one') {
    const column = $('faces').offsetWidth + 16, mini = wide ? column - 16 : Math.max(96, w * 0.3);
    sizes[front] = wide && !over ? Math.min((w - 2 * column) / wides[front], h / 240) : Math.min(w / wides[front], h / 240);
    sizes[back] = Math.min(mini / wides[back], wide ? h * 0.27 / 240 : h * 0.4 / 240);
  }
  scaleShown = sizes.upper;
  if (layout === 'one') scaleShown = Math.max(sizes.upper, sizes.lower);
  $('play').classList.toggle('one', layout === 'one');
  $('swap').textContent = front === 'upper' ? 'Écran bas' : 'Écran haut';
  $('screens').classList.toggle('row', layout === 'side' || (layout === 'big' && !touch));
  for (const slot of ['upper', 'lower']) {
    const width = wides[slot], s = sizes[slot];
    $(slot).classList.toggle('mini', layout === 'one' && slot === back);
    $(slot).classList.toggle('away', wide && settings.wide === 'alone' && slot === back);
    $(slot).style.width = `${Math.floor(width * s)}px`;
    $(slot).style.height = `${Math.floor(240 * s)}px`;
    // the lower one's picture is as wide as the upper one's, what is past its own width stays out of the box
    $(slot).firstElementChild.style.width = `${Math.floor(width * s) * 400 / width}px`;
    $(slot).firstElementChild.style.height = `${Math.floor(240 * s)}px`;
  }
}
const swap = () => { front = front === 'upper' ? 'lower' : 'upper'; controls.release(); fit(); };
$('swap').onclick = swap;
$('mover').onclick = () => { settings.mover = settings.mover === 'cross' ? 'stick' : 'cross'; keep(); controls.release(); fit(); };
$('pad-menu').onclick = () => $('play').classList.toggle('bar');
// the small screen is too small to play on: touching it brings it forward
for (const slot of ['upper', 'lower']) {
  $(slot).addEventListener('pointerdown', (event) => {
    if (!$(slot).classList.contains('mini')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    swap();
  }, true);
}
// phones stop the sound after a call or a lock: the next touch brings it back
document.addEventListener('pointerdown', () => { if (worker && !loading && sound && sound.context.state !== 'running' && !holds.has('player')) sound.context.resume(); }, true);
if (!document.documentElement.requestFullscreen) $('full').hidden = true;
addEventListener('resize', fit);
new ResizeObserver(fit).observe($('stage'));

controls.touch($('lower'));
controls.pad($('pad'), () => { if (settings.buzz === 'on') navigator.vibrate?.(9); });

// the text the game asks for
let asked = null;
function askText(request) {
  asked = request;
  $('keyboard-hint').textContent = request.hint || 'Votre texte';
  $('keyboard-text').value = request.text;
  $('keyboard-text').maxLength = request.max || 32;
  $('keyboard-problem').hidden = true;
  $('keyboard-buttons').replaceChildren(...(request.buttons.length ? request.buttons : ['OK']).map((label, i, all) => {
    const button = document.createElement('button');
    button.type = i === all.length - 1 ? 'submit' : 'button';
    button.textContent = label;
    button.classList.toggle('main', i === all.length - 1);
    button.onclick = (event) => { event.preventDefault(); worker.postMessage({ kind: 'keyboard', text: $('keyboard-text').value, button: i }); };
    return button;
  }));
  controls.release();
  $('keyboard').showModal();
  $('keyboard-text').select();
}
$('keyboard').addEventListener('cancel', (event) => event.preventDefault());

// choosing the file, and finding it again next time where the browser can
async function choose() {
  if (self.showOpenFilePicker) {
    let handle;
    try { [handle] = await self.showOpenFilePicker({ id: 'jeu' }); } catch (error) { if (error.name === 'AbortError') return; }
    if (handle) {
      storage.write('settings/rom', handle).catch(() => {});
      await begin(await handle.getFile());
      return;
    }
  }
  $('rom').click();
}
$('pick').onclick = choose;
$('rom').onchange = () => { const file = $('rom').files[0]; $('rom').value = ''; if (file) begin(file); };
storage.read('settings/rom').then((handle) => {
  if (!handle?.getFile) return;
  $('again').textContent = `Reprendre ${handle.name}`;
  $('again').hidden = false;
  $('pick').textContent = 'Choisir un autre fichier';
  $('again').onclick = async () => {
    try {
      if (await handle.requestPermission({ mode: 'read' }) === 'granted') await play(await handle.getFile());
    } catch {
      say('problem', 'Le fichier a été déplacé ou supprimé. Choisissez-le à nouveau.');
    }
  };
}, () => {});

// a copy of the game in the browser's private folder: phones do not let a page open the same file again
$('set-keep').checked = settings.keepGame;
$('set-keep').onchange = () => { settings.keepGame = $('set-keep').checked; keep(); };
const games = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('games', { create: true });
const size = (bytes) => `${(bytes / 1e9).toFixed(1).replace('.', ',')} Go`;
async function begin(file) {
  if (copying) return;
  say('problem');
  if (!(await ready)) { say('problem', missing()); return; }
  const magic = file.size > 0x200 ? await file.slice(0x100, 0x104).text().catch(() => '') : '';
  // a file that is not a game goes to the emulator, which says why
  if (!settings.keepGame || !navigator.storage?.getDirectory || !/^NC(SD|CH)$/.test(magic)) { await play(file); return; }
  const why = await copy(file);
  if (why === 'stop') { await play(file); return; }
  if (why) { say('problem', why === 'place' ? `Il n'y a pas assez de place pour garder le jeu : il lui faut ${size(file.size)}. Libérez de la place, ou décochez la case pour jouer sans le garder.` : `Le jeu n'a pas pu être gardé. Décochez la case pour jouer sans le garder. (${why})`); return; }
  await playKept(file.name);
}
async function copy(file) {
  const list = (await storage.read('settings/kept')) || [];
  await navigator.storage.persist?.().catch(() => {});
  const room = await navigator.storage.estimate?.().catch(() => null), old = list.find((game) => game.name === file.name);
  if (room?.quota && room.quota - room.usage + (old?.size || 0) < file.size) return 'place';
  // until it is whole again it is not offered
  await storage.write('settings/kept', list.filter((game) => game !== old));
  $('copying').hidden = false;
  $('pick').disabled = true;
  try { awake = await navigator.wakeLock.request('screen'); } catch { /* the phone may sleep */ }
  const why = await new Promise((done) => {
    copying = new Worker('./keep.js', { type: 'module' });
    copying.onmessage = ({ data }) => {
      if (data.done) { $('copy-bar').value = data.done; $('copied').textContent = `${Math.floor(data.done * 100)} %`; } else done(data.error || '');
    };
    copying.onerror = (event) => done(event.message || 'copie impossible');
    $('copy-stop').onclick = () => done('stop');
    copying.postMessage({ file, name: file.name });
  });
  copying.terminate();
  copying = null;
  awake?.release().catch(() => {});
  $('copying').hidden = true;
  $('pick').disabled = false;
  if (why) (await games()).removeEntry(file.name).catch(() => {});
  else await storage.write('settings/kept', [{ name: file.name, size: file.size }, ...list.filter((game) => game !== old)]);
  await listKept();
  return why;
}
async function playKept(name) {
  let file;
  try { file = await (await (await games()).getFileHandle(name)).getFile(); } catch {
    await storage.write('settings/kept', ((await storage.read('settings/kept')) || []).filter((game) => game.name !== name));
    await listKept();
    say('problem', 'Le navigateur a effacé la copie du jeu. Choisissez à nouveau le fichier.');
    return;
  }
  await play(file);
}
async function listKept() {
  const list = (await storage.read('settings/kept')) || [];
  $('kept').hidden = !list.length;
  $('kept').replaceChildren(...list.map(({ name, size: bytes }) => {
    const start = button('Jouer', () => playKept(name));
    start.className = 'go';
    return row(name, `Gardé dans cet appareil, ${size(bytes)}`, start, button('Supprimer', async () => {
      if (!confirm(`Supprimer la copie de « ${name} » de cet appareil ? Vos sauvegardes restent.`)) return;
      await storage.write('settings/kept', ((await storage.read('settings/kept')) || []).filter((game) => game.name !== name));
      await (await games()).removeEntry(name).catch(() => {});
      listKept();
    }));
  }));
  if (list.length) $('pick').textContent = 'Choisir un autre fichier';
  // what a closed page left half copied
  if (!copying && navigator.storage?.getDirectory) {
    const folder = await games();
    for await (const name of folder.keys?.() || []) if (!copying && !list.some((game) => game.name === name)) folder.removeEntry(name).catch(() => {});
  }
}

// adding the page to the home screen, and whether it will open without a network
let offer = null;
const apple = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function showInstall() {
  $('install').hidden = !offer || installed();
  const how = installed() || offer ? '' : apple ? "Dans Safari : bouton Partager, puis « Sur l'écran d'accueil ». Faites-le avant de choisir votre jeu : l'app installée ne voit pas ce que Safari a gardé (jeu, sauvegardes)."
    : matchMedia('(pointer: coarse)').matches ? "Menu du navigateur (⋮), puis « Ajouter à l'écran d'accueil » ou « Installer l'application »." : '';
  say('install-how', how);
  $('app').hidden = $('install').hidden && !how && $('offline').hidden;
}
addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); offer = event; showInstall(); });
addEventListener('appinstalled', () => { offer = null; showInstall(); });
$('install').onclick = async () => { const asked = offer; offer = null; await asked.prompt(); showInstall(); };
async function showOffline() {
  const site = navigator.serviceWorker?.controller;
  if (!site) return;
  say('offline', 'Préparation du mode hors ligne…');
  showInstall();
  const whole = await new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => done(data);
    site.postMessage('offline?', [port2]);
    setTimeout(done, 60000, false);
  });
  say('offline', whole ? "Prêt hors ligne : la page s'ouvre sans réseau. Gardez aussi le jeu dans l'appareil pour y jouer sans réseau." : "Le mode hors ligne n'est pas encore prêt : rechargez la page avec du réseau.");
  showInstall();
}
showInstall();

// saves
const button = (label, act) => {
  const made = document.createElement('button');
  made.type = 'button';
  made.className = 'quiet';
  made.textContent = label;
  made.onclick = act;
  return made;
};
const row = (name, detail, ...buttons) => {
  const item = document.createElement('li'), text = document.createElement('span'), small = document.createElement('small');
  text.className = 'name';
  text.textContent = name;
  small.textContent = detail;
  text.append(small);
  item.append(text, ...buttons);
  return item;
};
function download(name, data) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data]));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
let importing = null;
async function listSaves() {
  const rows = await Promise.all(GAMES.map(async ([name, id]) => {
    const save = await storage.read(savePath(id));
    const load = button('Importer', () => { importing = [name, id]; $('save-file').click(); });
    return row(name, save ? `${Math.round(save.length / 1024)} Ko` : 'Aucune sauvegarde', ...(save ? [button('Exporter', async () => download('main', await storage.read(savePath(id))))] : []), load);
  }));
  $('saves').replaceChildren(...rows);
}
$('save-file').onchange = async () => {
  const file = $('save-file').files[0], [name, id] = importing;
  $('save-file').value = '';
  if (!file) return;
  if (file.size !== SAVE_SIZE) { alert(`« ${file.name} » n'est pas une sauvegarde de ce jeu : elle devrait faire ${SAVE_SIZE} octets et en fait ${file.size}.`); return; }
  const old = await storage.read(savePath(id));
  if (old && !confirm(`Remplacer la sauvegarde de ${name} ? Exportez-la d'abord si vous y tenez.`)) return;
  const data = new Uint8Array(await file.arrayBuffer()), playing = !!worker;
  // the game must not write its own over it
  await leave();
  await storage.writeAll([[savePath(id), data], [`data/user/savedata/${id}.format`, FORMAT]]);
  if (playing) { alert('Sauvegarde importée. La page se recharge : relancez le jeu.'); location.reload(); } else listSaves();
};

// skins
const skinPath = (name) => `skins/${name}`;
function wear(name) {
  settings.skin = name;
  keep();
  say('skin-problem');
  worker?.postMessage({ kind: 'wear', name });
  listSkins();
}
async function listSkins() {
  const names = (await storage.names('skins/')).map((path) => path.slice(6)).sort((a, b) => a.localeCompare(b, 'fr'));
  if (settings.skin && !names.includes(settings.skin)) { settings.skin = ''; keep(); }
  const choice = (name, label, ...rest) => row(label, settings.skin === name ? 'Porté' : '', ...(settings.skin === name ? [] : [button('Porter', () => wear(name))]), ...rest);
  $('skins').replaceChildren(choice('', "Personnage d'origine"), ...names.map((name) => choice(name, name, button('Supprimer', async () => {
    if (!confirm(`Supprimer le skin « ${name} » de ce navigateur ?`)) return;
    await storage.remove(skinPath(name));
    if (settings.skin === name) wear(''); else listSkins();
  }))));
}
$('skin-add').onclick = () => $('skin-file').click();
$('skin-file').onchange = async () => {
  const files = [...$('skin-file').files], problems = [];
  $('skin-file').value = '';
  say('skin-problem');
  if (files.length && !(await ready)) { say('skin-problem', missing()); return; }
  let last = '';
  $('skin-add').disabled = true;
  for (const file of files) {
    const name = file.name.replace(/\.glb$/i, '');
    if (!/\.glb$/i.test(file.name)) { problems.push(`${file.name} : ce n'est pas un fichier .glb`); continue; }
    if (file.size > MAX_SKIN) { problems.push(`${file.name} : fichier trop gros (64 Mo au plus)`); continue; }
    let data;
    try { data = new Uint8Array(await file.arrayBuffer()); } catch { problems.push(`${file.name} : le fichier ne peut pas être lu`); continue; }
    const why = await check(data);
    if (why) { problems.push(`${file.name} : ${why}`); continue; }
    try { await storage.write(skinPath(name), data); last = name; } catch (error) { problems.push(`${file.name} : pas assez de place dans le navigateur (${error.name})`); }
  }
  $('skin-add').disabled = false;
  if (last) wear(last); else await listSkins();
  say('skin-problem', problems.join('\n'));
};
// reads a model in an emulator of its own, one that breaks it must not break the game
function check(data) {
  return new Promise((done) => {
    const reader = new Worker('./skin.js', { type: 'module' });
    const answer = (why) => { reader.terminate(); done(why); };
    reader.onmessage = ({ data: why }) => answer(why);
    reader.onerror = () => answer('fichier .glb illisible');
    reader.postMessage(data);
  });
}

// settings and keys
for (const [id, name] of [['set-scale', 'scale'], ['set-layout', 'layout'], ['set-language', 'language'], ['set-pad', 'pad'], ['set-volume', 'volume'], ['set-size', 'size'], ['set-tall', 'tall'], ['set-wide', 'wide'], ['set-glass', 'glass'], ['set-buzz', 'buzz']]) {
  $(id).value = settings[name];
  $(id).oninput = () => { settings[name] = $(id).value; keep(); fit(); setVolume(); };
}
$('set-scale').addEventListener('input', () => {
  localStorage.removeItem('blueorb-sharp');
  worker?.postMessage({ kind: 'scale', scale: sharpness(), adapt: !Number(settings.scale) });
});
let layoutMap = null;
navigator.keyboard?.getLayoutMap?.().then((map) => { layoutMap = map; listKeys(); }, () => {});
const NAMES = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'Entrée', Backspace: 'Retour', Space: 'Espace', ShiftLeft: 'Maj', ShiftRight: 'Maj droite', ControlLeft: 'Ctrl', Escape: 'Échap', Tab: 'Tab' };
const keyName = (code) => NAMES[code] || layoutMap?.get(code)?.toUpperCase() || code.replace(/^Key|^Digit/, '');
function listKeys() {
  $('keys').replaceChildren(...KEYS.map(([name, label]) => {
    const item = document.createElement('li'), change = document.createElement('button');
    change.type = 'button';
    change.textContent = keyName(controls.keys[name]);
    change.setAttribute('aria-label', `${label} : ${change.textContent}, changer`);
    change.onclick = () => {
      change.textContent = '…';
      change.classList.add('asking');
      controls.ask((code) => {
        if (code !== 'Escape') { settings.keys = controls.set(name, code); keep(); }
        listKeys();
      });
    };
    item.append(label, change);
    return item;
  }));
}
$('keys-reset').onclick = () => { settings.keys = controls.reset(); keep(); listKeys(); };

listSaves().catch(() => say('problem', 'Ce navigateur ne laisse pas la page garder vos sauvegardes (navigation privée ?).'));
listSkins().catch(() => {});
listKept().catch(() => {});
listKeys();
setVolume();
ready.then((ok) => { if (!ok) say('problem', missing()); else { sessionStorage.removeItem('reloaded'); showOffline(); } });
