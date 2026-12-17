const db = new Promise((resolve, reject) => {
  const request = indexedDB.open('write', 2);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains('images')) request.result.createObjectStore('images');
    request.result.createObjectStore('writer');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function transact(store, mode, operation) {
  const database = await db;
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, mode);
    let request;
    try {
      request = operation(transaction.objectStore(Array.isArray(store) ? store[0] : store));
    } catch (error) {
      // A synchronous clone/put failure must also roll back earlier writes.
      transaction.abort();
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error ?? new Error('Storage transaction aborted'));
    transaction.onerror = event => reject(event.target.error ?? transaction.error ?? new Error('Storage write failed'));
  });
}

export const read = (key) => transact('writer', 'readonly', store => store.get(key));
export const write = (key, value) => transact('writer', 'readwrite', store => store.put(value, key));
