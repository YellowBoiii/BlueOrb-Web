// Plays the samples the emulation worker leaves in the shared ring, at the speakers' own rate.
class Player extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { ring, size, rate } = options.processorOptions;
    this.counters = new Int32Array(ring, 0, 2);
    this.samples = new Float32Array(ring, 8);
    this.size = size;
    this.step = rate / sampleRate;
    this.at = 0;
    this.waiting = true;
    this.last = [0, 0];
  }
  process(inputs, outputs) {
    const [left, right = left] = outputs[0];
    const { counters, samples, size } = this;
    let read = Atomics.load(counters, 1);
    const ready = (Atomics.load(counters, 0) - read) | 0;
    // wait for a little sound ahead, so a slow frame is not heard
    if (this.waiting && ready > 2200) this.waiting = false;
    // a touch faster or slower keeps the ring near its aim
    const step = this.step * (ready > 5000 ? 1.01 : ready < 1600 ? 0.99 : 1);
    for (let i = 0; i < left.length; i++) {
      if (this.waiting || ((Atomics.load(counters, 0) - read) | 0) < 2) {
        this.waiting = true;
        // fades out instead of clicking
        this.last[0] *= 0.995;
        this.last[1] *= 0.995;
      } else {
        const a = (read % size) * 2, b = ((read + 1) % size) * 2;
        this.last[0] = samples[a] + (samples[b] - samples[a]) * this.at;
        this.last[1] = samples[a + 1] + (samples[b + 1] - samples[a + 1]) * this.at;
        this.at += step;
        while (this.at >= 1) { this.at--; read++; }
      }
      left[i] = this.last[0];
      right[i] = this.last[1];
    }
    Atomics.store(counters, 1, read);
    return true;
  }
}
registerProcessor('player', Player);
