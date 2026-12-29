// The numbers the page and the emulation worker share, in one Int32Array.
export const BUTTONS = 0, CIRCLE_X = 1, CIRCLE_Y = 2, TOUCH_X = 3, TOUCH_Y = 4, PAUSED = 5, SPEED = 6, MUTED = 7;
export const CONTROL_SIZE = 16;

// The sound ring: two counters (written, read), then stereo samples as 32 bit floats.
export const RING = 16384;
export const SOUND_RATE = 268111856 / 8192;
