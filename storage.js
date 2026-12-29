// The player's own files (saves, skins, settings), kept in this browser with IndexedDB.
const NAME = 'blueorb', FILES = 'files';

function open() {
  return new Promise((done, fail) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(FILES);
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error);
  });
}

async function run(mode, work) {
  const base = await open();
  try {
    return await new Promise((done, fail) => {
      const transaction = base.transaction(FILES, mode, { durability: 'strict' });
      let result;
      const request = work(transaction.objectStore(FILES));
      if (request) request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => done(result);
      transaction.onerror = transaction.onabort = () => fail(transaction.error);
    });
  } finally {
    base.close();
  }
}

export const read = (path) => run('readonly', (store) => store.get(path));
export const write = (path, data) => run('readwrite', (store) => store.put(data, path));
export const remove = (path) => run('readwrite', (store) => store.delete(path));

// Applies many changes at once, so a save is stored whole or not at all.
export const writeAll = (changes) => run('readwrite', (store) => {
  for (const [path, data] of changes) data === null ? store.delete(path) : store.put(data, path);
});

// The paths under a folder.
export const names = (folder) => run('readonly', (store) => store.getAllKeys(IDBKeyRange.bound(folder, folder + '\uffff')));

// Every [path, data] under a folder.
export async function under(folder) {
  const range = IDBKeyRange.bound(folder, folder + '\uffff');
  const keys = await run('readonly', (store) => store.getAllKeys(range));
  const values = await run('readonly', (store) => store.getAll(range));
  return keys.map((key, i) => [key, values[i]]);
}
