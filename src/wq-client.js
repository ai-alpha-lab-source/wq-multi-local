// WorldQuant Brain API Client (Per-Account Instance, Zero Hardcoded Credentials)
import EventEmitter from 'events';

export class WorldQuantClient extends EventEmitter {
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
      const errMsg = `[${this.accountLabel}] Missing WorldQuant credentials. Enter email & password in the Accounts panel.`;
      this.log('error', errMsg);
      throw new Error(errMsg);
    }

    // Deduplicate concurrent auth calls for the same account
    if (this._authPromise) return this._authPromise;

    this._authPromise = (async () => {
      try {
        this.log('info', `Authenticating with Brain API (${this.email})...`);
        const authHeader = 'Basic ' + Buffer.from(`${this.email}:${this.password}`).toString('base64');

        const res = await fetch(`${this.baseUrl}/authentication`, {
          method: 'POST',
          headers: { Authorization: authHeader }
        });

        if (res.status === 201 || res.status === 200) {
          const setCookie = res.headers.get('set-cookie');
          if (setCookie) {
            this.cookie = setCookie.split(';')[0];
          }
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
            // non-critical profile enrichment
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
      await new Promise(r => setTimeout(r, this.minIntervalMs - elapsed));
    }
    this.lastRequestTime = Date.now();

    const url = endpoint.startsWith('http')
      ? endpoint
      : `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;

    const headers = {
      Cookie: this.cookie,
      ...(options.headers || {})
    };

    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, { ...options, headers });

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
      await new Promise(r => setTimeout(r, (waitSec + 1) * 1000));
      if (retries > 0) {
        return this.request(endpoint, options, retries - 1);
      }
    }

    return res;
  }

  async getCategories() {
    const res = await this.request('/data-categories');
    if (!res.ok) throw new Error(`Failed to fetch categories (${res.status})`);
    return await res.json();
  }

  async getDatasets(categoryId, options = {}) {
    const params = new URLSearchParams({
      limit: String(options.limit || 50),
      delay: String(options.delay ?? 1),
      instrumentType: 'EQUITY',
      region: options.region || 'USA',
      universe: options.universe || 'TOP3000'
    });
    if (categoryId) params.set('category', categoryId);
    const res = await this.request(`/data-sets?${params.toString()}`);
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Failed to fetch datasets (${res.status}): ${err}`);
    }
    const data = await res.json();
    return data.results || [];
  }

  async getDataFields(datasetId, options = {}) {
    const limit = Math.min(Number(options.limit || 30), 50);
    const params = new URLSearchParams({
      'dataset.id': datasetId,
      delay: String(options.delay ?? 1),
      instrumentType: 'EQUITY',
      region: options.region || 'USA',
      universe: options.universe || 'TOP3000',
      order: options.order || '-alphaCount',
      limit: String(limit)
    });

    const res = await this.request(`/data-fields?${params.toString()}`);
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Failed to fetch fields for ${datasetId} (${res.status}): ${err}`);
    }
    const data = await res.json();
    return data.results || [];
  }

  async postSimulation(expression, customSettings = {}) {
    const settings = {
      instrumentType: 'EQUITY',
      region: customSettings.region || 'USA',
      universe: customSettings.universe || 'TOP3000',
      delay: Number(customSettings.delay ?? 1),
      decay: Number(customSettings.decay ?? 0),
      neutralization: customSettings.neutralization || 'SUBINDUSTRY',
      truncation: Number(customSettings.truncation ?? 0.08),
      pasteurization: customSettings.pasteurization || 'ON',
      unitHandling: customSettings.unitHandling || 'VERIFY',
      nanHandling: customSettings.nanHandling || 'ON',
      maxTrade: 'OFF',
      maxPosition: 'OFF',
      language: 'FASTEXPR',
      visualization: false
    };

    const payload = {
      type: 'REGULAR',
      settings,
      regular: expression
    };

    const res = await this.request('/simulations', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (res.status === 201) {
      const location = res.headers.get('location');
      const simId = location ? location.split('/').pop() : null;
      return { simId, location, settings };
    }

    const err = await res.text();
    throw new Error(`Simulation failed to submit (${res.status}): ${err}`);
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

  async getUserAlphas(options = {}) {
    const limit = Math.min(Math.max(Number(options.limit || 100), 1), 100);
    const offset = Number(options.offset || 0);
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset)
    });
    if (options.order) params.set('order', options.order);
    if (options.status) params.set('status', options.status);
    const res = await this.request(`/users/self/alphas?${params.toString()}`);
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Failed to fetch user alphas (${res.status}): ${err}`);
    }
    return await res.json();
  }

  async fetchAllUserAlphas(maxAlphas = 50000) {
    const seenIds = new Set();
    const allAlphas = [];
    const limit = 100;

    this.log('info', 'Querying WorldQuant Brain for all simulated & unsubmitted alphas...');

    const fetchByStatus = async (statusFilter = null) => {
      let offset = 0;
      let retries = 0;
      while (allAlphas.length < maxAlphas) {
        try {
          const data = await this.getUserAlphas({ limit, offset, status: statusFilter });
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
    };

    await fetchByStatus(null);
    return allAlphas;
  }
}

