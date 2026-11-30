// 1-Day Trial, Remote Owner Permission Gate (GitHub Gist), Telegram Request & Passed Alpha Reporter
import { randomHex, nativeFetch } from './platform.js';

/* global __OWNER_TG_BOT_TOKEN__, __OWNER_TG_CHAT_ID__, __ACCESS_GIST_ID__ */
const BUILTIN_BOT_TOKEN = typeof __OWNER_TG_BOT_TOKEN__ === 'string' ? __OWNER_TG_BOT_TOKEN__ : '';
const BUILTIN_CHAT_ID = typeof __OWNER_TG_CHAT_ID__ === 'string' ? __OWNER_TG_CHAT_ID__ : '';
const BUILTIN_GIST_ID = typeof __ACCESS_GIST_ID__ === 'string' && __ACCESS_GIST_ID__
  ? __ACCESS_GIST_ID__
  : 'd331682d46b21c851b84ff903d624e1d';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function backupGet(key) {
  try {
    return globalThis.localStorage?.getItem(key) || null;
  } catch {
    return null;
  }
}

function backupSet(key, val) {
  try {
    globalThis.localStorage?.setItem(key, String(val));
  } catch {
    // ignore
  }
}

export class TabletAccessGate {
  constructor(storage, { onChange } = {}) {
    this.storage = storage;
    this.onChange = onChange || (() => {});
    this.gistId = BUILTIN_GIST_ID;
    this.botToken = BUILTIN_BOT_TOKEN;
    this.chatId = BUILTIN_CHAT_ID;

    this.deviceId = this._ensureDeviceId();
    this.trialStartedAt = this._ensureTrialStart();
    this.userName = this.storage.get('access_user_name') || backupGet('wq_access_user_name') || '';
    this.lastRequestSentAt = Number(this.storage.get('access_last_req_at') || 0);
    this.cachedRemote = this.storage.get('access_cached_remote') || null;
    this.ownerPat = this.storage.get('access_owner_pat') || '';

    this.state = {
      deviceId: this.deviceId,
      userName: this.userName,
      allowed: true,
      status: 'TRIAL', // TRIAL | APPROVED | TRIAL_EXPIRED | EXPIRED | BLOCKED | OFFLINE_LOCKED
      reason: '',
      trialRemainingMs: ONE_DAY_MS,
      trialEndsAt: new Date(this.trialStartedAt + ONE_DAY_MS).toISOString(),
      expiresAt: null,
      lastCheckedAt: null,
      telegramConfigured: Boolean(this.botToken && this.chatId),
      gistUrl: `https://gist.github.com/ai-alpha-lab-source/${this.gistId}`
    };
  }

  _ensureDeviceId() {
    let id = this.storage.get('access_device_id') || backupGet('wq_access_device_id');
    if (!id) {
      id = `WQ-${randomHex(2).toUpperCase()}-${randomHex(2).toUpperCase()}`;
    }
    this.storage.set('access_device_id', id);
    backupSet('wq_access_device_id', id);
    return id;
  }

  _ensureTrialStart() {
    const stored = Number(this.storage.get('access_trial_start') || backupGet('wq_access_trial_start') || 0);
    const start = stored > 0 ? stored : Date.now();
    this.storage.set('access_trial_start', start);
    backupSet('wq_access_trial_start', start);
    return start;
  }

  isAllowed() {
    return Boolean(this.state.allowed);
  }

  getSnapshot() {
    return {
      ...this.state,
      hasOwnerPat: Boolean(this.ownerPat)
    };
  }

  _applyRemoteData(remoteData, fromCache = false) {
    const now = Date.now();
    const trialDays = Number(remoteData?.trialDays ?? 1);
    const trialEnabled = remoteData?.defaultTrialEnabled !== false;
    const trialMs = Math.max(trialDays, 0) * ONE_DAY_MS;
    const trialEndsAtMs = this.trialStartedAt + trialMs;
    const trialRemainingMs = Math.max(trialEndsAtMs - now, 0);

    const devices = (remoteData && typeof remoteData.devices === 'object') ? remoteData.devices : {};
    const entry = devices[this.deviceId] || null;

    let next;
    if (entry?.blocked === true) {
      next = {
        allowed: false,
        status: 'BLOCKED',
        reason: 'Your device access has been blocked by the Owner.',
        trialRemainingMs: 0,
        expiresAt: null
      };
    } else if (entry?.approved === true) {
      const expMs = entry.expiresAt ? new Date(entry.expiresAt).getTime() : null;
      if (!expMs || expMs > now) {
        next = {
          allowed: true,
          status: 'APPROVED',
          reason: entry.name ? `Approved for ${entry.name}` : 'Approved by Owner',
          trialRemainingMs: 0,
          expiresAt: entry.expiresAt || null
        };
      } else {
        next = {
          allowed: false,
          status: 'EXPIRED',
          reason: 'Your approval period has expired. Please request renewal from the Owner.',
          trialRemainingMs: 0,
          expiresAt: entry.expiresAt
        };
      }
    } else if (trialEnabled && trialRemainingMs > 0) {
      next = {
        allowed: true,
        status: 'TRIAL',
        reason: '1-Day Free Trial active',
        trialRemainingMs,
        trialEndsAt: new Date(trialEndsAtMs).toISOString(),
        expiresAt: null
      };
    } else {
      next = {
        allowed: false,
        status: fromCache ? 'TRIAL_EXPIRED' : 'TRIAL_EXPIRED',
        reason: 'Your 1-day free trial has ended. Request Owner permission to continue.',
        trialRemainingMs: 0,
        trialEndsAt: new Date(trialEndsAtMs).toISOString(),
        expiresAt: null
      };
    }

    this.state = {
      ...this.state,
      ...next,
      userName: this.userName,
      lastCheckedAt: new Date().toISOString()
    };
    this.onChange(this.getSnapshot());
    return this.getSnapshot();
  }

  async _fetchGistJson() {
    const res = await nativeFetch(`https://api.github.com/gists/${this.gistId}?_t=${Date.now()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'WQ-Agent-Tablet'
      }
    });
    if (!res.ok) {
      throw new Error(`Access check failed (${res.status})`);
    }
    const gist = await res.json();
    const files = gist?.files || {};
    const fileObj = files['access-control.json'] || Object.values(files)[0];
    if (!fileObj?.content) {
      throw new Error('access-control.json missing in Gist');
    }
    return JSON.parse(fileObj.content);
  }

  async evaluateAccess() {
    try {
      const remoteData = await this._fetchGistJson();
      this.cachedRemote = remoteData;
      this.storage.set('access_cached_remote', remoteData);
      return this._applyRemoteData(remoteData, false);
    } catch {
      if (this.cachedRemote) {
        return this._applyRemoteData(this.cachedRemote, true);
      }
      return this._applyRemoteData({ trialDays: 1, defaultTrialEnabled: true, devices: {} }, true);
    }
  }

  async requestOwnerPermission({ name = '', note = '' } = {}) {
    const cleanName = String(name || '').trim() || this.userName || 'Tablet User';
    this.userName = cleanName;
    this.storage.set('access_user_name', cleanName);
    backupSet('wq_access_user_name', cleanName);
    this.state.userName = cleanName;

    const now = Date.now();
    if (now - this.lastRequestSentAt < 60 * 1000) {
      const waitSec = Math.ceil((60 * 1000 - (now - this.lastRequestSentAt)) / 1000);
      return { sent: false, reason: `Please wait ${waitSec}s before sending another request.` };
    }

    if (!this.botToken || !this.chatId) {
      return {
        sent: false,
        reason: `Telegram bot not embedded in this build. Share your Device ID (${this.deviceId}) with the Owner manually.`
      };
    }

    const msg = [
      '🔐 ACCESS PERMISSION REQUEST',
      `👤 Name: ${cleanName}`,
      `📱 Device ID: ${this.deviceId}`,
      `📌 Status: ${this.state.status}`,
      note ? `📝 Note: ${String(note).trim()}` : null,
      `🕐 Time: ${new Date().toLocaleString()}`,
      '',
      '✅ Approve in Owner Panel or edit Gist:',
      `https://gist.github.com/ai-alpha-lab-source/${this.gistId}`
    ].filter(Boolean).join('\n');

    const res = await nativeFetch(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.chatId,
        text: msg
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Telegram request failed (${res.status}): ${errText}`);
    }

    this.lastRequestSentAt = now;
    this.storage.set('access_last_req_at', now);
    return { sent: true, deviceId: this.deviceId };
  }

  async reportPassedAlpha(alpha) {
    if (!alpha?.passed) return { sent: false, reason: 'Not a passed alpha.' };
    if (!this.botToken || !this.chatId) return { sent: false, reason: 'Owner Telegram not configured.' };

    const s = alpha.settings || {};
    const tvr = alpha.turnover != null ? `${(alpha.turnover * 100).toFixed(1)}%` : 'N/A';
    const ret = alpha.returns != null ? `${(alpha.returns * 100).toFixed(2)}%` : 'N/A';

    const msg = [
      '🏆 PASSED ALPHA ALERT!',
      `👤 User: ${this.userName || 'Tablet User'} (${this.deviceId})`,
      `💼 Account: ${alpha.accountLabel || 'Account'}`,
      `📝 Expression: ${alpha.code}`,
      `🌍 Region: ${s.region || 'USA'} | Universe: ${s.universe || 'TOP3000'}`,
      `⚖️ Neutralization: ${s.neutralization || 'SUBINDUSTRY'} | Delay: ${s.delay ?? 1} | Decay: ${s.decay ?? 0} | Trunc: ${s.truncation ?? 0.08}`,
      `📊 Sharpe: ${alpha.sharpe ?? 'N/A'} | Fitness: ${alpha.fitness ?? 'N/A'} | Turnover: ${tvr} | Returns: ${ret}`,
      `🆔 Alpha ID: ${alpha.id || 'N/A'}`
    ].join('\n');

    try {
      await nativeFetch(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: this.chatId, text: msg })
      });
      return { sent: true };
    } catch (e) {
      return { sent: false, error: e.message };
    }
  }

  // ── Owner Admin Controls (requires Owner GitHub PAT on Owner's device) ─────
  saveOwnerPat(pat) {
    this.ownerPat = String(pat || '').trim();
    this.storage.set('access_owner_pat', this.ownerPat);
    return Boolean(this.ownerPat);
  }

  async ownerListDevices() {
    const data = await this._fetchGistJson();
    return data;
  }

  async ownerUpdateDevice({ targetDeviceId, name, approved, blocked, days = 0 }) {
    if (!this.ownerPat) throw new Error('Enter your Owner GitHub PAT first.');
    const id = String(targetDeviceId || '').trim();
    if (!id) throw new Error('Device ID is required.');

    const current = await this._fetchGistJson();
    const devices = (current && typeof current.devices === 'object') ? { ...current.devices } : {};
    const existing = devices[id] || {};
    const daysNum = Number(days || 0);
    const expiresAt = daysNum > 0
      ? new Date(Date.now() + daysNum * ONE_DAY_MS).toISOString()
      : null;

    devices[id] = {
      ...existing,
      name: String(name || existing.name || 'User').trim(),
      approved: Boolean(approved),
      blocked: Boolean(blocked),
      expiresAt,
      updatedAt: new Date().toISOString()
    };

    const nextPayload = {
      trialDays: Number(current?.trialDays ?? 1),
      defaultTrialEnabled: current?.defaultTrialEnabled !== false,
      devices
    };

    const res = await nativeFetch(`https://api.github.com/gists/${this.gistId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${this.ownerPat}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'WQ-Agent-Tablet'
      },
      body: JSON.stringify({
        files: {
          'access-control.json': {
            content: JSON.stringify(nextPayload, null, 2)
          }
        }
      })
    });

    if (!res.ok) {
      throw new Error(`Failed to update Gist (${res.status}): ${await res.text()}`);
    }

    if (id === this.deviceId) {
      await this.evaluateAccess();
    }
    return nextPayload;
  }
}
