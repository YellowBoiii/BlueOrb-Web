// Reads a model the way the game will, away from it, and answers what is wrong with it ('' when nothing is).
import { Files, wasi } from './wasi.js';

onmessage = async ({ data }) => {
  try {
    const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
    const module = await WebAssembly.compileStreaming(fetch(new URL('./zakuro.wasm', import.meta.url)));
    const { exports } = await WebAssembly.instantiate(module, wasi({ memory, files: new Files() }));
    exports._initialize();
    const at = exports.inbox(data.length) >>> 0;
    new Uint8Array(memory.buffer).set(data, at);
    const from = exports.wear() ? exports.text_ptr() >>> 0 : 0;
    postMessage(from ? new TextDecoder().decode(new Uint8Array(memory.buffer).slice(from, from + exports.text_len())) : '');
  } catch (error) {
    console.warn(error);
    postMessage('fichier .glb illisible');
  }
};
