// Self-Hosted OTA Web Bundle Updater powered by @capgo/capacitor-updater & GitHub Releases
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';

const DEFAULT_REPO = 'ai-alpha-lab-source/wq-multi-local';
const DEFAULT_TAG = 'ota-latest';

export class TabletOtaUpdater {
  constructor(storage, { isBusyRunning, onStatus } = {}) {
    this.storage = storage;
    this.isBusyRunning = isBusyRunning || (() => false);
    this.onStatus = onStatus || (() => {});
    this.currentVersion = '2.0.0';
    this.config = {
      enabled: true,
      repo: DEFAULT_REPO,
      tag: DEFAULT_TAG,
      token: '',
      customManifestUrl: ''
    };
    this.state = {
      checking: false,
      downloading: false,
      updateAvailable: false,
      stagedVersion: null,
      latestVersion: null,
      lastCheckedAt: null,
      lastError: null,
      message: 'Idle'
    };
    this._loadConfig();
  }

  _loadConfig() {
    const saved = this.storage.get('ota_config');
    if (saved && typeof saved === 'object') {
      this.config = { ...this.config, ...saved };
    }
  }

  saveConfig(patch = {}) {
    if (patch.enabled !== undefined) this.config.enabled = Boolean(patch.enabled);
    if (patch.repo !== undefined) this.config.repo = String(patch.repo || DEFAULT_REPO).trim() || DEFAULT_REPO;
    if (patch.tag !== undefined) this.config.tag = String(patch.tag || DEFAULT_TAG).trim() || DEFAULT_TAG;
    if (patch.token !== undefined) this.config.token = String(patch.token || '').trim();
    if (patch.customManifestUrl !== undefined) this.config.customManifestUrl = String(patch.customManifestUrl || '').trim();
    this.storage.set('ota_config', this.config);
    return this.getSnapshot();
  }

  _setState(patch) {
    this.state = { ...this.state, ...patch };
    this.onStatus(this.getSnapshot());
  }

  getSnapshot() {
    return {
      isNative: Boolean(Capacitor?.isNativePlatform?.()),
      currentVersion: this.currentVersion,
      config: {
        enabled: this.config.enabled,
        repo: this.config.repo,
        tag: this.config.tag,
        hasToken: Boolean(this.config.token),
        customManifestUrl: this.config.customManifestUrl
      },
      ...this.state
    };
  }

  async init() {
    try {
      const res = await fetch('/ota-version.json').catch(() => null);
      if (res && res.ok) {
        const meta = await res.json();
        if (meta?.version) this.currentVersion = String(meta.version);
      }
    } catch {
      // ignore missing version file
    }

    if (Capacitor?.isNativePlatform?.()) {
      try {
        this._lastNativeDownloadError = null;
        CapacitorUpdater.addListener?.('downloadFailed', (info) => {
          if (info?.error) this._lastNativeDownloadError = String(info.error);
        });
        await CapacitorUpdater.notifyAppReady();
        const cur = await CapacitorUpdater.current();
        if (cur?.bundle?.version && cur.bundle.version !== 'builtin') {
          this.currentVersion = cur.bundle.version;
        }
      } catch (e) {
        this._setState({ lastError: e.message });
      }

      if (this.config.enabled) {
        setTimeout(() => this.checkAndApply({ silent: true }), 2500);
      }
    }
    this._setState({});
  }

  _getHeader(headers, name) {
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers || {})) {
      if (k.toLowerCase() === target) return Array.isArray(v) ? v[0] : String(v);
    }
    return null;
  }

  _normalizeChecksum(value) {
    const clean = String(value || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(clean) ? clean : '';
  }

  async _computeRemoteSha256(url, headers = {}) {
    const res = await CapacitorHttp.get({
      url,
      headers,
      responseType: 'arraybuffer'
    });
    if (res.status < 200 || res.status >= 300 || !res.data) {
      throw new Error(`Checksum download failed (HTTP ${res.status})`);
    }
    let bytes;
    if (typeof res.data === 'string') {
      const bin = atob(res.data);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else if (res.data instanceof ArrayBuffer) {
      bytes = new Uint8Array(res.data);
    } else if (ArrayBuffer.isView(res.data)) {
      bytes = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    } else {
      throw new Error('Unsupported binary response while computing OTA checksum');
    }
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async _resolveUpdateInfo() {
    const { repo, tag, token, customManifestUrl } = this.config;

    if (customManifestUrl) {
      const res = await CapacitorHttp.get({ url: customManifestUrl, responseType: 'json' });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Manifest fetch failed (${res.status})`);
      }
      const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
      return {
        version: String(data.version),
        zipUrl: data.zipUrl,
        checksum: this._normalizeChecksum(data.checksum)
      };
    }

    if (token) {
      const relUrl = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
      const relRes = await CapacitorHttp.get({
        url: relUrl,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'WQ-Agent-Tablet'
        },
        responseType: 'json'
      });
      if (relRes.status < 200 || relRes.status >= 300) {
        throw new Error(`GitHub Release check failed (${relRes.status}). Check repo/token.`);
      }
      const release = typeof relRes.data === 'string' ? JSON.parse(relRes.data) : relRes.data;
      const assets = Array.isArray(release.assets) ? release.assets : [];

      let remoteVersion = null;
      let remoteChecksum = '';
      const manifestAsset = assets.find(a => a.name === 'ota-manifest.json');
      if (manifestAsset) {
        const mRes = await CapacitorHttp.get({
          url: manifestAsset.url,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/octet-stream',
            'User-Agent': 'WQ-Agent-Tablet'
          },
          responseType: 'text'
        });
        if (mRes.status >= 200 && mRes.status < 300) {
          const parsed = typeof mRes.data === 'string' ? JSON.parse(mRes.data) : mRes.data;
          remoteVersion = parsed?.version ? String(parsed.version) : null;
          remoteChecksum = this._normalizeChecksum(parsed?.checksum);
        }
      }
      if (!remoteVersion && release.name) {
        const m = String(release.name).match(/v?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/);
        if (m) remoteVersion = m[1];
      }

      const zipAsset = assets.find(a => a.name === 'www.zip');
      if (!zipAsset) throw new Error('www.zip asset not found in GitHub release.');

      const dlRes = await CapacitorHttp.request({
        url: zipAsset.url,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/octet-stream',
          'User-Agent': 'WQ-Agent-Tablet'
        },
        disableRedirects: true
      });
      const signedUrl = this._getHeader(dlRes.headers, 'location') || zipAsset.browser_download_url;
      return { version: remoteVersion, zipUrl: signedUrl, checksum: remoteChecksum };
    }

    // Public GitHub Release download (no token needed)
    const manifestUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/ota-manifest.json`;
    const res = await CapacitorHttp.get({ url: manifestUrl, responseType: 'json' });
    if (res.status === 404 || res.status === 401 || res.status === 403) {
      throw new Error(`Repo appears private or no OTA release yet (HTTP ${res.status}). Add a Read-Only GitHub Token in Settings or make repo public.`);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`OTA check failed (${res.status})`);
    }
    const manifest = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    return {
      version: String(manifest.version),
      zipUrl: manifest?.zipUrl || `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/www.zip`,
      checksum: this._normalizeChecksum(manifest?.checksum)
    };
  }

  async checkAndApply({ silent = false, forceImmediate = false } = {}) {
    if (this.state.checking || this.state.downloading) return this.getSnapshot();
    this._setState({ checking: true, lastError: null, message: 'Checking for updates...' });
    this._lastNativeDownloadError = null;

    try {
      const info = await this._resolveUpdateInfo();
      const nowIso = new Date().toISOString();
      if (!info?.version || !info?.zipUrl) {
        this._setState({ checking: false, lastCheckedAt: nowIso, message: 'No OTA manifest found.' });
        return this.getSnapshot();
      }

      if (info.version === this.currentVersion) {
        this._setState({
          checking: false,
          updateAvailable: false,
          latestVersion: info.version,
          lastCheckedAt: nowIso,
          message: `Up to date (v${this.currentVersion})`
        });
        return this.getSnapshot();
      }

      if (this.state.stagedVersion === info.version && !forceImmediate) {
        this._setState({
          checking: false,
          latestVersion: info.version,
          lastCheckedAt: nowIso,
          message: `Update v${info.version} ready (will apply on next restart)`
        });
        return this.getSnapshot();
      }

      if (!Capacitor?.isNativePlatform?.()) {
        this._setState({
          checking: false,
          updateAvailable: true,
          latestVersion: info.version,
          lastCheckedAt: nowIso,
          message: `v${info.version} available (native APK required to apply OTA)`
        });
        return this.getSnapshot();
      }

      this._setState({
        checking: false,
        downloading: true,
        updateAvailable: true,
        latestVersion: info.version,
        lastCheckedAt: nowIso,
        message: `Downloading v${info.version}...`
      });

      const checksum = info.checksum || await this._computeRemoteSha256(info.zipUrl);
      if (!checksum) {
        throw new Error('OTA bundle checksum unavailable.');
      }

      const bundle = await CapacitorUpdater.download({
        url: info.zipUrl,
        version: info.version,
        checksum
      });

      if (!this.isBusyRunning() || forceImmediate) {
        this._setState({
          downloading: false,
          stagedVersion: info.version,
          message: `Applying v${info.version}...`
        });
        await CapacitorUpdater.set({ id: bundle.id });
        return this.getSnapshot();
      }

      await CapacitorUpdater.next({ id: bundle.id });
      this._setState({
        downloading: false,
        stagedVersion: info.version,
        message: `v${info.version} downloaded — will apply when simulations stop / app restarts`
      });
      return this.getSnapshot();
    } catch (e) {
      const detail = this._lastNativeDownloadError
        ? `${e.message} (${this._lastNativeDownloadError})`
        : (e.message || 'Unknown error');
      this._setState({
        checking: false,
        downloading: false,
        lastCheckedAt: new Date().toISOString(),
        lastError: silent ? null : detail,
        message: silent ? `Idle (v${this.currentVersion})` : `Update check failed: ${detail}`
      });
      return this.getSnapshot();
    }
  }
}
