let database;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("pdf-reader-library", 2);
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) {
        request.result.createObjectStore("documents", { keyPath: "id" });
        request.result.createObjectStore("files");
      }
      request.result.createObjectStore("parsed-pdfs");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

async function transact(stores, mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    transaction.onabort = () => reject(transaction.error ?? new Error("Library operation aborted"));
    const request = operation(transaction);
    transaction.oncomplete = () => resolve(request?.result);
  });
}

export function saveFile(file) {
  const entry = { id: crypto.randomUUID(), name: file.name, offset: 0, updatedAt: Date.now() };
  return transact(["documents", "files"], "readwrite", transaction => {
    transaction.objectStore("documents").add(entry);
    transaction.objectStore("files").add(file, entry.id);
  }).then(() => entry);
}

export async function listFiles() {
  const entries = await transact(["documents"], "readonly", transaction =>
    transaction.objectStore("documents").getAll());
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function openFile(id) {
  return transact(["files"], "readonly", transaction => transaction.objectStore("files").get(id));
}

export function removeFile(id) {
  return transact(["documents", "files"], "readwrite", transaction => {
    transaction.objectStore("documents").delete(id);
    transaction.objectStore("files").delete(id);
  });
}

export function savePosition(id, offset) {
  return transact(["documents"], "readwrite", transaction => {
    const store = transaction.objectStore("documents");
    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result) store.put({ ...request.result, offset, updatedAt: Date.now() });
    };
  });
}


export function loadParsedPdf(key) {
  return transact(["parsed-pdfs"], "readonly", transaction => transaction.objectStore("parsed-pdfs").get(key));
}

export function saveParsedPdf(key, record) {
  return transact(["parsed-pdfs"], "readwrite", transaction => transaction.objectStore("parsed-pdfs").put(record, key));
}
