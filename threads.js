// A thread of the emulator. It waits for work in its slot of the shared table, runs it, and waits again.
import { wasi } from './wasi.js';

onmessage = ({ data }) => {
  const { module, memory, table, slot, env } = data;
  postMessage('ready');
  const imports = wasi({ memory, env, print: (line) => console.warn(line) });
  for (;;) {
    Atomics.wait(table, slot, 0);
    if (Atomics.load(table, slot) !== 2) { Atomics.wait(table, slot, 1); }
    if (Atomics.load(table, slot) !== 2) continue;
    const instance = new WebAssembly.Instance(module, imports);
    instance.exports.wasi_thread_start(Atomics.load(table, slot + 1), Atomics.load(table, slot + 2));
    Atomics.store(table, slot, 0);
  }
};
