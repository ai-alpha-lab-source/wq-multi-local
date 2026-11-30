// Pure-JS / Capacitor Native Platform Utilities (Zero Node dependencies)
import { Capacitor, CapacitorCookies, CapacitorHttp, registerPlugin } from '@capacitor/core';

const DirectHttp = registerPlugin('DirectHttp');
const Background = registerPlugin('Background');

export function nativeSleep(ms) {
  const delay = Math.max(0, Number(ms) || 0);
  if (Capacitor?.isNativePlatform?.() && Capacitor?.isPluginAvailable?.('Background')) {
    return Background.sleep({ ms: Math.max(1, Math.round(delay)) }).catch(
      () => new Promise(r => setTimeout(r, delay))
    );
  }
  return new Promise(r => setTimeout(r, delay));
}

export async function requestBackgroundPermissions() {
  if (!Capacitor?.isNativePlatform?.() || !Capacitor?.isPluginAvailable?.('Background')) {
    return { notifications: true, batteryOptimizationIgnored: true };
  }
  try {
    return await Background.requestPermissions();
  } catch {
    return { notifications: false, batteryOptimizationIgnored: false };
  }
}

export async function startBackgroundService(title, text) {
  if (!Capacitor?.isNativePlatform?.() || !Capacitor?.isPluginAvailable?.('Background')) return;
  try {
    await Background.startService({ title, text });
  } catch {
    // ignore if unsupported
  }
}

export async function stopBackgroundService() {
  if (!Capacitor?.isNativePlatform?.() || !Capacitor?.isPluginAvailable?.('Background')) return;
  try {
    await Background.stopService();
  } catch {
    // ignore
  }
}

export async function checkOnline() {
  if (Capacitor?.isNativePlatform?.() && Capacitor?.isPluginAvailable?.('Background')) {
    try {
      const res = await Background.isOnline();
      return Boolean(res?.connected);
    } catch {
      // fall through
    }
  }
  return globalThis.navigator?.onLine !== false;
}

export function onNetworkChanged(handler) {
  const cleanups = [];
  if (Capacitor?.isNativePlatform?.() && Capacitor?.isPluginAvailable?.('Background')) {
    const p = Background.addListener?.('networkChanged', (ev) => {
      if (typeof ev?.connected === 'boolean') handler(ev.connected);
    });
    Promise.resolve(p).then(handle => {
      if (handle?.remove) cleanups.push(() => handle.remove());
    }).catch(() => {});
  }
  if (typeof globalThis.window?.addEventListener === 'function') {
    const onOff = () => handler(false);
    const onOn = () => handler(true);
    globalThis.window.addEventListener('offline', onOff);
    globalThis.window.addEventListener('online', onOn);
    cleanups.push(() => {
      globalThis.window.removeEventListener('offline', onOff);
      globalThis.window.removeEventListener('online', onOn);
    });
  }
  return () => cleanups.forEach(fn => { try { fn(); } catch {} });
}

export function isNetworkError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('unable to resolve host') ||
    msg.includes('network is unreachable') ||
    msg.includes('failed to connect') ||
    msg.includes('software caused connection abort') ||
    msg.includes('connection reset') ||
    msg.includes('no address associated with hostname') ||
    msg.includes('timed out')
  );
}

export class TinyEventEmitter {
  constructor() {
    this._listeners = new Map();
  }

  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(fn);
    return this;
  }

  off(event, fn) {
    this._listeners.get(event)?.delete(fn);
    return this;
  }

  removeAllListeners(event) {
    if (event) this._listeners.delete(event);
    else this._listeners.clear();
  }

  emit(event, ...args) {
    const set = this._listeners.get(event);
    if (!set) return false;
    for (const fn of Array.from(set)) {
      try {
        fn(...args);
      } catch (e) {
        console.error(`Event listener error (${event}):`, e);
      }
    }
    return true;
  }
}

export function randomHex(bytes = 4) {
  const arr = new Uint8Array(bytes);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Synchronous pure-JS SHA-256 (returns lowercase hex)
export function sha256Hex(message) {
  const utf8 = new TextEncoder().encode(String(message));
  const words = [];
  for (let i = 0; i < utf8.length; i++) {
    words[i >> 2] |= utf8[i] << (24 - (i % 4) * 8);
  }
  const bitLen = utf8.length * 8;
  words[bitLen >> 5] |= 0x80 << (24 - (bitLen % 32));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);

  for (let i = 0; i < words.length; i += 16) {
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      if (t < 16) w[t] = words[i + t] | 0;
      else {
        const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
        const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) | 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }

  return H.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

export async function clearDomainCookies(url) {
  if (!Capacitor?.isNativePlatform?.() || !url) return;
  try {
    await CapacitorCookies?.clearCookies?.({ url });
  } catch {
    // ignore cookie cleanup errors on unsupported webviews
  }
}

export async function nativeFetch(url, options = {}) {
  const isNative = Boolean(Capacitor?.isNativePlatform?.());
  if (!isNative) {
    return globalThis.fetch(url, options);
  }

  const headers = { ...(options.headers || {}) };
  if (!Object.keys(headers).some(k => k.toLowerCase() === 'accept')) {
    headers['Accept'] = 'application/json, text/plain, */*';
  }
  const data = typeof options.body === 'string'
    ? options.body
    : (options.body != null ? JSON.stringify(options.body) : undefined);

  const useDirect = Boolean(Capacitor?.isPluginAvailable?.('DirectHttp'));
  const res = useDirect
    ? await DirectHttp.request({
        url,
        method: options.method || 'GET',
        headers,
        data
      })
    : await CapacitorHttp.request({
        url,
        method: options.method || 'GET',
        headers,
        data,
        responseType: 'text'
      });

  const rawHeaders = res.headers || {};
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    headers: {
      get(name) {
        const target = name.toLowerCase();
        for (const [k, v] of Object.entries(rawHeaders)) {
          if (k.toLowerCase() === target) {
            return Array.isArray(v) ? v.join(', ') : String(v);
          }
        }
        return null;
      }
    },
    async json() {
      if (typeof res.data === 'string') return JSON.parse(res.data || '{}');
      return res.data ?? {};
    },
    async text() {
      if (typeof res.data === 'string') return res.data;
      return JSON.stringify(res.data ?? '');
    }
  };
}
