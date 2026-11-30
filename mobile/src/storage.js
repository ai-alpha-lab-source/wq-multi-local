// Persistent Tablet Storage backed by IndexedDB + Native Android SharedPreferences backup
import { Capacitor, registerPlugin } from '@capacitor/core';

const DB_NAME = 'wq_tablet_memory';
const STORE_NAME = 'kv';
const DB_VERSION = 1;
const Background = registerPlugin('Background');

export class TabletStorage {
  constructor() {
    this.cache = new Map();
    this.db = null;
    this._initialized = false;
  }

  _hasNativeStore() {
    return Boolean(Capacitor?.isNativePlatform?.() && Capacitor?.isPluginAvailable?.('Background'));
  }

  _mirrorSetNative(key, value) {
    if (!this._hasNativeStore()) return;
    try {
      Background.kvSet?.({ key: String(key), value: JSON.stringify(value) })?.catch?.(() => {});
    } catch {
      // ignore
    }
  }

  _mirrorDeleteNative(key) {
    if (!this._hasNativeStore()) return;
    try {
      Background.kvDelete?.({ key: String(key) })?.catch?.(() => {});
    } catch {
      // ignore
    }
  }

  async init() {
    if (this._initialized) return;
    if (typeof indexedDB !== 'undefined') {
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
    }

    // Restore any keys from native SharedPreferences (survives WebView cache resets / OTA reloads)
    if (this._hasNativeStore()) {
      try {
        const res = await Background.kvGetAll?.();
        const nativeMap = res?.data && typeof res.data === 'object' ? res.data : {};
        for (const [k, rawJson] of Object.entries(nativeMap)) {
          if (!this.cache.has(k) && typeof rawJson === 'string') {
            try {
              const parsed = JSON.parse(rawJson);
              this.cache.set(k, parsed);
              if (this.db) {
                const tx = this.db.transaction(STORE_NAME, 'readwrite');
                tx.objectStore(STORE_NAME).put(parsed, k);
              }
            } catch {
              // ignore corrupted entry
            }
          }
        }
        // Mirror existing IndexedDB keys back into native store if missing
        for (const [k, val] of this.cache.entries()) {
          if (!(k in nativeMap)) {
            this._mirrorSetNative(k, val);
          }
        }
      } catch {
        // ignore native restore error
      }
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
    this._mirrorSetNative(key, value);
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
    this._mirrorDeleteNative(key);
  }

  deletePrefix(prefix) {
    for (const k of Array.from(this.cache.keys())) {
      if (k.startsWith(prefix)) {
        this.delete(k);
      }
    }
  }
}
