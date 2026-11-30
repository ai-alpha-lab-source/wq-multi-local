// Persistent Tablet Storage backed by IndexedDB (with in-memory cache for fast synchronous reads)
const DB_NAME = 'wq_tablet_memory';
const STORE_NAME = 'kv';
const DB_VERSION = 1;

export class TabletStorage {
  constructor() {
    this.cache = new Map();
    this.db = null;
    this._initialized = false;
  }

  async init() {
    if (this._initialized) return;
    if (typeof indexedDB === 'undefined') {
      this._initialized = true;
      return;
    }

    this.db = await new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });

    if (this.db) {
      await new Promise((resolve) => {
        const tx = this.db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.openCursor();
        req.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            this.cache.set(String(cursor.key), cursor.value);
            cursor.continue();
          } else {
            resolve();
          }
        };
        req.onerror = () => resolve();
      });
    }

    this._initialized = true;
  }

  get(key, fallback = null) {
    if (!this.cache.has(key)) return fallback;
    return this.cache.get(key);
  }

  set(key, value) {
    this.cache.set(key, value);
    if (this.db) {
      try {
        const tx = this.db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
      } catch (e) {
        console.error(`IndexedDB write failed for ${key}:`, e.message);
      }
    }
  }

  delete(key) {
    this.cache.delete(key);
    if (this.db) {
      try {
        const tx = this.db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
      } catch {
        // ignore
      }
    }
  }

  deletePrefix(prefix) {
    for (const k of Array.from(this.cache.keys())) {
      if (k.startsWith(prefix)) {
        this.delete(k);
      }
    }
  }
}
