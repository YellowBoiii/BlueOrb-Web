// The site's service worker. It keeps the page's own files so the game starts without a network, and adds the two headers
// that shared memory needs and that GitHub Pages cannot send. stamp.py writes the two lines below when the site is made.
const VERSION = 'cc4126cb5798';
const FILES = {"app.js": "14f281933e67a29a", "controls.js": "e9007fbe0e424752", "emu.js": "a881466da4c38481", "gl.js": "44e2ce6654a5c7ae", "icon-180.png": "41772384147e7a44", "icon-192.png": "9606e3557d427219", "icon-512.png": "e263ebfd441231a9", "icon-mask.png": "e0c62d843bcb7694", "icon.svg": "835b2eb159968e04", "index.html": "4a573d0d1c020925", "keep.js": "463635162f317dc1", "manifest.webmanifest": "cc08c4ec1c72e478", "multi.js": "6e4637ccff80dd18", "net.js": "d74b76f5efe1eda8", "raster.glsl": "3faa976cbaa98555", "shared.js": "c5f21d6b663db382", "skin.js": "f686e8f18027f683", "sound.js": "834c42535a261a93", "storage.js": "a044213817239a62", "style.css": "6b3d5c271b88f5bf", "threads.js": "6a0ca8ccbe83d4d7", "wasi.js": "5e0f5d1d983b1ad2", "zakuro.wasm": "c8206f90c256910d"};
const NAME = `blueorb-site-${VERSION}`;
const kept = VERSION !== 'dev';
const address = (path) => new URL(path, self.registration.scope).href;

const hex = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
// every file of this version, or none: a page made of two versions would break
async function fill() {
  const cache = await caches.open(NAME);
  await Promise.all(Object.entries(FILES).map(async ([path, sum]) => {
    if (await cache.match(address(path))) return;
    const response = await fetch(address(path), { cache: 'no-store' });
    if (!response.ok) throw new Error(`${path} : ${response.status}`);
    const data = await response.arrayBuffer();
    if (await hex(data) !== sum) throw new Error(`${path} : autre version`);
    await cache.put(address(path), new Response(data, { headers: { 'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream' } }));
  }));
}
let filling = null;
const complete = () => (filling ||= fill().then(() => true, (error) => { filling = null; throw error; }));

self.addEventListener('install', (event) => event.waitUntil((async () => {
  const first = !self.registration.active;
  if (kept) {
    // the very first time the page needs the headers even if the files cannot be kept yet
    try { await complete(); } catch (error) { if (!first) throw error; }
  }
  if (first || !kept) await self.skipWaiting();
})()));
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('blueorb-site-') && name !== NAME) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('message', (event) => {
  if (event.data === 'replace') self.skipWaiting();
  if (event.data === 'offline?') {
    const port = event.ports[0];
    event.waitUntil(kept ? complete().then(() => port.postMessage(true), () => port.postMessage(false)) : Promise.resolve(port.postMessage(false)));
  }
});

function dressed(response) {
  if (response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || (request.cache === 'only-if-cached' && request.mode !== 'same-origin')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  url.search = url.hash = '';
  if (url.href === self.registration.scope) url.pathname += 'index.html';
  event.respondWith((async () => {
    // served from the kept copy only once it is whole
    if (kept) {
      const cache = await caches.open(NAME), found = await cache.match(url.href);
      if (found && (await cache.keys()).length >= Object.keys(FILES).length) return dressed(found);
    }
    return dressed(await fetch(request));
  })());
});
