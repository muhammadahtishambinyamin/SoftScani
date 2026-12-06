const DB_NAME = 'softscani-share-db';
const STORE_NAME = 'shared_files';

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeSharedFiles(files) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    for (const file of files) {
      store.add({
        name: file.name || `shared_${Date.now()}`,
        type: file.type || 'application/octet-stream',
        blob: file
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const files = formData.getAll('files').filter((item) => item && typeof item === 'object');
          if (files.length > 0) {
            await storeSharedFiles(files);
          }
          const redirectParams = new URLSearchParams({ shared: '1' });
          const q = url.searchParams.get('q');
          const shopId = url.searchParams.get('shopId');
          if (q) redirectParams.set('q', q);
          else if (shopId) redirectParams.set('shopId', shopId);
          return Response.redirect(`/?${redirectParams.toString()}`, 303);
        } catch (err) {
          console.error('Share target handler failed:', err);
          return Response.redirect('/?shareError=1', 303);
        }
      })()
    );
  }
});
