// Keyboard, gamepad, touch screen and on-screen buttons, all into the numbers the emulation worker reads.
import * as S from './shared.js';

const BITS = { a: 1, b: 2, select: 4, start: 8, right: 0x10, left: 0x20, up: 0x40, down: 0x80, r: 0x100, l: 0x200, x: 0x400, y: 0x800 };
// the same keys as BlueOrb on computers, by their place on the keyboard
const DEFAULTS = {
  a: 'KeyX', b: 'KeyZ', x: 'KeyS', y: 'KeyA', l: 'KeyQ', r: 'KeyW', start: 'Enter', select: 'Backspace',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  circleUp: 'KeyI', circleDown: 'KeyK', circleLeft: 'KeyJ', circleRight: 'KeyL',
};
export const KEYS = [['a', 'A'], ['b', 'B'], ['x', 'X'], ['y', 'Y'], ['l', 'L'], ['r', 'R'], ['start', 'Start'], ['select', 'Select'],
  ['up', 'Croix ↑'], ['down', 'Croix ↓'], ['left', 'Croix ←'], ['right', 'Croix →'],
  ['circleUp', 'Stick ↑'], ['circleDown', 'Stick ↓'], ['circleLeft', 'Stick ←'], ['circleRight', 'Stick →']];
// a standard gamepad's buttons by their place: the console has A on the right and B at the bottom
const GAMEPAD = ['b', 'a', 'y', 'x', 'l', 'r', 'l', 'r', 'select', 'start', null, null, 'up', 'down', 'left', 'right'];

export class Controls {
  constructor(control, own) {
    this.control = control;
    this.keys = { ...DEFAULTS, ...own };
    this.held = new Set(); // keys down
    this.pressed = new Set(); // buttons of the page under a finger
    this.stick = [0, 0];
    this.asking = null;
    this.gamepads = false;
    addEventListener('keydown', (event) => this.key(event, true));
    addEventListener('keyup', (event) => this.key(event, false));
    addEventListener('blur', () => this.release());
    addEventListener('gamepadconnected', () => { if (!this.gamepads) { this.gamepads = true; this.poll(); } });
  }

  key(event, down) {
    if (this.asking) {
      if (down) { event.preventDefault(); const answer = this.asking; this.asking = null; answer(event.code); }
      return;
    }
    if (document.getElementById('play').hidden || document.querySelector('dialog[open]')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!Object.values(this.keys).includes(event.code)) return;
    // a focused button of the bar must not also take the Enter meant for the game
    event.preventDefault();
    document.activeElement?.blur?.();
    down ? this.held.add(event.code) : this.held.delete(event.code);
    this.write();
  }

  ask(answer) { this.asking = answer; }
  set(name, code) {
    // a key does one thing: the button that had it takes the one freed
    for (const other of Object.keys(this.keys)) if (this.keys[other] === code) this.keys[other] = this.keys[name];
    this.keys[name] = code;
    return this.keys;
  }
  reset() { this.keys = { ...DEFAULTS }; return {}; }

  release() {
    this.held.clear();
    this.pressed.clear();
    this.stick = [0, 0];
    this.lift?.();
    Atomics.store(this.control, S.TOUCH_X, -1);
    Atomics.store(this.control, S.TOUCH_Y, -1);
    this.write();
  }

  write() {
    let buttons = 0, [x, y] = this.stick;
    const down = (name) => this.held.has(this.keys[name]);
    for (const [name, bit] of Object.entries(BITS)) if (down(name) || this.pressed.has(name)) buttons |= bit;
    x += down('circleRight') - down('circleLeft');
    y += down('circleUp') - down('circleDown');
    if (this.gamepads) {
      for (const pad of navigator.getGamepads()) {
        if (!pad) continue;
        pad.buttons.forEach((button, i) => { if (button.pressed && GAMEPAD[i]) buttons |= BITS[GAMEPAD[i]]; });
        const [px = 0, py = 0] = pad.axes;
        if (Math.hypot(px, py) > 0.18) { x += px; y -= py; }
      }
    }
    const length = Math.max(1, Math.hypot(x, y));
    Atomics.store(this.control, S.BUTTONS, buttons);
    Atomics.store(this.control, S.CIRCLE_X, Math.round(x / length * 1000));
    Atomics.store(this.control, S.CIRCLE_Y, Math.round(y / length * 1000));
  }

  poll() {
    this.write();
    requestAnimationFrame(() => this.poll());
  }

  // the lower screen, touched with a mouse or a finger
  touch(screen) {
    const at = (event) => {
      const box = screen.getBoundingClientRect();
      const place = (value, size, most) => Math.max(0, Math.min(most - 1, Math.floor(value / size * most)));
      Atomics.store(this.control, S.TOUCH_X, place(event.clientX - box.left, box.width, 320));
      Atomics.store(this.control, S.TOUCH_Y, place(event.clientY - box.top, box.height, 240));
    };
    screen.addEventListener('pointerdown', (event) => { event.preventDefault(); screen.setPointerCapture(event.pointerId); at(event); });
    screen.addEventListener('pointermove', (event) => { if (screen.hasPointerCapture(event.pointerId)) at(event); });
    for (const kind of ['pointerup', 'pointercancel']) {
      screen.addEventListener(kind, () => {
        // a quick tap still lasts long enough for the game to see it
        setTimeout(() => { Atomics.store(this.control, S.TOUCH_X, -1); Atomics.store(this.control, S.TOUCH_Y, -1); }, 50);
      });
    }
  }

  // the buttons and the stick of the page, for phones. A finger may slide from one button to the next, and the stick
  // is centred where the thumb lands
  pad(pad, buzz) {
    const buttons = [...pad.querySelectorAll('[data-key]')], fingers = new Map();
    const move = pad.querySelector('#move'), stick = pad.querySelector('#stick'), knob = stick.firstElementChild, cross = pad.querySelector('#cross');
    const isCross = () => pad.classList.contains('cross');
    let thumb = null, middle = [0, 0], reach = 1, directions = [];
    const apply = () => {
      const now = new Set(directions);
      for (const under of fingers.values()) for (const name of under) now.add(name);
      if ([...now].some((name) => !this.pressed.has(name))) buzz();
      this.pressed = now;
      for (const button of buttons) button.classList.toggle('down', now.has(button.dataset.key));
      for (const name of ['up', 'down', 'left', 'right']) cross.classList.toggle(name, now.has(name));
      this.write();
    };
    // the buttons under a finger: two when it lies between them, as a thumb does on A and B
    const under = (event) => {
      const found = [];
      for (const button of buttons) {
        const box = button.getBoundingClientRect(), slack = box.width * 0.2;
        const x = event.clientX - box.left - box.width / 2, y = event.clientY - box.top - box.height / 2;
        const inside = button.parentElement.id === 'faces' ? Math.hypot(x, y) < box.width / 2 + slack : Math.abs(x) < box.width / 2 + slack && Math.abs(y) < box.height / 2 + slack;
        if (inside) found.push(button.dataset.key);
      }
      return found;
    };
    const steer = (event) => {
      let x = (event.clientX - middle[0]) / reach, y = (event.clientY - middle[1]) / reach;
      const length = Math.max(1, Math.hypot(x, y));
      x /= length;
      y /= length;
      const far = Math.hypot(x, y);
      if (isCross()) {
        // eight ways, the straight ones wider than the diagonals
        const near = far < 0.25, ax = Math.abs(x), ay = Math.abs(y);
        directions = near ? [] : [...(ax > ay * 0.5 ? [x > 0 ? 'right' : 'left'] : []), ...(ay > ax * 0.5 ? [y > 0 ? 'down' : 'up'] : [])];
        this.stick = [0, 0];
      } else {
        directions = [];
        this.stick = far < 0.15 ? [0, 0] : [x, -y];
        knob.style.transform = `translate(${x * reach}px, ${y * reach}px)`;
      }
      apply();
    };
    move.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (thumb !== null) return;
      thumb = event.pointerId;
      move.setPointerCapture(thumb);
      const box = (isCross() ? cross : stick).getBoundingClientRect(), zone = move.getBoundingClientRect();
      reach = box.width / 2 - (isCross() ? 0 : box.width * 0.16);
      middle = [box.left + box.width / 2, box.top + box.height / 2];
      if (!isCross()) {
        const half = box.width / 2, inside = (value, from, to) => Math.max(from + half, Math.min(to - half, value));
        const at = [inside(event.clientX, zone.left, zone.right), inside(event.clientY, zone.top, zone.bottom)];
        stick.style.translate = `${at[0] - middle[0]}px ${at[1] - middle[1]}px`;
        middle = at;
      }
      steer(event);
    });
    move.addEventListener('pointermove', (event) => { if (event.pointerId === thumb) steer(event); });
    const drop = (event) => {
      if (event.pointerId !== thumb) return;
      thumb = null;
      directions = [];
      this.stick = [0, 0];
      knob.style.transform = stick.style.translate = '';
      apply();
    };
    for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture']) move.addEventListener(kind, drop);

    for (const button of buttons) {
      button.addEventListener('pointerdown', (event) => { event.preventDefault(); button.setPointerCapture(event.pointerId); fingers.set(event.pointerId, under(event)); apply(); });
      button.addEventListener('pointermove', (event) => {
        if (!fingers.has(event.pointerId)) return;
        const now = under(event);
        if (now.join() !== fingers.get(event.pointerId).join()) { fingers.set(event.pointerId, now); apply(); }
      });
      for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(kind, (event) => { if (fingers.delete(event.pointerId)) apply(); });
    }
    pad.addEventListener('contextmenu', (event) => event.preventDefault());
    this.lift = () => { fingers.clear(); thumb = null; directions = []; knob.style.transform = stick.style.translate = ''; apply(); };
  }
}
