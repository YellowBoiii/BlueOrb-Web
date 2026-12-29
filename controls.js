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

  // the buttons and the stick of the page, for phones
  pad(pad) {
    for (const button of pad.querySelectorAll('[data-key]')) {
      const press = (down) => {
        down ? this.pressed.add(button.dataset.key) : this.pressed.delete(button.dataset.key);
        button.classList.toggle('down', down);
        this.write();
      };
      button.addEventListener('pointerdown', (event) => { event.preventDefault(); button.setPointerCapture(event.pointerId); press(true); });
      for (const kind of ['pointerup', 'pointercancel']) button.addEventListener(kind, () => press(false));
      button.addEventListener('contextmenu', (event) => event.preventDefault());
    }
    const stick = pad.querySelector('#stick'), knob = stick.firstElementChild;
    const move = (event) => {
      const box = stick.getBoundingClientRect(), reach = box.width / 2 - 20;
      let x = (event.clientX - box.left - box.width / 2) / reach, y = (event.clientY - box.top - box.height / 2) / reach;
      const length = Math.max(1, Math.hypot(x, y));
      x /= length;
      y /= length;
      this.stick = Math.hypot(x, y) < 0.15 ? [0, 0] : [x, -y];
      knob.style.transform = `translate(${x * reach}px, ${y * reach}px)`;
      this.write();
    };
    stick.addEventListener('pointerdown', (event) => { event.preventDefault(); stick.setPointerCapture(event.pointerId); move(event); });
    stick.addEventListener('pointermove', (event) => { if (stick.hasPointerCapture(event.pointerId)) move(event); });
    for (const kind of ['pointerup', 'pointercancel']) {
      stick.addEventListener(kind, () => { this.stick = [0, 0]; knob.style.transform = ''; this.write(); });
    }
  }
}
