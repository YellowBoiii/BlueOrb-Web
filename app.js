// The page: choosing the game, the player's saves, skins and settings, and what surrounds the game while it runs.
import * as S from './shared.js';
import * as storage from './storage.js';
import { Controls, KEYS } from './controls.js';

const $ = (id) => document.getElementById(id);
const GAMES = [['Rubis Oméga', '000400000011C400'], ['Saphir Alpha', '000400000011C500']];
const SAVE_SIZE = 483328, MAX_SKIN = 64 * 1024 * 1024;
const savePath = (id) => `data/user/savedata/${id}/main`;
// what the console writes beside a save it has formatted: block size, folders, files, and if both copies are kept
const FORMAT = Uint8Array.of(0, 0, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0);

$('panels').append($('panels-template').content);

// settings
const defaults = { scale: 0, layout: 'auto', language: 2, pad: 'auto', volume: 80, skin: '', muted: false, keys: {} };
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
  if (self.crossOriginIsolated) return true;
  if (!('serviceWorker' in navigator) || !self.isSecureContext) return false;
  await navigator.serviceWorker.register('./coi.js');
  await navigator.serviceWorker.ready;
  if (sessionStorage.getItem('reloaded') === '1') return false;
  sessionStorage.setItem('reloaded', '1');
  location.reload();
  return new Promise(() => {});
})().catch(() => false);

function missing() {
  if (!self.isSecureContext) return 'Ouvrez cette page en https : le navigateur bloque sinon ce dont le jeu a besoin.';
  if (typeof WebAssembly !== 'object' || typeof OffscreenCanvas !== 'function') return 'Ce navigateur est trop ancien pour le jeu. Essayez une version récente de Chrome, Edge ou Firefox.';
  return "Ce navigateur bloque la mémoire partagée dont le jeu a besoin. Rechargez la page ; si rien ne change, essayez Chrome ou Edge, hors navigation privée.";
}

// what the emulator says about a file it cannot run
function explain(error) {
  if (/encrypt/i.test(error)) return 'Cette copie du jeu est chiffrée. Il faut un fichier déchiffré (« decrypted »), comme pour BlueOrb sur PC.';
  if (/unrecognized ROM|bad magic|no executable|past end|BLZ|RomFS|too small/i.test(error)) return `Ce fichier n'est pas un jeu 3DS lisible, ou il est abîmé. (${error})`;
  if (/memory|mémoire|RangeError/i.test(error)) return `Il n'y a pas assez de mémoire libre. Fermez des onglets et réessayez. (${error})`;
  return error;
}

// the game
let worker = null, loading = false, sound = null, awake = null, scaleShown = 1;

async function play(file) {
  say('problem');
  if (!(await ready)) { say('problem', missing()); return; }
  if (worker) worker.terminate();
  for (const [slot, id] of [['upper', 'top'], ['lower', 'bottom']]) {
    // a canvas can be handed to a worker only once
    const canvas = document.createElement('canvas');
    canvas.id = id;
    canvas.width = 400;
    canvas.height = 240;
    $(slot).replaceChildren(canvas);
  }
  $('home').hidden = true;
  $('play').hidden = false;
  loading = true;
  showPaused();
  if (!$('drawer-panels').firstChild) $('drawer-panels').append(...$('panels').children);
  fit();
  startSound();
  navigator.storage?.persist?.().catch(() => {});
  const canvases = [$('top'), $('bottom')].map((canvas) => canvas.transferControlToOffscreen());
  const cores = navigator.hardwareConcurrency || 4;
  const small = matchMedia('(pointer: coarse)').matches;
  const scale = Number(settings.scale) || Math.max(1, Math.min(small ? 2 : 3, Math.round(scaleShown * devicePixelRatio)));
  control[S.PAUSED] = 0;
  worker = new Worker('./emu.js', { type: 'module' });
  worker.onmessage = ({ data }) => hear(data);
  worker.onerror = (event) => fail(event.message || 'Le jeu ne démarre pas.');
  worker.postMessage({
    kind: 'start', rom: file, canvases, control, scale, language: Number(settings.language), name: 'BlueOrb',
    consoleId: localStorage.getItem('blueorb-id'), threads: Math.max(1, Math.min(4, cores - 2)), skin: settings.skin,
    counters: sound.counters, samples: sound.samples,
  }, canvases);
  document.title = 'BlueOrb';
  stayAwake();
}

function hear(data) {
  if (data.kind === 'started') { loading = false; showPaused(); }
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
  if (worker) worker.terminate();
  worker = null;
  if ($('drawer').open) $('drawer').close();
  if ($('keyboard').open) $('keyboard').close();
  if (document.fullscreenElement) document.exitFullscreen();
  $('panels').append(...$('drawer-panels').children);
  $('play').hidden = true;
  $('home').hidden = false;
  awake?.release().catch(() => {});
  sound?.context.suspend();
  say('problem', explain(String(error)));
}

// writes what is left to write, then lets the page go
async function leave() {
  if (worker) {
    await new Promise((done) => {
      self.addEventListener('blueorb', ({ detail }) => detail.kind === 'kept' && done());
      worker.postMessage({ kind: 'keep' });
      setTimeout(done, 3000);
    });
    worker.terminate();
    worker = null;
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
function hold(why, on) {
  on ? holds.add(why) : holds.delete(why);
  Atomics.store(control, S.PAUSED, holds.size ? 1 : 0);
  controls.release();
  showPaused();
}
function showPaused() {
  const paused = holds.has('player');
  $('pause').textContent = paused ? 'Reprendre' : 'Pause';
  $('wait').hidden = !loading && !paused;
  $('wait').textContent = loading ? 'Chargement du jeu…' : 'En pause';
  if (sound) paused || holds.has('hidden') ? sound.context.suspend() : sound.context.resume();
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
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('play').requestFullscreen?.().catch(() => {}));
const LAYOUTS = ['auto', 'stack', 'side', 'big'];
$('layout').onclick = () => {
  settings.layout = LAYOUTS[(LAYOUTS.indexOf(settings.layout) + 1) % LAYOUTS.length];
  $('set-layout').value = settings.layout;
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
function fit() {
  if ($('play').hidden) return;
  const touch = settings.pad === 'on' || (settings.pad === 'auto' && matchMedia('(pointer: coarse)').matches);
  $('play').classList.toggle('touch', touch);
  const { clientWidth: w, clientHeight: h } = $('stage');
  const stack = Math.min(w / 400, h / 480), side = Math.min(w / 720, h / 240);
  const layout = settings.layout === 'auto' ? (side > stack ? 'side' : 'stack') : settings.layout;
  const upper = layout === 'big' ? Math.min(w / 560, h / 240) : layout === 'side' ? side : stack;
  const lower = layout === 'big' ? upper / 2 : upper;
  scaleShown = upper;
  $('screens').classList.toggle('row', layout !== 'stack');
  for (const [box, width, s] of [['upper', 400, upper], ['lower', 320, lower]]) {
    $(box).style.width = `${Math.floor(width * s)}px`;
    $(box).style.height = `${Math.floor(240 * s)}px`;
    // the lower one's picture is as wide as the upper one's, what is past its own width stays out of the box
    $(box).firstElementChild.style.width = `${Math.floor(width * s) * 400 / width}px`;
    $(box).firstElementChild.style.height = `${Math.floor(240 * s)}px`;
  }
}
new ResizeObserver(fit).observe($('stage'));

controls.touch($('lower'));
controls.pad($('pad'));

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
      await play(await handle.getFile());
      return;
    }
  }
  $('rom').click();
}
$('pick').onclick = choose;
$('rom').onchange = () => { if ($('rom').files[0]) play($('rom').files[0]); };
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
for (const [id, name] of [['set-scale', 'scale'], ['set-layout', 'layout'], ['set-language', 'language'], ['set-pad', 'pad'], ['set-volume', 'volume']]) {
  $(id).value = settings[name];
  $(id).oninput = () => { settings[name] = $(id).value; keep(); fit(); setVolume(); };
}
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
listKeys();
setVolume();
ready.then((ok) => { if (!ok) say('problem', missing()); else sessionStorage.removeItem('reloaded'); });
