// Pure-JS / Capacitor Tablet Simulation Engine (100% In-Tablet Memory & Native HTTP)
import { ClassicExpressionGenerator, DEFAULT_DAYS, MATRIX_OPERATORS } from '../../src/expression-generator.js';
import {
  TinyEventEmitter,
  randomHex,
  toBase64,
  sha256Hex,
  nativeFetch,
  clearDomainCookies,
  nativeSleep,
  checkOnline,
  isNetworkError
} from './platform.js';

export const MAX_ACCOUNTS = 1;

const BRAIN_USER_AGENT = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

function getLocalDateKey(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function extractSessionCookie(setCookieHeader) {
  if (!setCookieHeader) return null;
  const raw = String(setCookieHeader);
  // WorldQuant Brain auth relies on the JWT `t=` cookie; keep it clean like PC `setCookie.split(';')[0]`.
  const tokenMatch = raw.match(/(?:^|[,\s])(t=[^;\s,]+)/);
  if (tokenMatch) return tokenMatch[1];
  const firstKv = raw.split(';')[0]?.trim();
  return firstKv && firstKv.includes('=') ? firstKv : null;
}

export class TabletWorldQuantClient extends TinyEventEmitter {
  constructor(options = {}) {
    super();
    this.accountId = options.accountId || 'default';
    this.accountLabel = options.label || options.email || this.accountId;
    this.baseUrl = options.baseUrl || 'https://api.worldquantbrain.com';
    this.email = (options.email || '').trim();
    this.password = (options.password || '').trim();
    this.cookie = null;
    this.user = null;
    this.lastRequestTime = 0;
    this.minIntervalMs = 650;
    this._authPromise = null;
  }

  updateCredentials({ email, password, label }) {
    const nextEmail = (email ?? this.email).trim();
    const nextPassword = (password ?? this.password).trim();
    const changed = nextEmail !== this.email || nextPassword !== this.password;
    this.email = nextEmail;
    this.password = nextPassword;
    if (label !== undefined) this.accountLabel = label || nextEmail || this.accountId;
    if (changed) {
      this.cookie = null;
      this.user = null;
    }
  }

  log(level, message) {
    this.emit('log', {
      level,
      message,
      accountId: this.accountId,
      accountLabel: this.accountLabel,
      timestamp: new Date().toISOString()
    });
  }

  async authenticate() {
    if (!this.email || !this.password) {
      const errMsg = `[${this.accountLabel}] Missing WorldQuant credentials.`;
      this.log('error', errMsg);
      throw new Error(errMsg);
    }
    if (this._authPromise) return this._authPromise;

    this._authPromise = (async () => {
      try {
        this.log('info', `Authenticating with Brain API (${this.email})...`);
        await clearDomainCookies(this.baseUrl);
        const authHeader = 'Basic ' + toBase64(`${this.email}:${this.password}`);

        const res = await nativeFetch(`${this.baseUrl}/authentication`, {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            Accept: 'application/json, text/plain, */*',
            'User-Agent': BRAIN_USER_AGENT
          }
        });

        if (res.status === 201 || res.status === 200) {
          const setCookie = res.headers.get('set-cookie');
          const extracted = extractSessionCookie(setCookie);
          if (extracted) this.cookie = extracted;

          let data = {};
          try {
            data = await res.json();
          } catch {
            // ignore empty body
          }
          this.user = (data.user && typeof data.user === 'object') ? data.user : (typeof data === 'object' ? data : {});
          if (!this.user.email) this.user.email = this.email;
          if (!this.user.id) this.user.id = this.email.split('@')[0];

          try {
            const selfRes = await this.request('/users/self');
            if (selfRes.ok) {
              const selfData = await selfRes.json();
              this.user = { ...this.user, ...selfData };
            }
          } catch {
            // non-critical
          }

          this.log('success', `Authenticated as ${this.user.id || this.email}`);
          return true;
        }

        const errText = await res.text();
        this.cookie = null;
        this.log('error', `Authentication failed (${res.status}): ${errText}`);
        throw new Error(`Authentication failed (${res.status}): ${errText}`);
      } finally {
        this._authPromise = null;
      }
    })();

    return this._authPromise;
  }

  async request(endpoint, options = {}, retries = 3) {
    if (!this.cookie) {
      await this.authenticate();
    }

    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.minIntervalMs) {
      await nativeSleep(this.minIntervalMs - elapsed);
    }
    this.lastRequestTime = Date.now();

    const url = endpoint.startsWith('http')
      ? endpoint
      : `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;

    const headers = {
      Accept: 'application/json, text/plain, */*',
      'User-Agent': BRAIN_USER_AGENT,
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...(options.headers || {})
    };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await nativeFetch(url, { ...options, headers });

    if (res.status === 401 && retries > 0) {
      this.log('warning', 'Session expired. Re-authenticating...');
      this.cookie = null;
      await this.authenticate();
      return this.request(endpoint, options, retries - 1);
    }

    if (res.status === 429) {
      const resetHeader = res.headers.get('ratelimit-reset');
      const waitSec = resetHeader ? Math.max(parseInt(resetHeader, 10) || 10, 3) : 10;
      this.log('warning', `Rate limit hit (429). Waiting ${waitSec}s before retrying...`);
      await nativeSleep((waitSec + 1) * 1000);
      if (retries > 0) return this.request(endpoint, options, retries - 1);
    }

    return res;
  }

  async getCategories() {
    const res = await this.request('/data-categories');
    if (!res.ok) throw new Error(`Failed to fetch categories (${res.status})`);
    return await res.json();
  }

  async getSimulationOptions() {
    const res = await this.request('/simulations', { method: 'OPTIONS' });
    if (!res.ok) throw new Error(`Failed to fetch simulation options (${res.status})`);
    const raw = await res.json();
    const settingsChildren = raw?.actions?.POST?.settings?.children || {};
    const equityNode = settingsChildren?.instrumentType?.choices?.EQUITY
      || settingsChildren?.instrumentType?.children
      || null;

    const regions = {};
    const regionChoices = equityNode?.region?.choices || settingsChildren?.region?.choices;
    if (regionChoices && typeof regionChoices === 'object' && !Array.isArray(regionChoices)) {
      for (const [regId, regVal] of Object.entries(regionChoices)) {
        const universesRaw = regVal?.universe?.choices || regVal?.universe || [];
        const delaysRaw = regVal?.delay?.choices || regVal?.delay || [];
        const neutRaw = regVal?.neutralization?.choices || regVal?.neutralization || [];
        const extractList = (src) => {
          if (Array.isArray(src)) return src.map(x => (typeof x === 'object' ? (x.value ?? x.id) : x)).filter(x => x != null);
          if (src && typeof src === 'object') return Object.keys(src);
          return [];
        };
        regions[regId] = {
          universes: extractList(universesRaw),
          delays: extractList(delaysRaw).map(Number).filter(Number.isFinite),
          neutralizations: extractList(neutRaw)
        };
      }
    }
    return { regions, rawAvailable: Object.keys(regions).length > 0 };
  }

  async getDatasets(categoryId, options = {}) {
    const pageLimit = Math.min(Number(options.limit || 50), 50);
    const maxItems = Math.min(Number(options.maxItems || 250), 500);
    const all = [];
    let offset = 0;

    while (all.length < maxItems) {
      const params = new URLSearchParams({
        limit: String(pageLimit),
        offset: String(offset),
        delay: String(options.delay ?? 1),
        instrumentType: 'EQUITY',
        region: options.region || 'USA',
        universe: options.universe || 'TOP3000'
      });
      if (categoryId) params.set('category', categoryId);
      const res = await this.request(`/data-sets?${params.toString()}`);
      if (!res.ok) throw new Error(`Failed to fetch datasets (${res.status}): ${await res.text()}`);
      const data = await res.json();
      const batch = Array.isArray(data.results) ? data.results : [];
      if (batch.length === 0) break;
      all.push(...batch);
      offset += batch.length;
      const total = Number(data.count || 0);
      if (batch.length < pageLimit || (total > 0 && offset >= total)) break;
    }

    // Sort datasets so highest alphaCount datasets appear first cleanly
    return all.sort((a, b) => Number(b.alphaCount || 0) - Number(a.alphaCount || 0));
  }

  async getDataFieldsPage(datasetId, options = {}) {
    const limit = Math.min(Number(options.limit || 50), 50);
    const offset = Math.max(Number(options.offset || 0), 0);
    const params = new URLSearchParams({
      'dataset.id': datasetId,
      delay: String(options.delay ?? 1),
      instrumentType: 'EQUITY',
      region: options.region || 'USA',
      universe: options.universe || 'TOP3000',
      order: options.order || '-alphaCount',
      limit: String(limit),
      offset: String(offset)
    });
    if (options.search) params.set('search', String(options.search).trim());
    const res = await this.request(`/data-fields?${params.toString()}`);
    if (!res.ok) throw new Error(`Failed to fetch fields for ${datasetId} (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const results = Array.isArray(data.results) ? data.results : [];
    const count = Number.isFinite(Number(data.count)) ? Number(data.count) : results.length;
    return { results, count };
  }

  async getDataFields(datasetId, options = {}) {
    const page = await this.getDataFieldsPage(datasetId, { limit: Math.min(Number(options.limit || 30), 50), ...options });
    return page.results;
  }

  async postSimulation(expression, customSettings = {}) {
    const rawDelay = Number(customSettings.delay ?? 1);
    const rawDecay = Number(customSettings.decay ?? 0);
    const rawTruncation = Number(customSettings.truncation ?? 0.08);
    const settings = {
      instrumentType: 'EQUITY',
      region: customSettings.region || 'USA',
      universe: customSettings.universe || 'TOP3000',
      delay: Number.isFinite(rawDelay) ? rawDelay : 1,
      decay: Number.isFinite(rawDecay) && rawDecay >= 0 ? rawDecay : 0,
      neutralization: customSettings.neutralization || 'SUBINDUSTRY',
      truncation: Number.isFinite(rawTruncation) && rawTruncation > 0 ? rawTruncation : 0.08,
      pasteurization: customSettings.pasteurization || 'ON',
      unitHandling: customSettings.unitHandling || 'VERIFY',
      nanHandling: customSettings.nanHandling || 'ON',
      maxTrade: 'OFF',
      maxPosition: 'OFF',
      language: 'FASTEXPR',
      visualization: false
    };
    const payloadStr = JSON.stringify({ type: 'REGULAR', settings, regular: String(expression) });

    let res = await this.request('/simulations', {
      method: 'POST',
      body: payloadStr
    });
    if (res.status >= 500 && res.status < 600) {
      await nativeSleep(1500);
      res = await this.request('/simulations', {
        method: 'POST',
        body: payloadStr
      });
    }
    if (res.status === 201) {
      const location = res.headers.get('location');
      const simId = location ? location.replace(/\/+$/, '').split('/').pop() : null;
      return { simId, location, settings };
    }
    const errBody = await res.text();
    const ctx = `${settings.region}/${settings.universe}/d${settings.delay}/k${settings.decay}/${settings.neutralization}/t${settings.truncation}`;
    throw new Error(`Simulation start failed (${res.status}) [${ctx}]: ${errBody}`);
  }

  async pollSimulation(simId) {
    const res = await this.request(`/simulations/${simId}`);
    if (!res.ok) throw new Error(`Failed to poll simulation ${simId} (${res.status})`);
    return await res.json();
  }

  async getAlpha(alphaId) {
    const res = await this.request(`/alphas/${alphaId}`);
    if (!res.ok) throw new Error(`Failed to get alpha ${alphaId} (${res.status})`);
    return await res.json();
  }

  async checkAlphaSubmission(alphaId, maxWaitMs = 45000) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      const res = await this.request(`/alphas/${alphaId}/check`);
      const retryAfter = Number(res.headers.get('retry-after') || 0);
      if (res.status === 202 || retryAfter > 0) {
        const waitMs = Math.min(Math.max((retryAfter || 2) * 1000, 1000), 10000);
        await nativeSleep(waitMs);
        continue;
      }
      if (!res.ok) throw new Error(`Check submission failed (${res.status})`);
      return await res.json();
    }
    throw new Error('Check submission timed out');
  }

  async getUserAlphas(options = {}) {
    const limit = Math.min(Math.max(Number(options.limit || 100), 1), 100);
    const offset = Number(options.offset || 0);
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (options.order) params.set('order', options.order);
    if (options.status) params.set('status', options.status);
    const res = await this.request(`/users/self/alphas?${params.toString()}`);
    if (!res.ok) throw new Error(`Failed to fetch user alphas (${res.status}): ${await res.text()}`);
    return await res.json();
  }

  async fetchAllUserAlphas(maxAlphas = 50000) {
    const seenIds = new Set();
    const allAlphas = [];
    const limit = 100;
    this.log('info', 'Querying WorldQuant Brain for all simulated & unsubmitted alphas...');

    let offset = 0;
    let retries = 0;
    while (allAlphas.length < maxAlphas) {
      try {
        const data = await this.getUserAlphas({ limit, offset });
        retries = 0;
        const results = data.results || (Array.isArray(data) ? data : []);
        if (!results || results.length === 0) break;

        for (const alpha of results) {
          if (alpha?.id && !seenIds.has(alpha.id)) {
            seenIds.add(alpha.id);
            allAlphas.push(alpha);
          }
        }
        offset += results.length;
        if (data.count != null && offset >= Number(data.count)) break;
        if (!data.next && results.length < limit) break;
      } catch (e) {
        retries++;
        if (retries <= 2) {
          this.log('warning', `Alpha sync retry ${retries}/2 at offset ${offset}: ${e.message}`);
          await new Promise(r => setTimeout(r, 2000));
          continue;
        }
        throw new Error(`Alpha sync interrupted at offset ${offset}: ${e.message}`);
      }
    }
    return allAlphas;
  }
}

export class TabletNotifier {
  constructor(config = {}) {
    this.telegramToken = config.telegramToken || '';
    this.telegramChatId = config.telegramChatId || '';
    this.discordWebhookUrl = config.discordWebhookUrl || '';
    this.ntfyTopic = config.ntfyTopic || '';
    this.ntfyServer = config.ntfyServer || 'https://ntfy.sh';
  }

  reloadConfig(cfg = {}) {
    if (cfg.telegramToken !== undefined) this.telegramToken = (cfg.telegramToken || '').trim();
    if (cfg.telegramChatId !== undefined) this.telegramChatId = (cfg.telegramChatId || '').trim();
    if (cfg.discordWebhookUrl !== undefined) this.discordWebhookUrl = (cfg.discordWebhookUrl || '').trim();
    if (cfg.ntfyTopic !== undefined) this.ntfyTopic = (cfg.ntfyTopic || '').trim();
    if (cfg.ntfyServer !== undefined && cfg.ntfyServer) this.ntfyServer = cfg.ntfyServer.trim();
  }

  isConfigured() {
    return Boolean((this.telegramToken && this.telegramChatId) || this.discordWebhookUrl || this.ntfyTopic);
  }

  getConfigSummary() {
    return {
      configured: this.isConfigured(),
      telegramConfigured: Boolean(this.telegramToken && this.telegramChatId),
      discordConfigured: Boolean(this.discordWebhookUrl),
      ntfyConfigured: Boolean(this.ntfyTopic),
      ntfyTopic: this.ntfyTopic,
      ntfyServer: this.ntfyServer
    };
  }

  exportConfig() {
    return {
      telegramToken: this.telegramToken,
      telegramChatId: this.telegramChatId,
      discordWebhookUrl: this.discordWebhookUrl,
      ntfyTopic: this.ntfyTopic,
      ntfyServer: this.ntfyServer
    };
  }

  async sendNotification(title, body, priority = 'default') {
    if (!this.isConfigured()) return { sent: false, reason: 'No notification channels configured.' };
    const results = {};
    if (this.ntfyTopic) {
      try {
        const res = await nativeFetch(`${this.ntfyServer}/${encodeURIComponent(this.ntfyTopic)}`, {
          method: 'POST',
          headers: { Title: title, Priority: priority === 'high' ? '5' : '3' },
          body
        });
        results.ntfy = res.ok;
      } catch (e) {
        results.ntfy = e.message;
      }
    }
    if (this.telegramToken && this.telegramChatId) {
      try {
        const res = await nativeFetch(`https://api.telegram.org/bot${this.telegramToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: this.telegramChatId, text: `${title}\n\n${body}` })
        });
        results.telegram = res.ok;
      } catch (e) {
        results.telegram = e.message;
      }
    }
    if (this.discordWebhookUrl) {
      try {
        const res = await nativeFetch(this.discordWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: `**${title}**\n${body}` })
        });
        results.discord = res.ok;
      } catch (e) {
        results.discord = e.message;
      }
    }
    return { sent: true, results };
  }

  async sendPassNotification(alpha) {
    const gradeTag = alpha.grade ? `[${alpha.grade}] ` : '';
    return this.sendNotification(
      `PASSED ${gradeTag}Alpha [${alpha.accountLabel || 'Account'}]`,
      `Grade: ${alpha.grade || 'Unrated'}\nFormula: ${alpha.code}\nSharpe: ${alpha.sharpe ?? 'N/A'} | Fitness: ${alpha.fitness ?? 'N/A'}`,
      'high'
    );
  }

  async sendPromisingNotification(alpha) {
    return this.sendNotification(
      `Promising Alpha [${alpha.accountLabel || 'Account'}]`,
      `Formula: ${alpha.code}\nSharpe: ${alpha.sharpe ?? 'N/A'} | Fitness: ${alpha.fitness ?? 'N/A'}`,
      'default'
    );
  }

  async sendTestNotification() {
    return this.sendNotification('WQ Tablet Agent Test Alert', 'Alerts are working from your tablet!');
  }
}

export class TabletDedupRegistry {
  constructor(storage, storageKey, initialCategoryIdx = 0) {
    this.storage = storage;
    this.storageKey = storageKey;
    this.registeredCodes = new Set();
    this.pendingClaims = new Set();
    this.exploredFields = new Set();
    this.completedDatasets = new Set();
    this.cursor = { categoryIdx: initialCategoryIdx, datasetIdx: 0, lastUpdated: null };
    this._cursorWriteCount = 0;
    this.load();
  }

  static normalize(code) {
    if (!code || typeof code !== 'string') return '';
    return code.trim().replace(/\s+/g, '').replace(/;+$/, '');
  }

  static getCompositeKey(code, settings = null) {
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return '';
    if (!settings || typeof settings !== 'object') return cleanCode;
    const region = (settings.region || 'USA').toUpperCase();
    const universe = (settings.universe || 'TOP3000').toUpperCase();
    const delay = settings.delay ?? 1;
    const decay = settings.decay ?? 0;
    const neut = (settings.neutralization || 'SUBINDUSTRY').toUpperCase();
    const trunc = Number(settings.truncation ?? 0.08).toFixed(4);
    return `${cleanCode}__${region}_${universe}_d${delay}_k${decay}_n${neut}_t${trunc}`;
  }

  hasSimulated(code, settings = null) {
    if (!code) return false;
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return false;
    if (!settings) return this.registeredCodes.has(cleanCode);
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    return this.registeredCodes.has(key) || this.registeredCodes.has(cleanCode);
  }

  has(code, settings = null) {
    if (!code) return false;
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    return this.hasSimulated(code, settings) || this.pendingClaims.has(key);
  }

  claimPending(code, settings = null) {
    if (!code) return false;
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    if (!key || this.has(code, settings)) return false;
    this.pendingClaims.add(key);
    return true;
  }

  markSimulated(code, settings = null, deferSave = false) {
    if (!code) return false;
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    this.pendingClaims.delete(key);
    if (this.hasSimulated(code, settings)) return false;
    this.registeredCodes.add(key);
    if (!deferSave) this.save();
    return true;
  }

  claim(code, settings = null, deferSave = false) {
    return this.markSimulated(code, settings, deferSave);
  }

  release(code, settings = null) {
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    return key ? this.pendingClaims.delete(key) : false;
  }

  clearMemory() {
    this.registeredCodes.clear();
    this.pendingClaims.clear();
    this.save();
  }

  markFieldExplored(fieldId) {
    if (fieldId) this.exploredFields.add(fieldId);
  }

  setCursor(categoryIdx, datasetIdx) {
    this.cursor.categoryIdx = Number(categoryIdx) || 0;
    this.cursor.datasetIdx = Number(datasetIdx) || 0;
    this.cursor.lastUpdated = new Date().toISOString();
    this._cursorWriteCount++;
    if (this._cursorWriteCount % 5 === 0) this.save();
  }

  flushCursor() {
    this.save();
    this._cursorWriteCount = 0;
  }

  ingestHistory(history = []) {
    let added = 0;
    for (const item of history) {
      if (item?.code && this.markSimulated(item.code, item.settings, true)) added++;
      if (item?.fieldId) this.exploredFields.add(item.fieldId);
    }
    if (added > 0) this.save();
    return added;
  }

  save() {
    this.storage.set(this.storageKey, {
      registeredCodes: Array.from(this.registeredCodes),
      exploredFields: Array.from(this.exploredFields),
      completedDatasets: Array.from(this.completedDatasets),
      cursor: this.cursor
    });
  }

  load() {
    const data = this.storage.get(this.storageKey);
    if (!data) return;
    if (Array.isArray(data.registeredCodes)) this.registeredCodes = new Set(data.registeredCodes);
    if (Array.isArray(data.exploredFields)) this.exploredFields = new Set(data.exploredFields);
    if (Array.isArray(data.completedDatasets)) this.completedDatasets = new Set(data.completedDatasets);
    if (data.cursor) {
      this.cursor = {
        categoryIdx: Number(data.cursor.categoryIdx) || 0,
        datasetIdx: Number(data.cursor.datasetIdx) || 0,
        lastUpdated: data.cursor.lastUpdated || null
      };
    }
  }

  exportState() {
    return {
      registeredCodes: Array.from(this.registeredCodes),
      exploredFields: Array.from(this.exploredFields),
      completedDatasets: Array.from(this.completedDatasets),
      cursor: this.cursor
    };
  }

  importState(state) {
    if (!state) return;
    if (Array.isArray(state.registeredCodes)) state.registeredCodes.forEach(c => this.registeredCodes.add(c));
    if (Array.isArray(state.exploredFields)) state.exploredFields.forEach(f => this.exploredFields.add(f));
    if (Array.isArray(state.completedDatasets)) state.completedDatasets.forEach(d => this.completedDatasets.add(d));
    if (state.cursor) this.cursor = { ...this.cursor, ...state.cursor };
    this.save();
  }
}

export class TabletGlobalAlphaMemory {
  constructor(storage) {
    this.storage = storage;
    this.memoryKey = 'global-memory';
    this.simulatedKeys = new Set();
    this.pendingKeys = new Set();
    this.load();
  }

  get size() {
    return this.simulatedKeys.size;
  }

  hasSimulated(code, settings = null) {
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    return this.simulatedKeys.has(key) || this.simulatedKeys.has(cleanCode);
  }

  has(code, settings = null) {
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    return this.hasSimulated(code, settings) || this.pendingKeys.has(key);
  }

  claimPending(code, settings = null) {
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    if (!key || this.has(code, settings)) return false;
    this.pendingKeys.add(key);
    return true;
  }

  releasePending(code, settings = null) {
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    return key ? this.pendingKeys.delete(key) : false;
  }

  markSimulated(code, settings = null, deferSave = false) {
    const cleanCode = TabletDedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = TabletDedupRegistry.getCompositeKey(code, settings);
    this.pendingKeys.delete(key);
    if (this.simulatedKeys.has(key)) return false;
    this.simulatedKeys.add(key);
    if (!deferSave) this.save();
    return true;
  }

  ingestFromRunners(runners) {
    let added = 0;
    for (const runner of runners) {
      if (Array.isArray(runner.history)) {
        for (const item of runner.history) {
          if (item?.code && this.markSimulated(item.code, item.settings, true)) added++;
        }
      }
      if (runner.dedupRegistry?.registeredCodes) {
        for (const key of runner.dedupRegistry.registeredCodes) {
          if (key && !this.simulatedKeys.has(key)) {
            this.simulatedKeys.add(key);
            added++;
          }
        }
      }
    }
    if (added > 0) this.save();
    return added;
  }

  clear() {
    this.simulatedKeys.clear();
    this.pendingKeys.clear();
    this.save();
  }

  save() {
    this.storage.set(this.memoryKey, {
      updatedAt: new Date().toISOString(),
      simulatedKeys: Array.from(this.simulatedKeys)
    });
  }

  load() {
    const data = this.storage.get(this.memoryKey);
    if (data && Array.isArray(data.simulatedKeys)) {
      this.simulatedKeys = new Set(data.simulatedKeys);
    }
  }

  exportState() {
    return { simulatedKeys: Array.from(this.simulatedKeys) };
  }

  importState(state) {
    if (!state || !Array.isArray(state.simulatedKeys)) return;
    state.simulatedKeys.forEach(k => k && this.simulatedKeys.add(k));
    this.save();
  }
}

export class TabletAccountRunner extends TinyEventEmitter {
  constructor(accountConfig, sharedContext) {
    super();
    this.id = accountConfig.id;
    this.label = accountConfig.label || accountConfig.email || this.id;
    this.email = accountConfig.email || '';
    this.password = accountConfig.password || '';
    this.enabled = accountConfig.enabled !== false;
    this.maxConcurrent = Math.min(Math.max(Number(accountConfig.maxConcurrent || 3), 1), 3);
    this.accountIndex = Number(accountConfig.index || 0);
    this.useCustomSettings = Boolean(accountConfig.useCustomSettings);
    this.customSettings = accountConfig.customSettings && typeof accountConfig.customSettings === 'object'
      ? { ...accountConfig.customSettings }
      : null;

    this.storage = sharedContext.storage;
    this.generator = sharedContext.generator;
    this.getSettings = sharedContext.getSettings;
    this.getAutoPilot = sharedContext.getAutoPilot;
    this.notifier = sharedContext.notifier;
    this.globalMemory = sharedContext.globalMemory || null;
    this.isSharedMemoryEnabled = sharedContext.isSharedMemoryEnabled || (() => false);
    this.onNetworkDisconnect = sharedContext.onNetworkDisconnect || null;

    this.historyKey = `acc:${this.id}:history`;
    this.promisingKey = `acc:${this.id}:promising`;
    this.statsKey = `acc:${this.id}:stats`;

    this.client = new TabletWorldQuantClient({
      accountId: this.id,
      label: this.label,
      email: this.email,
      password: this.password
    });
    this.client.on('log', (entry) => this.emit('log', entry));

    this.dedupRegistry = new TabletDedupRegistry(this.storage, `acc:${this.id}:registry`, 0);

    this.status = 'STOPPED';
    this.lastError = null;
    this.queue = [];
    this.slots = Array(this.maxConcurrent).fill(null);
    this.history = [];
    this.promisingAlphas = [];
    this.lifetimeStats = { totalSimulated: 0, totalPassed: 0, totalPromising: 0 };
    this.dailyStats = { date: getLocalDateKey(), simulated: 0, passed: 0, promising: 0 };

    this.categories = [];
    this.datasets = [];
    this.currentCategoryIdx = Number(this.dedupRegistry.cursor.categoryIdx) || 0;
    this.currentDatasetIdx = Number(this.dedupRegistry.cursor.datasetIdx) || 0;
    this.currentFieldOffset = 0;
    this.isFetchingData = false;
    this._explorationVersion = 0;
    this._syncedThisSession = false;
    this._lastSyncedAt = 0;
    this._consecutiveSimErrors = 0;
    this._needsStaggerInit = !this.dedupRegistry.cursor.lastUpdated;

    this.loadData();
  }

  ensureTodayStats() {
    const today = getLocalDateKey();
    if (!this.dailyStats || this.dailyStats.date !== today) {
      this.dailyStats = { date: today, simulated: 0, passed: 0, promising: 0 };
    }
    return this.dailyStats;
  }

  loadData() {
    const hist = this.storage.get(this.historyKey);
    if (Array.isArray(hist)) {
      this.history = hist.sort((a, b) => new Date(b.dateSimulated || 0) - new Date(a.dateSimulated || 0));
      this.dedupRegistry.ingestHistory(this.history);
    }
    const prom = this.storage.get(this.promisingKey);
    if (Array.isArray(prom)) this.promisingAlphas = prom;

    const today = getLocalDateKey();
    let loadedDaily = false;
    const st = this.storage.get(this.statsKey);
    if (st && typeof st === 'object') {
      this.lifetimeStats = {
        totalSimulated: Number(st.totalSimulated || 0),
        totalPassed: Number(st.totalPassed || 0),
        totalPromising: Number(st.totalPromising || 0)
      };
      if (st.dailyStats && st.dailyStats.date === today) {
        this.dailyStats = {
          date: today,
          simulated: Number(st.dailyStats.simulated || 0),
          passed: Number(st.dailyStats.passed || 0),
          promising: Number(st.dailyStats.promising || 0)
        };
        loadedDaily = true;
      }
    } else if (this.history.length > 0) {
      this.lifetimeStats = {
        totalSimulated: this.history.length,
        totalPassed: this.history.filter(a => a.passed).length,
        totalPromising: this.history.filter(a => a.sharpe != null && a.sharpe > 1.0).length
      };
    }
    if (!loadedDaily) {
      const todayItems = this.history.filter(a => a.operator !== 'synced' && getLocalDateKey(a.dateSimulated) === today);
      this.dailyStats = {
        date: today,
        simulated: todayItems.length,
        passed: todayItems.filter(a => a.passed).length,
        promising: todayItems.filter(a => a.sharpe != null && a.sharpe > 1.0).length
      };
    }
  }

  saveData() {
    this.ensureTodayStats();
    this.storage.set(this.historyKey, this.history.slice(0, 1500));
    this.storage.set(this.promisingKey, this.promisingAlphas);
    this.storage.set(this.statsKey, { ...this.lifetimeStats, dailyStats: this.dailyStats });
  }

  updateConfig(cfg) {
    if (cfg.label !== undefined) this.label = cfg.label || cfg.email || this.id;
    if (cfg.email !== undefined) this.email = cfg.email;
    if (cfg.password !== undefined && cfg.password !== '') this.password = cfg.password;
    if (cfg.enabled !== undefined) this.enabled = Boolean(cfg.enabled);
    if (cfg.index !== undefined) this.accountIndex = Number(cfg.index);
    if (cfg.useCustomSettings !== undefined) this.useCustomSettings = Boolean(cfg.useCustomSettings);
    if (cfg.customSettings !== undefined) {
      this.customSettings = cfg.customSettings && typeof cfg.customSettings === 'object' ? { ...cfg.customSettings } : null;
    }

    const newMax = Math.min(Math.max(Number(cfg.maxConcurrent || this.maxConcurrent), 1), 3);
    if (newMax !== this.maxConcurrent) {
      this.maxConcurrent = newMax;
      if (this.status === 'STOPPED') this.slots = Array(this.maxConcurrent).fill(null);
      else while (this.slots.length < this.maxConcurrent) this.slots.push(null);
    }

    this.client.updateCredentials({ email: this.email, password: this.password, label: this.label });
  }

  emitLog(level, message) {
    this.emit('log', {
      level,
      message,
      accountId: this.id,
      accountLabel: this.label,
      timestamp: new Date().toISOString()
    });
  }

  emitStatus() {
    this.emit('status-update', this.getSnapshot());
  }

  getEffectiveSettings() {
    const base = this.getSettings();
    if (!this.useCustomSettings || !this.customSettings) return base;
    return {
      ...base,
      ...this.customSettings,
      days: Array.isArray(this.customSettings.days) ? [...this.customSettings.days] : [...(base.days || [])],
      operators: Array.isArray(this.customSettings.operators) ? [...this.customSettings.operators] : [...(base.operators || [])],
      categories: Array.isArray(this.customSettings.categories) ? [...this.customSettings.categories] : [...(base.categories || [])],
      datasets: Array.isArray(this.customSettings.datasets) ? [...this.customSettings.datasets] : [...(base.datasets || [])],
      selectedFieldsByDataset: this.customSettings.selectedFieldsByDataset && typeof this.customSettings.selectedFieldsByDataset === 'object'
        ? { ...this.customSettings.selectedFieldsByDataset }
        : { ...(base.selectedFieldsByDataset || {}) },
      selectedFieldTypes: this.customSettings.selectedFieldTypes && typeof this.customSettings.selectedFieldTypes === 'object'
        ? { ...this.customSettings.selectedFieldTypes }
        : { ...(base.selectedFieldTypes || {}) },
      fieldOrder: this.customSettings.fieldOrder || base.fieldOrder || '-alphaCount',
      maxFieldsPerDataset: Math.max(Number(this.customSettings.maxFieldsPerDataset ?? base.maxFieldsPerDataset ?? 0) || 0, 0)
    };
  }

  getSimulatedFieldSummary() {
    const byField = {};
    for (const item of this.history) {
      const fid = item?.fieldId;
      if (!fid || fid === 'synced' || fid === 'custom_expr') continue;
      if (!byField[fid]) {
        byField[fid] = { count: 0, passed: 0, promising: 0, bestSharpe: null };
      }
      const stat = byField[fid];
      stat.count++;
      if (item.passed) stat.passed++;
      if (item.sharpe != null) {
        if (item.sharpe > 1.0) stat.promising++;
        if (stat.bestSharpe === null || Number(item.sharpe) > stat.bestSharpe) {
          stat.bestSharpe = Number(item.sharpe);
        }
      }
    }
    return byField;
  }

  getEffectiveAutoPilot() {
    if (this.useCustomSettings && this.customSettings && typeof this.customSettings.autoPilot === 'boolean') {
      return this.customSettings.autoPilot;
    }
    return this.getAutoPilot();
  }

  getSnapshot() {
    this.ensureTodayStats();
    const activeSlots = this.slots.filter(s => s !== null);
    return {
      id: this.id,
      label: this.label,
      email: this.email,
      hasPassword: Boolean(this.password),
      enabled: this.enabled,
      maxConcurrent: this.maxConcurrent,
      useCustomSettings: this.useCustomSettings,
      customSettings: this.customSettings,
      effectiveSettings: this.getEffectiveSettings(),
      effectiveAutoPilot: this.getEffectiveAutoPilot(),
      status: this.status,
      lastError: this.lastError,
      authenticated: Boolean(this.client.cookie),
      userId: this.client.user?.id || null,
      activeSlotsCount: activeSlots.length,
      slots: this.slots.map((s, idx) => s ? {
        slotIndex: idx,
        accountId: this.id,
        accountLabel: this.label,
        code: s.code,
        fieldId: s.fieldId,
        datasetId: s.datasetId,
        simId: s.simId,
        progress: s.progress || 0,
        startedAt: s.startedAt
      } : null),
      queueLength: this.queue.length,
      queuePreview: this.queue.slice(0, 25).map(q => ({
        code: q.code, fieldId: q.fieldId, datasetId: q.datasetId, operator: q.operator
      })),
      totalSimulated: this.lifetimeStats.totalSimulated,
      totalPassed: this.lifetimeStats.totalPassed,
      totalPromising: this.lifetimeStats.totalPromising,
      todaySimulated: this.dailyStats.simulated,
      todayPassed: this.dailyStats.passed,
      todayPromising: this.dailyStats.promising,
      dedupCount: this.dedupRegistry.registeredCodes.size,
      cursor: this.dedupRegistry.cursor
    };
  }

  async testAuth() {
    this.lastError = null;
    try {
      await this.client.authenticate();
      if (this.status === 'AUTH_ERROR') this.status = 'STOPPED';
      this.emitStatus();
      return { success: true, user: this.client.user };
    } catch (e) {
      this.lastError = e.message;
      this.status = 'AUTH_ERROR';
      this.emitStatus();
      return { success: false, error: e.message };
    }
  }

  async start() {
    if (!this.enabled) return;
    if (this.status === 'RUNNING') return;
    if (this.status === 'STOPPING') {
      this.emitLog('warning', 'Draining active simulations before restart.');
      return;
    }

    this.lastError = null;
    this._consecutiveSimErrors = 0;
    try {
      if (!this.client.cookie) await this.client.authenticate();
    } catch (e) {
      this.lastError = e.message;
      this.status = 'AUTH_ERROR';
      this.emitStatus();
      throw e;
    }

    this.status = 'RUNNING';
    this.emitLog('info', `Started Classic simulation pool (${this.maxConcurrent} slots).`);
    this.emitStatus();

    const needsSync = !this._syncedThisSession || !this._lastSyncedAt || (Date.now() - this._lastSyncedAt > 2 * 60 * 1000);
    if (needsSync) {
      try {
        await this.syncAlphasFromBrain();
      } catch (e) {
        this.emitLog('warning', `Auto-sync before start failed: ${e.message}`);
      }
    } else {
      this.pruneMemorizedFromQueue();
    }

    if (this.queue.length === 0 && this.getEffectiveAutoPilot()) {
      await this.replenishQueue();
    }
    this.checkAndFillSlots();
  }

  pruneMemorizedFromQueue() {
    if (!this.queue || this.queue.length === 0) return 0;
    const before = this.queue.length;
    const kept = [];
    for (const item of this.queue) {
      const s = item?.settings || this.getEffectiveSettings();
      const isSim = item?.code && (
        this.dedupRegistry.hasSimulated(item.code, s) ||
        (this.isSharedMemory() && this.globalMemory.hasSimulated(item.code, s))
      );
      if (isSim) {
        this.releasePendingClaim(item.code, s);
      } else if (item?.code) {
        kept.push(item);
      }
    }
    this.queue = kept;
    const removed = before - kept.length;
    if (removed > 0) {
      this.emitLog('info', `Skipped ${removed} already-simulated item(s) from queue.`);
      this.emitStatus();
    }
    return removed;
  }

  pause() {
    if (this.status !== 'RUNNING') return;
    this.status = 'PAUSED';
    const active = this.slots.filter(s => s !== null).length;
    this.emitLog('warning', `Paused (${active} active simulation(s) will finish).`);
    this.emitStatus();
  }

  resume() {
    if (this.status !== 'PAUSED') return;
    this.status = 'RUNNING';
    this.emitLog('info', 'Resumed.');
    this.emitStatus();
    this.checkAndFillSlots();
  }

  isSharedMemory() {
    return Boolean(this.globalMemory && this.isSharedMemoryEnabled());
  }

  isAlreadyMemorized(code, settings = null) {
    if (this.dedupRegistry.has(code, settings)) return true;
    if (this.isSharedMemory() && this.globalMemory.has(code, settings)) return true;
    return false;
  }

  claimForQueue(code, settings = null) {
    if (this.isAlreadyMemorized(code, settings)) return false;
    if (!this.dedupRegistry.claimPending(code, settings)) return false;
    if (this.isSharedMemory() && !this.globalMemory.claimPending(code, settings)) {
      this.dedupRegistry.release(code, settings);
      return false;
    }
    return true;
  }

  releasePendingClaim(code, settings = null) {
    this.dedupRegistry.release(code, settings);
    if (this.globalMemory) this.globalMemory.releasePending(code, settings);
  }

  recordSimulated(code, settings = null, deferSave = false) {
    this.dedupRegistry.markSimulated(code, settings, deferSave);
    if (this.isSharedMemory()) this.globalMemory.markSimulated(code, settings, deferSave);
  }

  clearQueue(unclaim = true) {
    const unsimulated = [...this.queue];
    if (unsimulated.length === 0) return 0;
    if (unclaim) {
      for (const exp of unsimulated) {
        if (exp?.code) this.releasePendingClaim(exp.code, exp.settings);
      }
    }
    this.queue = [];
    this.emitLog('info', `Cleared ${unsimulated.length} queued item(s).`);
    this.emitStatus();
    return unsimulated.length;
  }

  forceStopOffline(reason = 'Internet disconnected — simulations stopped.') {
    if (this.status === 'STOPPED') return;
    this.status = 'STOPPED';
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot && !slot.simId && slot.code) {
        const itemSettings = slot.settings || this.getEffectiveSettings();
        this.releasePendingClaim(slot.code, itemSettings);
      }
      this.slots[i] = null;
    }
    this.emitLog('warning', reason);
    this.emitStatus();
  }

  stop(options = {}) {
    if (options.clearQueue) this.clearQueue(options.unclaim !== false);
    if (this.status === 'STOPPED') return;
    const active = this.slots.filter(s => s !== null).length;
    if (active > 0) {
      this.status = 'STOPPING';
      this.emitLog('warning', `Stopping: waiting for ${active} active simulation(s) to finish...`);
    } else {
      this.status = 'STOPPED';
      this.emitLog('info', 'Stopped.');
    }
    this.emitStatus();
  }

  addExpressionsToQueue(expressions) {
    let added = 0;
    const maxQueue = 200;
    for (const exp of expressions) {
      if (!exp?.code) continue;
      if (this.queue.length >= maxQueue) break;
      if (this.claimForQueue(exp.code, exp.settings)) {
        this.queue.push(exp);
        added++;
      }
    }
    if (added > 0) {
      this.emitLog('info', `Queued ${added} unique Classic formula(s). (Queue: ${this.queue.length})`);
      this.emitStatus();
      if (this.status === 'RUNNING') this.checkAndFillSlots();
    }
    return added;
  }

  addFieldToQueue(field) {
    const settings = this.getEffectiveSettings();
    const exprs = this.generator.generateForField(field, settings);
    return this.addExpressionsToQueue(exprs);
  }

  addRawExpressionsToQueue(rawCodes = []) {
    const settings = this.getEffectiveSettings();
    const items = [];
    let skipped = 0;
    for (const raw of rawCodes) {
      const code = String(raw || '').trim();
      if (!code || code.startsWith('#') || code.startsWith('//')) continue;
      if (this.isAlreadyMemorized(code, settings)) {
        skipped++;
        continue;
      }
      items.push({
        code,
        fieldId: 'custom_expr',
        datasetId: 'manual',
        fieldType: 'MATRIX',
        operator: 'custom',
        days: null,
        inverted: false,
        description: 'Custom account expression',
        settings: { ...settings }
      });
    }
    const added = this.addExpressionsToQueue(items);
    return { added, skipped: skipped + (items.length - added), queueLength: this.queue.length };
  }

  resetExploration(clearPendingQueue = true) {
    this._explorationVersion++;
    this.categories = [];
    this.datasets = [];
    this.currentCategoryIdx = 0;
    this.currentDatasetIdx = 0;
    this.currentFieldOffset = 0;
    this._needsStaggerInit = true;
    this.dedupRegistry.setCursor(0, 0);
    this.dedupRegistry.flushCursor();

    if (clearPendingQueue && this.queue.length > 0) {
      const manualItems = this.queue.filter(q => q.datasetId === 'manual');
      this.clearQueue(true);
      if (manualItems.length > 0) this.addRawExpressionsToQueue(manualItems.map(m => m.code));
    }

    const eff = this.getEffectiveSettings();
    const catsLabel = Array.isArray(eff.categories) && eff.categories.length > 0 ? eff.categories.join(', ') : 'All';
    this.emitLog('info', `Settings applied (${eff.region}/${eff.universe}, delay=${eff.delay}, decay=${eff.decay}, neut=${eff.neutralization}, categories=${catsLabel}).`);
    this.emitStatus();

    if (this.status === 'RUNNING' && !this.isFetchingData) this.checkAndFillSlots();
  }

  resolveCategories(rawCategories, selectedCategories) {
    if (!Array.isArray(selectedCategories) || selectedCategories.length === 0) return rawCategories;
    const selectedSet = new Set(selectedCategories.map(c => String(c).trim().toLowerCase()).filter(Boolean));
    const matched = rawCategories.filter(cat =>
      (cat?.id && selectedSet.has(String(cat.id).toLowerCase())) ||
      (cat?.name && selectedSet.has(String(cat.name).toLowerCase()))
    );
    if (matched.length > 0) return matched;
    this.emitLog('warning', `Selected categories (${selectedCategories.join(', ')}) not matched in /data-categories; trying IDs directly.`);
    return selectedCategories.map(id => ({ id, name: id }));
  }

  resolveDatasets(fetchedDatasets, selectedDatasets = []) {
    if (!Array.isArray(selectedDatasets) || selectedDatasets.length === 0) return fetchedDatasets;
    const byId = new Map(fetchedDatasets.map(d => [String(d?.id || '').toLowerCase(), d]));
    const ordered = [];
    for (const rawId of selectedDatasets) {
      const id = String(rawId || '').trim();
      if (!id) continue;
      const found = byId.get(id.toLowerCase());
      if (found) ordered.push(found);
      else if (this.categories.length <= 1) ordered.push({ id, name: id });
    }
    return ordered;
  }

  async replenishQueue() {
    if (this.isFetchingData) return;
    this.isFetchingData = true;
    const version = this._explorationVersion;
    const settings = this.getEffectiveSettings();
    const fieldOrder = settings.fieldOrder || '-alphaCount';
    const maxFields = Math.max(Number(settings.maxFieldsPerDataset || 0) || 0, 0);

    try {
      if (this.categories.length === 0) {
        const cats = await this.client.getCategories();
        if (version !== this._explorationVersion) return;
        const rawCategories = Array.isArray(cats) ? cats : (cats.results || []);
        this.categories = this.resolveCategories(rawCategories, settings.categories);
        if (this.categories.length > 0) {
          if (this._needsStaggerInit || this.currentCategoryIdx >= this.categories.length) {
            this.currentCategoryIdx = this.accountIndex % this.categories.length;
            this.currentDatasetIdx = 0;
            this._needsStaggerInit = false;
            this.dedupRegistry.setCursor(this.currentCategoryIdx, 0);
          }
          this.emitLog('info', `Scanning ${this.categories.length} data category(ies): ${this.categories.map(c => c.id || c.name).join(', ')}`);
        }
      }

      if (this.categories.length === 0) {
        this.emitLog('warning', 'No data categories available to scan.');
        return;
      }

      let attempts = 0;
      let found = 0;
      const maxAttempts = Math.max(25, this.categories.length + 5);
      while (found === 0 && attempts < maxAttempts && this.status === 'RUNNING' && version === this._explorationVersion) {
        attempts++;
        if (this.currentCategoryIdx >= this.categories.length) {
          this.currentCategoryIdx = 0;
          this.currentDatasetIdx = 0;
        }
        const cat = this.categories[this.currentCategoryIdx];
        if (this.datasets.length === 0) {
          const fetchedDatasets = await this.client.getDatasets(cat.id, settings);
          if (version !== this._explorationVersion) return;
          this.datasets = this.resolveDatasets(fetchedDatasets, settings.datasets);
        }

        if (this.currentDatasetIdx < this.datasets.length) {
          const ds = this.datasets[this.currentDatasetIdx];
          let dsDone = false;
          const pinnedFieldIds = Array.isArray(settings.selectedFieldsByDataset?.[ds.id]) && settings.selectedFieldsByDataset[ds.id].length > 0
            ? settings.selectedFieldsByDataset[ds.id]
            : null;
          const fieldTypesMap = settings.selectedFieldTypes || {};

          try {
            while (found < 30 && this.status === 'RUNNING' && version === this._explorationVersion) {
              if (pinnedFieldIds) {
                const slice = pinnedFieldIds.slice(this.currentFieldOffset, this.currentFieldOffset + 50);
                if (slice.length === 0) {
                  dsDone = true;
                  break;
                }
                let consumed = 0;
                for (const rawFid of slice) {
                  const fid = typeof rawFid === 'object' ? rawFid.id : rawFid;
                  const ftype = (typeof rawFid === 'object' ? rawFid.type : null) || fieldTypesMap[fid] || 'MATRIX';
                  consumed++;
                  if (!fid) continue;
                  const fullField = { id: fid, type: ftype, dataset: ds, category: cat };
                  const exprs = this.generator.generateForField(fullField, settings);
                  const unsimulated = exprs.filter(e => !this.isAlreadyMemorized(e.code, e.settings));
                  this.dedupRegistry.markFieldExplored(fullField.id);
                  if (unsimulated.length > 0) {
                    const added = this.addExpressionsToQueue(unsimulated);
                    found += added;
                    if (found >= 30) break;
                  }
                }
                this.currentFieldOffset += consumed;
                if (this.currentFieldOffset >= pinnedFieldIds.length) {
                  dsDone = true;
                  break;
                }
                if (found >= 30) break;
                continue;
              }

              if (maxFields > 0 && this.currentFieldOffset >= maxFields) {
                dsDone = true;
                break;
              }
              const pageLimit = maxFields > 0 ? Math.min(50, maxFields - this.currentFieldOffset) : 50;
              const fields = await this.client.getDataFields(ds.id, {
                region: settings.region,
                universe: settings.universe,
                delay: settings.delay,
                order: fieldOrder,
                limit: pageLimit,
                offset: this.currentFieldOffset
              });
              if (version !== this._explorationVersion) return;
              if (!Array.isArray(fields) || fields.length === 0) {
                dsDone = true;
                break;
              }

              let consumed = 0;
              for (const f of fields) {
                consumed++;
                const fullField = { ...f, dataset: ds, category: cat };
                const exprs = this.generator.generateForField(fullField, settings);
                const unsimulated = exprs.filter(e => !this.isAlreadyMemorized(e.code, e.settings));
                this.dedupRegistry.markFieldExplored(fullField.id);
                if (unsimulated.length > 0) {
                  const added = this.addExpressionsToQueue(unsimulated);
                  found += added;
                  if (found >= 30) break;
                }
                if (maxFields > 0 && (this.currentFieldOffset + consumed) >= maxFields) {
                  dsDone = true;
                  break;
                }
              }

              if (dsDone || (consumed >= fields.length && fields.length < pageLimit)) {
                dsDone = true;
                break;
              }
              this.currentFieldOffset += consumed;
              if (found >= 30) break;
            }
          } catch (err) {
            this.emitLog('warning', `Skipping dataset ${ds.id}: ${err.message}`);
            dsDone = true;
          }

          if (dsDone) {
            this.currentDatasetIdx++;
            this.currentFieldOffset = 0;
            this.dedupRegistry.setCursor(this.currentCategoryIdx, this.currentDatasetIdx);
          }
        }

        if (this.currentDatasetIdx >= this.datasets.length) {
          this.datasets = [];
          this.currentCategoryIdx++;
          this.currentDatasetIdx = 0;
          this.currentFieldOffset = 0;
          this.dedupRegistry.setCursor(this.currentCategoryIdx, this.currentDatasetIdx);
        }
      }
      this.dedupRegistry.flushCursor();
    } catch (e) {
      this.emitLog('error', `Queue replenish error: ${e.message}`);
    } finally {
      this.isFetchingData = false;
      if (version !== this._explorationVersion && this.status === 'RUNNING') {
        setTimeout(() => this.checkAndFillSlots(), 0);
      }
    }
  }

  async checkAndFillSlots() {
    if (this.status !== 'RUNNING') return;
    if (this.queue.length === 0 && this.getEffectiveAutoPilot() && !this.isFetchingData) {
      await this.replenishQueue();
    }
    for (let i = 0; i < this.maxConcurrent; i++) {
      if (this.slots[i] === null && this.queue.length > 0 && this.status === 'RUNNING') {
        const item = this.queue.shift();
        this.launchSlotSimulation(i, item);
      }
    }
    const hasEmpty = this.slots.some(s => s === null);
    if (hasEmpty && this.queue.length === 0 && this.status === 'RUNNING') {
      setTimeout(() => {
        if (this.status === 'RUNNING') this.checkAndFillSlots();
      }, 5000);
    }
  }

  async launchSlotSimulation(slotIndex, item) {
    if (!item || !item.code) return;
    const settings = item.settings || this.getEffectiveSettings();
    const alreadySimulated =
      this.dedupRegistry.hasSimulated(item.code, settings) ||
      (this.isSharedMemory() && this.globalMemory.hasSimulated(item.code, settings));

    if (alreadySimulated) {
      this.releasePendingClaim(item.code, settings);
      this.emitLog('info', `[Slot ${slotIndex + 1}] Skipped (already in memory): ${item.code}`);
      if (this.status === 'RUNNING') this.checkAndFillSlots();
      return;
    }

    this.slots[slotIndex] = {
      code: item.code,
      fieldId: item.fieldId,
      datasetId: item.datasetId,
      simId: null,
      progress: 0,
      startedAt: new Date().toISOString()
    };
    this.emitStatus();

    let submittedToBrain = false;
    let hadError = false;
    try {
      this.emitLog('info', `[Slot ${slotIndex + 1}] Submitting: ${item.code}`);
      const { simId } = await this.client.postSimulation(item.code, settings);
      if (!simId) throw new Error('No simulation ID returned by Brain API.');
      submittedToBrain = true;
      this._consecutiveSimErrors = 0;
      this.lastError = null;
      this.recordSimulated(item.code, settings);

      if (this.slots[slotIndex]) {
        this.slots[slotIndex].simId = simId;
        this.emitStatus();
      }

      let simResult = null;
      const startTime = Date.now();
      const timeoutMs = 10 * 60 * 1000;
      while (Date.now() - startTime < timeoutMs) {
        await nativeSleep(3000);
        if (this.status === 'STOPPED') return;
        const poll = await this.client.pollSimulation(simId);
        if (this.status === 'STOPPED') return;
        if (poll.status === 'COMPLETE') {
          simResult = poll;
          break;
        }
        if (poll.status === 'ERROR' || poll.status === 'FAILED') {
          throw new Error(poll.message || `Simulation status: ${poll.status}`);
        }
        if (this.slots[slotIndex]) {
          this.slots[slotIndex].progress = Math.round((poll.progress || 0) * 100);
          this.emitStatus();
        }
      }

      if (!simResult || !simResult.alpha) {
        throw new Error('Simulation timed out or did not return an alpha ID.');
      }

      let alpha = await this.client.getAlpha(simResult.alpha);
      let is = alpha.is || {};
      let checks = Array.isArray(is.checks) ? is.checks : [];
      let checkRes = null;
      const basicPassed = checks.length > 0 && checks.every(c => c.result === 'PASS' || c.result === 'PENDING');
      if (basicPassed) {
        try {
          checkRes = await this.client.checkAlphaSubmission(alpha.id || simResult.alpha);
          const fullChecks = checkRes?.is?.checks || checkRes?.checks;
          if (Array.isArray(fullChecks) && fullChecks.length > 0) {
            checks = fullChecks;
          }
          if (!checkRes?.grade && !checkRes?.is?.grade && !alpha.grade) {
            try {
              const refreshed = await this.client.getAlpha(alpha.id || simResult.alpha);
              if (refreshed) {
                alpha = refreshed;
                is = alpha.is || is;
              }
            } catch { /* ignore grade re-fetch error */ }
          }
        } catch (chkErr) {
          this.emitLog('warning', `[Slot ${slotIndex + 1}] Check-submission skipped (${chkErr.message}); using IS checks.`);
        }
      }
      const passed = checks.length > 0 && checks.every(c => c.result === 'PASS');
      const rawGrade = checkRes?.grade || checkRes?.is?.grade || alpha.grade || null;
      const grade = rawGrade ? String(rawGrade).trim().toUpperCase() : null;
      const classifications = Array.isArray(alpha.classifications)
        ? alpha.classifications.map(c => (typeof c === 'object' ? (c.name || c.id) : String(c))).filter(Boolean)
        : [];

      const resultEntry = {
        id: alpha.id || simResult.alpha,
        accountId: this.id,
        accountLabel: this.label,
        code: item.code,
        fieldId: item.fieldId,
        datasetId: item.datasetId,
        fieldType: item.fieldType || 'MATRIX',
        operator: item.operator || 'classic',
        days: item.days ?? null,
        settings,
        sharpe: is.sharpe ?? null,
        fitness: is.fitness ?? null,
        turnover: is.turnover ?? null,
        returns: is.returns ?? null,
        drawdown: is.drawdown ?? null,
        margin: is.margin ?? null,
        checks: checks.map(c => ({ name: c.name, result: c.result, value: c.value, limit: c.limit })),
        passed,
        grade,
        classifications,
        dateSimulated: new Date().toISOString()
      };

      this.ensureTodayStats();
      this.lifetimeStats.totalSimulated++;
      this.dailyStats.simulated++;
      if (passed) {
        this.lifetimeStats.totalPassed++;
        this.dailyStats.passed++;
      }
      if (resultEntry.sharpe != null && resultEntry.sharpe > 1.0) {
        this.lifetimeStats.totalPromising++;
        this.dailyStats.promising++;
        this.promisingAlphas.unshift(resultEntry);
        if (this.promisingAlphas.length > 500) this.promisingAlphas.pop();
      }

      this.history.unshift(resultEntry);
      if (this.history.length > 1500) this.history.pop();
      this.saveData();

      const gradeText = grade ? ` Grade: ${grade} |` : '';
      if (passed) {
        this.emitLog('success', `[Slot ${slotIndex + 1}] PASSED ALL CHECKS!${gradeText} Sharpe: ${resultEntry.sharpe}, Fitness: ${resultEntry.fitness} | ${item.code}`);
        this.notifier?.sendPassNotification(resultEntry).catch(() => { });
      } else {
        this.emitLog('info', `[Slot ${slotIndex + 1}] Completed (${grade ? `Grade: ${grade}, ` : ''}Sharpe: ${resultEntry.sharpe ?? 'N/A'}, Fitness: ${resultEntry.fitness ?? 'N/A'}) | ${item.code}`);
        if (resultEntry.sharpe != null && resultEntry.sharpe > 1.0) {
          this.notifier?.sendPromisingNotification(resultEntry).catch(() => { });
        }
      }
      this.emit('alpha-completed', resultEntry);
    } catch (e) {
      hadError = true;
      if (!submittedToBrain) this.releasePendingClaim(item.code, settings);
      if (this.status === 'STOPPED') return;

      if (isNetworkError(e) && !(await checkOnline())) {
        if (this.onNetworkDisconnect) {
          this.onNetworkDisconnect('Internet disconnected — simulations stopped. Turn internet ON and tap Start manually.');
        } else {
          this.forceStopOffline();
        }
        return;
      }

      this._consecutiveSimErrors++;
      this.lastError = e.message;
      this.emitLog('error', `[Slot ${slotIndex + 1}] Simulation error (${item.code}): ${e.message}`);
      if (this._consecutiveSimErrors >= 3 && this.status === 'RUNNING') {
        this.status = 'PAUSED';
        this.emitLog('warning', `Paused automatically after 3 consecutive errors. Check settings/logs: ${e.message}`);
      }
    } finally {
      if (this.status === 'STOPPED') {
        this.slots[slotIndex] = null;
        this.emitStatus();
        return;
      }
      this.slots[slotIndex] = null;
      this.emitStatus();
      if (this.status === 'STOPPING') {
        if (this.slots.every(s => s === null)) {
          this.status = 'STOPPED';
          this.emitLog('info', 'All active simulations completed. Stopped.');
          this.emitStatus();
        }
      } else if (this.status === 'RUNNING') {
        if (hadError) {
          await nativeSleep(3000);
          if (this.status === 'RUNNING') this.checkAndFillSlots();
        } else {
          this.checkAndFillSlots();
        }
      }
    }
  }

  async syncAlphasFromBrain() {
    if (!this.client.cookie) await this.client.authenticate();
    const alphas = await this.client.fetchAllUserAlphas(50000);
    let synced = 0;
    let newlyMemorized = 0;

    for (const alpha of alphas) {
      const code = alpha.regular?.code || alpha.code;
      if (!code) continue;

      const settings = alpha.settings ? {
        region: alpha.settings.region,
        universe: alpha.settings.universe,
        delay: alpha.settings.delay,
        decay: alpha.settings.decay,
        neutralization: alpha.settings.neutralization,
        truncation: alpha.settings.truncation
      } : null;

      if (this.dedupRegistry.markSimulated(code, settings, true)) newlyMemorized++;
      if (this.isSharedMemory()) this.globalMemory.markSimulated(code, settings, true);

      const existing = this.history.find(h => h.id === alpha.id);
      const rawGrade = alpha.grade ? String(alpha.grade).trim().toUpperCase() : null;
      const classifications = Array.isArray(alpha.classifications)
        ? alpha.classifications.map(c => (typeof c === 'object' ? (c.name || c.id) : String(c))).filter(Boolean)
        : [];
      if (existing) {
        if (rawGrade && !existing.grade) existing.grade = rawGrade;
        if (classifications.length > 0) existing.classifications = classifications;
      } else {
        const is = alpha.is || {};
        const checks = Array.isArray(is.checks) ? is.checks : [];
        const passed = checks.length > 0 && checks.every(c => c.result === 'PASS' || c.result === 'PENDING');
        const entry = {
          id: alpha.id,
          accountId: this.id,
          accountLabel: this.label,
          code,
          fieldId: 'synced',
          datasetId: 'brain_sync',
          fieldType: 'MATRIX',
          operator: 'synced',
          days: null,
          settings,
          sharpe: is.sharpe ?? null,
          fitness: is.fitness ?? null,
          turnover: is.turnover ?? null,
          returns: is.returns ?? null,
          drawdown: is.drawdown ?? null,
          margin: is.margin ?? null,
          checks: checks.map(c => ({ name: c.name, result: c.result, value: c.value, limit: c.limit })),
          passed,
          grade: rawGrade,
          classifications,
          dateSimulated: alpha.dateCreated || new Date().toISOString()
        };
        this.history.push(entry);
        if (entry.sharpe != null && entry.sharpe > 1.0) this.promisingAlphas.push(entry);
        synced++;
      }
    }

    this._syncedThisSession = true;
    this._lastSyncedAt = Date.now();
    this.pruneMemorizedFromQueue();
    this.history.sort((a, b) => new Date(b.dateSimulated || 0) - new Date(a.dateSimulated || 0));
    this.promisingAlphas.sort((a, b) => (b.sharpe || 0) - (a.sharpe || 0));
    this.dedupRegistry.save();
    if (this.isSharedMemory()) this.globalMemory.save();
    this.saveData();
    this.emitLog('success', `Synced ${alphas.length} Brain alphas (${synced} new to history, ${newlyMemorized} new memorized).`);
    this.emitStatus();
    return { totalFetched: alphas.length, newAdded: synced, newlyMemorized };
  }

  async checkAlphaById(alphaId) {
    if (!alphaId) throw new Error('Alpha ID is required.');
    if (!this.client.cookie) await this.client.authenticate();

    let checkRes = null;
    try {
      checkRes = await this.client.checkAlphaSubmission(alphaId);
    } catch (err) {
      // Even if check endpoint errors/times out, still fetch /alphas/{id}
      this.emitLog('warning', `Check submission warning for ${alphaId}: ${err.message}`);
    }
    const alpha = await this.client.getAlpha(alphaId);
    const is = alpha.is || {};
    const checks = Array.isArray(checkRes?.is?.checks) && checkRes.is.checks.length > 0
      ? checkRes.is.checks
      : (Array.isArray(checkRes?.checks) && checkRes.checks.length > 0
        ? checkRes.checks
        : (Array.isArray(is.checks) ? is.checks : []));

    const passed = checks.length > 0 && checks.every(c => c.result === 'PASS');
    const rawGrade = checkRes?.grade || checkRes?.is?.grade || alpha.grade || null;
    const grade = rawGrade ? String(rawGrade).trim().toUpperCase() : null;
    const classifications = Array.isArray(alpha.classifications)
      ? alpha.classifications.map(c => (typeof c === 'object' ? (c.name || c.id) : String(c))).filter(Boolean)
      : [];

    const mappedChecks = checks.map(c => ({ name: c.name, result: c.result, value: c.value, limit: c.limit }));
    const existing = this.history.find(h => h.id === alphaId);
    if (existing) {
      const wasPassed = Boolean(existing.passed);
      existing.passed = passed;
      existing.grade = grade || existing.grade || null;
      if (classifications.length > 0) existing.classifications = classifications;
      if (mappedChecks.length > 0) existing.checks = mappedChecks;
      if (is.sharpe != null) existing.sharpe = is.sharpe;
      if (is.fitness != null) existing.fitness = is.fitness;
      if (is.turnover != null) existing.turnover = is.turnover;
      if (is.returns != null) existing.returns = is.returns;
      if (!wasPassed && passed) {
        this.ensureTodayStats();
        this.lifetimeStats.totalPassed++;
        this.dailyStats.passed++;
      }
      const prom = this.promisingAlphas.find(p => p.id === alphaId);
      if (prom) {
        prom.passed = existing.passed;
        prom.grade = existing.grade;
        prom.checks = existing.checks;
      }
      this.saveData();
      this.emitStatus();
    }

    this.emitLog(passed ? 'success' : 'info', `[Check Submission] ${alphaId}: ${passed ? 'PASSED' : 'CHECK DONE'} • Grade: ${grade || 'Unrated'} (Sharpe: ${is.sharpe ?? 'N/A'})`);
    return {
      alphaId,
      passed,
      grade,
      classifications,
      sharpe: is.sharpe ?? null,
      fitness: is.fitness ?? null,
      turnover: is.turnover ?? null,
      returns: is.returns ?? null,
      checks: mappedChecks,
      entry: existing || null
    };
  }
}

export class TabletMultiAccountManager extends TinyEventEmitter {
  constructor(storage) {
    super();
    this.storage = storage;
    this.autoPilot = true;
    this.settings = {
      region: 'USA',
      universe: 'TOP3000',
      delay: 1,
      decay: 0,
      neutralization: 'SUBINDUSTRY',
      truncation: 0.08,
      pasteurization: 'ON',
      unitHandling: 'VERIFY',
      nanHandling: 'ON',
      days: [...DEFAULT_DAYS],
      operators: MATRIX_OPERATORS.map(o => o.id),
      categories: [],
      datasets: [],
      selectedFieldsByDataset: {},
      selectedFieldTypes: {},
      fieldOrder: '-alphaCount',
      maxFieldsPerDataset: 0,
      sharedMemory: false,
      includeInverted: false
    };

    this.generator = new ClassicExpressionGenerator({
      days: this.settings.days,
      operators: this.settings.operators,
      includeInverted: this.settings.includeInverted
    });
    this.notifier = new TabletNotifier();
    this.globalMemory = new TabletGlobalAlphaMemory(this.storage);
    this.dashboardPinHash = null;

    this.accountsConfig = [];
    this.runners = new Map();
    this.logs = [];
    this.schedule = {
      active: false, startAt: null, stopAt: null,
      targetSimulations: 0, targetPassed: 0, sessionSimulated: 0, sessionPassed: 0, triggeredBy: null
    };
    this._scheduleTimers = [];

    this.loadConfig();
    this.loadAccounts();
    if (this.settings.sharedMemory === true) {
      this.globalMemory.ingestFromRunners(this.runners.values());
    }
  }

  loadConfig() {
    const data = this.storage.get('config');
    if (!data) return;
    if (typeof data.autoPilot === 'boolean') this.autoPilot = data.autoPilot;
    if (data.settings && typeof data.settings === 'object') {
      this.settings = { ...this.settings, ...data.settings };
      this.generator.updateConfig({
        days: this.settings.days,
        operators: this.settings.operators,
        includeInverted: this.settings.includeInverted
      });
    }
    if (data.notifications && typeof data.notifications === 'object') {
      this.notifier.reloadConfig(data.notifications);
    }
    if (typeof data.dashboardPinHash === 'string' && data.dashboardPinHash) {
      this.dashboardPinHash = data.dashboardPinHash;
    }
  }

  saveConfig() {
    this.storage.set('config', {
      autoPilot: this.autoPilot,
      settings: this.settings,
      notifications: this.notifier.exportConfig(),
      dashboardPinHash: this.dashboardPinHash || null
    });
  }

  hasDashboardPin() {
    return Boolean(this.dashboardPinHash);
  }

  verifyDashboardPin(pin) {
    if (!this.dashboardPinHash) return true;
    const candidate = String(pin || '');
    if (!candidate) return false;
    const [salt, expected] = this.dashboardPinHash.split(':');
    if (!salt || !expected) return false;
    return sha256Hex(`${salt}:${candidate}`) === expected;
  }

  setDashboardPin(pin) {
    const clean = String(pin || '').trim();
    if (!clean) {
      this.dashboardPinHash = null;
    } else {
      const salt = randomHex(8);
      this.dashboardPinHash = `${salt}:${sha256Hex(`${salt}:${clean}`)}`;
    }
    this.saveConfig();
    this.emit('status-update', this.getGlobalSnapshot());
    return this.hasDashboardPin();
  }

  loadAccounts() {
    const list = this.storage.get('accounts');
    if (!Array.isArray(list)) return;
    this.accountsConfig = list.slice(0, MAX_ACCOUNTS);
    this.accountsConfig.forEach((acc, idx) => this._createRunner({ ...acc, index: idx }));
  }

  saveAccounts() {
    this.storage.set('accounts', this.accountsConfig);
  }

  _createRunner(accConfig) {
    const runner = new TabletAccountRunner(accConfig, {
      storage: this.storage,
      generator: this.generator,
      getSettings: () => ({ ...this.settings }),
      getAutoPilot: () => this.autoPilot,
      notifier: this.notifier,
      globalMemory: this.globalMemory,
      isSharedMemoryEnabled: () => this.settings.sharedMemory === true,
      onNetworkDisconnect: (reason) => this.stopOfflineNow(reason)
    });

    runner.on('log', (entry) => {
      this.logs.unshift(entry);
      if (this.logs.length > 400) this.logs.pop();
      this.emit('log', entry);
    });
    runner.on('status-update', () => this.emit('status-update', this.getGlobalSnapshot()));
    runner.on('alpha-completed', (alpha) => {
      this.emit('alpha-completed', alpha);
      this._checkScheduleTargets(alpha);
    });
    this.runners.set(accConfig.id, runner);
    return runner;
  }

  addAccount({ label, email, password, maxConcurrent = 3, enabled = true }) {
    if (this.accountsConfig.length >= MAX_ACCOUNTS) {
      throw new Error(MAX_ACCOUNTS === 1
        ? 'Personal app supports 1 WorldQuant Brain account. Edit or remove your current account first.'
        : `Maximum of ${MAX_ACCOUNTS} accounts reached.`);
    }
    const cleanEmail = (email || '').trim();
    const cleanPassword = (password || '').trim();
    if (!cleanEmail || !cleanPassword) throw new Error('Email and password are required.');
    if (this.accountsConfig.some(a => a.email.toLowerCase() === cleanEmail.toLowerCase())) {
      throw new Error(`Account with email ${cleanEmail} already exists.`);
    }

    const id = `acc_${randomHex(4)}`;
    const newAcc = {
      id,
      label: (label || cleanEmail.split('@')[0]).trim(),
      email: cleanEmail,
      password: cleanPassword,
      maxConcurrent: Math.min(Math.max(Number(maxConcurrent || 3), 1), 3),
      enabled: enabled !== false,
      useCustomSettings: false,
      customSettings: null
    };
    this.accountsConfig.push(newAcc);
    this.saveAccounts();
    const runner = this._createRunner({ ...newAcc, index: this.accountsConfig.length - 1 });
    this.emit('status-update', this.getGlobalSnapshot());
    return runner.getSnapshot();
  }

  updateAccount(id, patch = {}) {
    const idx = this.accountsConfig.findIndex(a => a.id === id);
    if (idx === -1) throw new Error('Account not found.');
    const current = this.accountsConfig[idx];
    const updated = {
      ...current,
      ...(patch.label !== undefined && { label: String(patch.label).trim() || current.email.split('@')[0] }),
      ...(patch.email !== undefined && String(patch.email).trim() && { email: String(patch.email).trim() }),
      ...(patch.password !== undefined && String(patch.password).trim() && { password: String(patch.password).trim() }),
      ...(patch.maxConcurrent !== undefined && { maxConcurrent: Math.min(Math.max(Number(patch.maxConcurrent), 1), 3) }),
      ...(patch.enabled !== undefined && { enabled: Boolean(patch.enabled) })
    };
    this.accountsConfig[idx] = updated;
    this.saveAccounts();
    const runner = this.runners.get(id);
    if (runner) runner.updateConfig({ ...updated, index: idx });
    this.emit('status-update', this.getGlobalSnapshot());
    return runner ? runner.getSnapshot() : null;
  }

  deleteAccount(id) {
    const idx = this.accountsConfig.findIndex(a => a.id === id);
    if (idx === -1) throw new Error('Account not found.');
    const runner = this.runners.get(id);
    if (runner) {
      runner.stop({ clearQueue: true, unclaim: false });
      runner.removeAllListeners();
      this.runners.delete(id);
    }
    this.accountsConfig.splice(idx, 1);
    this.storage.deletePrefix(`acc:${id}:`);
    this.saveAccounts();
    this.emit('status-update', this.getGlobalSnapshot());
    return true;
  }

  getRunner(id) {
    const runner = this.runners.get(id);
    if (!runner) throw new Error('Account not found.');
    return runner;
  }

  async startAll() {
    const enabledRunners = Array.from(this.runners.values()).filter(r => r.enabled);
    if (enabledRunners.length === 0) throw new Error('No enabled accounts configured. Add at least one account first.');
    const results = await Promise.allSettled(enabledRunners.map(r => r.start()));
    this.emit('status-update', this.getGlobalSnapshot());
    return results.map((r, i) => ({
      accountId: enabledRunners[i].id,
      label: enabledRunners[i].label,
      success: r.status === 'fulfilled',
      error: r.status === 'rejected' ? r.reason?.message : null
    }));
  }

  pauseAll() {
    for (const r of this.runners.values()) r.pause();
    this.emit('status-update', this.getGlobalSnapshot());
  }

  resumeAll() {
    for (const r of this.runners.values()) r.resume();
    this.emit('status-update', this.getGlobalSnapshot());
  }

  addSystemLog(level, message) {
    const entry = {
      level,
      message,
      accountId: 'system',
      accountLabel: 'System',
      timestamp: new Date().toISOString()
    };
    this.logs.unshift(entry);
    if (this.logs.length > 400) this.logs.pop();
    this.emit('log', entry);
  }

  stopOfflineNow(reason = 'Internet disconnected — simulations stopped. Turn internet ON and tap Start manually.') {
    let anyActive = false;
    for (const r of this.runners.values()) {
      if (r.status !== 'STOPPED') {
        anyActive = true;
        r.forceStopOffline(reason);
      }
    }
    if (!anyActive) {
      this.addSystemLog('warning', 'Internet disconnected.');
    }
    this.emit('status-update', this.getGlobalSnapshot());
  }

  stopAll(options = {}) {
    for (const r of this.runners.values()) r.stop(options);
    this.emit('status-update', this.getGlobalSnapshot());
  }

  clearAllQueues(unclaim = true) {
    let total = 0;
    for (const r of this.runners.values()) total += r.clearQueue(unclaim);
    this.emit('status-update', this.getGlobalSnapshot());
    return total;
  }

  async syncAllFromBrain() {
    const enabledRunners = Array.from(this.runners.values()).filter(r => r.enabled);
    const results = await Promise.allSettled(enabledRunners.map(r => r.syncAlphasFromBrain()));
    this.emit('status-update', this.getGlobalSnapshot());
    return results.map((r, i) => ({
      accountId: enabledRunners[i].id,
      label: enabledRunners[i].label,
      success: r.status === 'fulfilled',
      ...(r.status === 'fulfilled' ? r.value : { error: r.reason?.message })
    }));
  }

  _sanitizeSettingsPatch(s = {}, target = {}) {
    const out = { ...target };
    const fields = ['region', 'universe', 'delay', 'decay', 'neutralization', 'truncation', 'pasteurization', 'unitHandling', 'nanHandling', 'fieldOrder', 'maxFieldsPerDataset', 'sharedMemory', 'includeInverted', 'autoPilot'];
    for (const key of fields) {
      if (s[key] !== undefined) {
        if (['delay', 'decay', 'truncation'].includes(key)) out[key] = Number(s[key]);
        else if (key === 'maxFieldsPerDataset') out[key] = Math.max(Math.floor(Number(s[key]) || 0), 0);
        else if (key === 'fieldOrder') out[key] = ['-alphaCount', '-userCount', 'alphaCount', '-coverage'].includes(s[key]) ? s[key] : '-alphaCount';
        else if (['includeInverted', 'sharedMemory', 'autoPilot'].includes(key)) out[key] = Boolean(s[key]);
        else out[key] = s[key];
      }
    }
    if (Array.isArray(s.days)) {
      const validDays = s.days.map(Number).filter(d => Number.isFinite(d) && d > 0 && d < 500);
      if (validDays.length > 0) out.days = validDays;
    }
    if (Array.isArray(s.operators)) out.operators = s.operators;
    if (Array.isArray(s.categories)) {
      out.categories = Array.from(new Set(s.categories.map(c => String(c).trim()).filter(Boolean)));
    }
    if (Array.isArray(s.datasets)) {
      out.datasets = Array.from(new Set(s.datasets.map(d => String(d).trim()).filter(Boolean)));
    }
    if (s.selectedFieldsByDataset && typeof s.selectedFieldsByDataset === 'object') {
      const cleanMap = {};
      for (const [dsId, arr] of Object.entries(s.selectedFieldsByDataset)) {
        const cleanDs = String(dsId || '').trim();
        if (!cleanDs || !Array.isArray(arr)) continue;
        const ids = Array.from(new Set(arr.map(x => String(typeof x === 'object' ? x?.id : x || '').trim()).filter(Boolean)));
        if (ids.length > 0) cleanMap[cleanDs] = ids;
      }
      out.selectedFieldsByDataset = cleanMap;
    }
    if (s.selectedFieldTypes && typeof s.selectedFieldTypes === 'object') {
      const cleanTypes = {};
      for (const [fid, t] of Object.entries(s.selectedFieldTypes)) {
        if (fid && (t === 'MATRIX' || t === 'VECTOR')) cleanTypes[String(fid)] = t;
      }
      out.selectedFieldTypes = cleanTypes;
    }
    return out;
  }

  _hasSettingsChanged(prev = {}, next = {}) {
    return (
      prev.region !== next.region ||
      prev.universe !== next.universe ||
      Number(prev.delay ?? 1) !== Number(next.delay ?? 1) ||
      Number(prev.decay ?? 0) !== Number(next.decay ?? 0) ||
      prev.neutralization !== next.neutralization ||
      Number(prev.truncation ?? 0.08) !== Number(next.truncation ?? 0.08) ||
      prev.pasteurization !== next.pasteurization ||
      prev.unitHandling !== next.unitHandling ||
      prev.nanHandling !== next.nanHandling ||
      (prev.fieldOrder || '-alphaCount') !== (next.fieldOrder || '-alphaCount') ||
      Number(prev.maxFieldsPerDataset || 0) !== Number(next.maxFieldsPerDataset || 0) ||
      JSON.stringify(prev.categories || []) !== JSON.stringify(next.categories || []) ||
      JSON.stringify(prev.datasets || []) !== JSON.stringify(next.datasets || []) ||
      JSON.stringify(prev.selectedFieldsByDataset || {}) !== JSON.stringify(next.selectedFieldsByDataset || {}) ||
      JSON.stringify(prev.days || []) !== JSON.stringify(next.days || []) ||
      JSON.stringify(prev.operators || []) !== JSON.stringify(next.operators || []) ||
      Boolean(prev.includeInverted) !== Boolean(next.includeInverted)
    );
  }

  updateSettings(payload = {}) {
    const prevAutoPilot = this.autoPilot;
    if (typeof payload.autoPilot === 'boolean') this.autoPilot = payload.autoPilot;
    const s = payload.settings || payload;
    const prev = { ...this.settings };
    const next = this._sanitizeSettingsPatch(s, this.settings);
    delete next.autoPilot;
    this.settings = next;

    this.generator.updateConfig({
      days: this.settings.days,
      operators: this.settings.operators,
      includeInverted: this.settings.includeInverted
    });

    if (this._hasSettingsChanged(prev, this.settings) || prevAutoPilot !== this.autoPilot) {
      for (const runner of this.runners.values()) {
        if (!runner.useCustomSettings) runner.resetExploration(true);
      }
    }
    if (this.settings.sharedMemory === true) this.globalMemory.ingestFromRunners(this.runners.values());
    if (payload.notifications && typeof payload.notifications === 'object') this.notifier.reloadConfig(payload.notifications);

    this.saveConfig();
    this.emit('status-update', this.getGlobalSnapshot());
  }

  updateAccountSettings(id, payload = {}) {
    const idx = this.accountsConfig.findIndex(a => a.id === id);
    if (idx === -1) throw new Error('Account not found.');
    const runner = this.getRunner(id);
    const prevEffective = runner.getEffectiveSettings();
    const prevAutoPilot = runner.getEffectiveAutoPilot();
    const prevUseCustom = runner.useCustomSettings;

    const useCustom = payload.useCustomSettings !== undefined ? Boolean(payload.useCustomSettings) : true;
    let customSettings = this.accountsConfig[idx].customSettings || null;
    if (useCustom) {
      const base = customSettings ? { ...customSettings } : { ...this.settings, autoPilot: this.autoPilot };
      customSettings = this._sanitizeSettingsPatch(payload.settings || payload, base);
      if (typeof payload.autoPilot === 'boolean') customSettings.autoPilot = payload.autoPilot;
    } else if (payload.resetCustom) {
      customSettings = null;
    }

    this.accountsConfig[idx] = { ...this.accountsConfig[idx], useCustomSettings: useCustom, customSettings };
    this.saveAccounts();

    runner.updateConfig({ useCustomSettings: useCustom, customSettings });
    const nextEffective = runner.getEffectiveSettings();
    const nextAutoPilot = runner.getEffectiveAutoPilot();
    if (prevUseCustom !== useCustom || this._hasSettingsChanged(prevEffective, nextEffective) || prevAutoPilot !== nextAutoPilot) {
      runner.resetExploration(true);
    }
    this.emit('status-update', this.getGlobalSnapshot());
    return runner.getSnapshot();
  }

  getAnyConnectedRunner(preferredAccountId = null) {
    if (preferredAccountId && this.runners.has(preferredAccountId)) return this.runners.get(preferredAccountId);
    for (const r of this.runners.values()) if (r.enabled && r.client.cookie) return r;
    for (const r of this.runners.values()) if (r.enabled && r.email && r.password) return r;
    throw new Error('No configured account available for Brain API lookup.');
  }

  getGlobalSnapshot() {
    const accounts = Array.from(this.runners.values()).map(r => r.getSnapshot());
    const activeSlots = accounts.flatMap(a => a.slots.filter(Boolean));
    const totalSimulated = accounts.reduce((sum, a) => sum + a.totalSimulated, 0);
    const totalPassed = accounts.reduce((sum, a) => sum + a.totalPassed, 0);
    const totalPromising = accounts.reduce((sum, a) => sum + a.totalPromising, 0);
    const todaySimulated = accounts.reduce((sum, a) => sum + (a.todaySimulated || 0), 0);
    const todayPassed = accounts.reduce((sum, a) => sum + (a.todayPassed || 0), 0);
    const todayPromising = accounts.reduce((sum, a) => sum + (a.todayPromising || 0), 0);
    const queueLength = accounts.reduce((sum, a) => sum + a.queueLength, 0);
    const runningAccounts = accounts.filter(a => a.status === 'RUNNING').length;
    const pausedAccounts = accounts.filter(a => a.status === 'PAUSED').length;
    const maxTotalSlots = accounts.filter(a => a.enabled).reduce((sum, a) => sum + a.maxConcurrent, 0);
    const totalAccountMemory = accounts.reduce((sum, a) => sum + (a.dedupCount || 0), 0);

    let globalStatus = 'STOPPED';
    if (runningAccounts > 0) globalStatus = 'RUNNING';
    else if (pausedAccounts > 0) globalStatus = 'PAUSED';

    return {
      globalStatus,
      maxAccounts: MAX_ACCOUNTS,
      totalAccounts: accounts.length,
      enabledAccounts: accounts.filter(a => a.enabled).length,
      runningAccounts,
      activeSlotsCount: activeSlots.length,
      maxTotalSlots,
      queueLength,
      totalSimulated,
      totalPassed,
      totalPromising,
      todaySimulated,
      todayPassed,
      todayPromising,
      totalMemoryCount: this.settings.sharedMemory === true ? this.globalMemory.size : totalAccountMemory,
      globalMemoryCount: this.globalMemory.size,
      pinEnabled: this.hasDashboardPin(),
      autoPilot: this.autoPilot,
      settings: this.settings,
      notifications: this.notifier.getConfigSummary(),
      schedule: this.schedule,
      accounts,
      activeSlots
    };
  }

  getCombinedHistory({ accountId, filter, grade, search, limit = 300 } = {}) {
    let all = [];
    for (const r of this.runners.values()) {
      if (accountId && accountId !== 'ALL' && r.id !== accountId) continue;
      all = all.concat(r.history);
    }
    all.sort((a, b) => new Date(b.dateSimulated || 0) - new Date(a.dateSimulated || 0));
    if (filter === 'PASSED') all = all.filter(a => a.passed);
    else if (filter === 'PROMISING') all = all.filter(a => a.sharpe != null && a.sharpe > 1.0);
    if (grade && grade !== 'ALL') {
      const targetGrade = String(grade).trim().toUpperCase();
      all = all.filter(a => String(a.grade || '').trim().toUpperCase() === targetGrade);
    }
    if (search) {
      const q = search.toLowerCase();
      all = all.filter(a =>
        (a.code || '').toLowerCase().includes(q) ||
        (a.fieldId || '').toLowerCase().includes(q) ||
        (a.datasetId || '').toLowerCase().includes(q) ||
        (a.grade || '').toLowerCase().includes(q) ||
        (a.accountLabel || '').toLowerCase().includes(q)
      );
    }
    return all.slice(0, Number(limit) || 300);
  }

  getCombinedPromising() {
    let all = [];
    for (const r of this.runners.values()) all = all.concat(r.promisingAlphas);
    return all.sort((a, b) => (b.sharpe || 0) - (a.sharpe || 0));
  }

  generatePromisingMarkdown() {
    const promising = this.getCombinedPromising();
    if (promising.length === 0) return '# Promising Alphas (Sharpe > 1.0)\n\nNo promising alphas recorded yet.';
    const lines = [
      `# Promising Alphas Report (${new Date().toISOString()})`,
      `Total Promising: ${promising.length}`,
      '',
      '| Account | Status | Sharpe | Fitness | Turnover | Code | ID |',
      '| --- | --- | --- | --- | --- | --- | --- |'
    ];
    for (const a of promising) {
      const status = a.passed ? 'PASSED' : 'PROMISING';
      const tvr = a.turnover != null ? `${(a.turnover * 100).toFixed(1)}%` : 'N/A';
      lines.push(`| ${a.accountLabel} | ${status} | ${a.sharpe ?? 'N/A'} | ${a.fitness ?? 'N/A'} | ${tvr} | \`${a.code}\` | ${a.id} |`);
    }
    return lines.join('\n');
  }

  setSchedule(params = {}) {
    this.cancelSchedule();
    const now = Date.now();
    const startAt = params.startAt ? new Date(params.startAt).getTime() : null;
    const stopAt = params.stopAt ? new Date(params.stopAt).getTime() : null;
    const targetSim = Number(params.targetSimulations || 0);
    const targetPass = Number(params.targetPassed || 0);
    if (!startAt && !stopAt && targetSim <= 0 && targetPass <= 0) {
      this.emit('status-update', this.getGlobalSnapshot());
      return;
    }
    this.schedule = {
      active: true,
      startAt: startAt ? new Date(startAt).toISOString() : null,
      stopAt: stopAt ? new Date(stopAt).toISOString() : null,
      targetSimulations: targetSim,
      targetPassed: targetPass,
      sessionSimulated: 0,
      sessionPassed: 0,
      triggeredBy: null
    };
    if (startAt) this._scheduleTimers.push(setTimeout(() => this.startAll().catch(() => { }), Math.max(startAt - now, 0)));
    if (stopAt && stopAt > now) {
      this._scheduleTimers.push(setTimeout(() => {
        this.schedule.triggeredBy = 'time';
        this.schedule.active = false;
        this.stopAll({ clearQueue: false });
      }, stopAt - now));
    }
    this.emit('status-update', this.getGlobalSnapshot());
  }

  cancelSchedule() {
    for (const t of this._scheduleTimers) clearTimeout(t);
    this._scheduleTimers = [];
    this.schedule = {
      active: false, startAt: null, stopAt: null,
      targetSimulations: 0, targetPassed: 0, sessionSimulated: 0, sessionPassed: 0, triggeredBy: null
    };
  }

  _checkScheduleTargets(alpha) {
    if (!this.schedule.active) return;
    this.schedule.sessionSimulated++;
    if (alpha.passed) this.schedule.sessionPassed++;
    if (this.schedule.targetSimulations > 0 && this.schedule.sessionSimulated >= this.schedule.targetSimulations) {
      this.schedule.triggeredBy = 'simulations';
      this.schedule.active = false;
      this.stopAll({ clearQueue: false });
    } else if (this.schedule.targetPassed > 0 && this.schedule.sessionPassed >= this.schedule.targetPassed) {
      this.schedule.triggeredBy = 'passed';
      this.schedule.active = false;
      this.stopAll({ clearQueue: false });
    }
  }

  clearAccountMemory(id) {
    const runner = this.getRunner(id);
    runner.dedupRegistry.clearMemory();
    this.emit('status-update', this.getGlobalSnapshot());
    return { cleared: true, accountId: id, dedupCount: runner.dedupRegistry.registeredCodes.size };
  }

  clearAlphaMemory() {
    this.globalMemory.clear();
    for (const runner of this.runners.values()) runner.dedupRegistry.clearMemory();
    this.emit('status-update', this.getGlobalSnapshot());
    return { cleared: true, globalMemoryCount: this.globalMemory.size };
  }

  exportBackup() {
    const accountsData = {};
    for (const r of this.runners.values()) {
      accountsData[r.id] = {
        label: r.label,
        email: r.email,
        useCustomSettings: r.useCustomSettings,
        customSettings: r.customSettings,
        history: r.history,
        promisingAlphas: r.promisingAlphas,
        lifetimeStats: r.lifetimeStats,
        registry: r.dedupRegistry.exportState()
      };
    }
    return {
      version: '2.0.0-tablet',
      exportedAt: new Date().toISOString(),
      settings: this.settings,
      autoPilot: this.autoPilot,
      globalMemory: this.globalMemory.exportState(),
      accountsData
    };
  }

  importBackup(backup) {
    if (!backup || typeof backup.accountsData !== 'object') throw new Error('Invalid backup format.');
    if (backup.settings) this.updateSettings({ settings: backup.settings, autoPilot: backup.autoPilot });
    if (backup.globalMemory) this.globalMemory.importState(backup.globalMemory);
    let restored = 0;
    for (const [accId, data] of Object.entries(backup.accountsData)) {
      const runner = this.runners.get(accId);
      if (!runner) continue;
      if (data.useCustomSettings !== undefined || data.customSettings !== undefined) {
        const idx = this.accountsConfig.findIndex(a => a.id === accId);
        if (idx !== -1) {
          this.accountsConfig[idx].useCustomSettings = Boolean(data.useCustomSettings);
          this.accountsConfig[idx].customSettings = data.customSettings || null;
          this.saveAccounts();
        }
        runner.updateConfig({
          useCustomSettings: Boolean(data.useCustomSettings),
          customSettings: data.customSettings || null
        });
      }
      if (Array.isArray(data.history)) runner.history = data.history;
      if (Array.isArray(data.promisingAlphas)) runner.promisingAlphas = data.promisingAlphas;
      if (data.lifetimeStats) runner.lifetimeStats = data.lifetimeStats;
      if (data.registry) runner.dedupRegistry.importState(data.registry);
      runner.saveData();
      restored++;
    }
    if (this.settings.sharedMemory === true) this.globalMemory.ingestFromRunners(this.runners.values());
    this.emit('status-update', this.getGlobalSnapshot());
    return restored;
  }
}
