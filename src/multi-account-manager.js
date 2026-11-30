// Multi-Account Orchestrator (Up to 10 Simultaneous Local Accounts, Zero Hardcoded Credentials)
import EventEmitter from 'events';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ClassicExpressionGenerator, DEFAULT_DAYS, MATRIX_OPERATORS } from './expression-generator.js';
import { SmartphoneNotifier } from './notifier.js';
import { AccountRunner } from './account-runner.js';
import { GlobalAlphaMemory } from './global-memory.js';

export const MAX_ACCOUNTS = 10;

export class MultiAccountManager extends EventEmitter {
  constructor(dataDir = path.resolve(process.cwd(), 'data')) {
    super();
    this.dataDir = dataDir;
    this.accountsFile = path.join(this.dataDir, 'accounts.json');
    this.configFile = path.join(this.dataDir, 'config.json');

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
      sharedMemory: false,
      includeInverted: false
    };

    this.generator = new ClassicExpressionGenerator({
      days: this.settings.days,
      operators: this.settings.operators,
      includeInverted: this.settings.includeInverted
    });
    this.notifier = new SmartphoneNotifier();
    this.globalMemory = new GlobalAlphaMemory(this.dataDir);
    this.dashboardPinHash = null;

    this.accountsConfig = [];
    this.runners = new Map();
    this.logs = [];

    this.schedule = {
      active: false,
      startAt: null,
      stopAt: null,
      targetSimulations: 0,
      targetPassed: 0,
      sessionSimulated: 0,
      sessionPassed: 0,
      triggeredBy: null
    };
    this._scheduleTimers = [];

    this.ensureDir();
    this.loadConfig();
    this.loadAccounts();
    if (this.settings.sharedMemory === true) {
      this.globalMemory.ingestFromRunners(this.runners.values());
    }
  }

  ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  loadConfig() {
    try {
      if (!fs.existsSync(this.configFile)) return;
      const data = JSON.parse(fs.readFileSync(this.configFile, 'utf-8'));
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
    } catch (e) {
      console.error('Failed to load config:', e.message);
    }
  }

  saveConfig() {
    try {
      this.ensureDir();
      fs.writeFileSync(this.configFile, JSON.stringify({
        autoPilot: this.autoPilot,
        settings: this.settings,
        notifications: this.notifier.exportConfig(),
        dashboardPinHash: this.dashboardPinHash || null
      }, null, 2));
    } catch (e) {
      console.error('Failed to save config:', e.message);
    }
  }

  _hashPin(pin, salt = null) {
    const s = salt || crypto.randomBytes(8).toString('hex');
    const hash = crypto.createHash('sha256').update(`${s}:${String(pin)}`).digest('hex');
    return `${s}:${hash}`;
  }

  hasDashboardPin() {
    return Boolean(process.env.DASHBOARD_PIN || this.dashboardPinHash);
  }

  verifyDashboardPin(pin) {
    const candidate = String(pin || '');
    if (!candidate) return false;
    if (process.env.DASHBOARD_PIN) {
      return candidate === String(process.env.DASHBOARD_PIN);
    }
    if (!this.dashboardPinHash) return true;
    const [salt, expected] = this.dashboardPinHash.split(':');
    if (!salt || !expected) return false;
    const actual = crypto.createHash('sha256').update(`${salt}:${candidate}`).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
  }

  setDashboardPin(pin) {
    const clean = String(pin || '').trim();
    this.dashboardPinHash = clean ? this._hashPin(clean) : null;
    this.saveConfig();
    this.emit('status-update', this.getGlobalSnapshot());
    return this.hasDashboardPin();
  }

  loadAccounts() {
    try {
      if (!fs.existsSync(this.accountsFile)) return;
      const list = JSON.parse(fs.readFileSync(this.accountsFile, 'utf-8'));
      if (!Array.isArray(list)) return;
      this.accountsConfig = list.slice(0, MAX_ACCOUNTS);
      this.accountsConfig.forEach((acc, idx) => {
        this._createRunner({ ...acc, index: idx });
      });
    } catch (e) {
      console.error('Failed to load accounts:', e.message);
    }
  }

  saveAccounts() {
    try {
      this.ensureDir();
      fs.writeFileSync(this.accountsFile, JSON.stringify(this.accountsConfig, null, 2));
    } catch (e) {
      console.error('Failed to save accounts:', e.message);
    }
  }

  _createRunner(accConfig) {
    const runner = new AccountRunner(accConfig, {
      generator: this.generator,
      getSettings: () => ({ ...this.settings }),
      getAutoPilot: () => this.autoPilot,
      notifier: this.notifier,
      globalMemory: this.globalMemory,
      isSharedMemoryEnabled: () => this.settings.sharedMemory === true,
      dataDir: this.dataDir
    });

    runner.on('log', (entry) => {
      this.logs.unshift(entry);
      if (this.logs.length > 400) this.logs.pop();
      this.emit('log', entry);
    });

    runner.on('status-update', () => {
      this.emit('status-update', this.getGlobalSnapshot());
    });

    runner.on('alpha-completed', (alpha) => {
      this.emit('alpha-completed', alpha);
      this._checkScheduleTargets(alpha);
    });

    this.runners.set(accConfig.id, runner);
    return runner;
  }

  addAccount({ label, email, password, maxConcurrent = 3, enabled = true }) {
    if (this.accountsConfig.length >= MAX_ACCOUNTS) {
      throw new Error(`Maximum of ${MAX_ACCOUNTS} accounts reached.`);
    }
    const cleanEmail = (email || '').trim();
    const cleanPassword = (password || '').trim();
    if (!cleanEmail || !cleanPassword) {
      throw new Error('Email and password are required.');
    }
    if (this.accountsConfig.some(a => a.email.toLowerCase() === cleanEmail.toLowerCase())) {
      throw new Error(`Account with email ${cleanEmail} already exists.`);
    }

    const id = `acc_${crypto.randomBytes(4).toString('hex')}`;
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
    if (runner) {
      runner.updateConfig({ ...updated, index: idx });
    }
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
    if (enabledRunners.length === 0) {
      throw new Error('No enabled accounts configured. Add at least one account first.');
    }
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
    const fields = ['region', 'universe', 'delay', 'decay', 'neutralization', 'truncation', 'pasteurization', 'unitHandling', 'nanHandling', 'sharedMemory', 'includeInverted', 'autoPilot'];
    for (const key of fields) {
      if (s[key] !== undefined) {
        if (['delay', 'decay', 'truncation'].includes(key)) {
          out[key] = Number(s[key]);
        } else if (['includeInverted', 'sharedMemory', 'autoPilot'].includes(key)) {
          out[key] = Boolean(s[key]);
        } else {
          out[key] = s[key];
        }
      }
    }
    if (Array.isArray(s.days)) {
      const validDays = s.days.map(Number).filter(d => Number.isFinite(d) && d > 0 && d < 500);
      if (validDays.length > 0) out.days = validDays;
    }
    if (Array.isArray(s.operators)) {
      out.operators = s.operators;
    }
    if (Array.isArray(s.categories)) {
      out.categories = Array.from(new Set(
        s.categories.map(c => String(c).trim()).filter(Boolean)
      ));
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
      JSON.stringify(prev.categories || []) !== JSON.stringify(next.categories || []) ||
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
        if (!runner.useCustomSettings) {
          runner.resetExploration(true);
        }
      }
    }

    if (this.settings.sharedMemory === true) {
      this.globalMemory.ingestFromRunners(this.runners.values());
    }

    if (payload.notifications && typeof payload.notifications === 'object') {
      this.notifier.reloadConfig(payload.notifications);
    }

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

    const useCustom = payload.useCustomSettings !== undefined
      ? Boolean(payload.useCustomSettings)
      : true;

    let customSettings = this.accountsConfig[idx].customSettings || null;
    if (useCustom) {
      const base = customSettings ? { ...customSettings } : { ...this.settings, autoPilot: this.autoPilot };
      const incoming = payload.settings || payload;
      customSettings = this._sanitizeSettingsPatch(incoming, base);
      if (typeof payload.autoPilot === 'boolean') {
        customSettings.autoPilot = payload.autoPilot;
      }
    } else if (payload.resetCustom) {
      customSettings = null;
    }

    this.accountsConfig[idx] = {
      ...this.accountsConfig[idx],
      useCustomSettings: useCustom,
      customSettings
    };
    this.saveAccounts();

    runner.updateConfig({ useCustomSettings: useCustom, customSettings });
    const nextEffective = runner.getEffectiveSettings();
    const nextAutoPilot = runner.getEffectiveAutoPilot();

    if (
      prevUseCustom !== useCustom ||
      this._hasSettingsChanged(prevEffective, nextEffective) ||
      prevAutoPilot !== nextAutoPilot
    ) {
      runner.resetExploration(true);
    }

    this.emit('status-update', this.getGlobalSnapshot());
    return runner.getSnapshot();
  }

  getAnyConnectedRunner(preferredAccountId = null) {
    if (preferredAccountId && this.runners.has(preferredAccountId)) {
      return this.runners.get(preferredAccountId);
    }
    for (const r of this.runners.values()) {
      if (r.enabled && r.client.cookie) return r;
    }
    for (const r of this.runners.values()) {
      if (r.enabled && r.email && r.password) return r;
    }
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
    for (const r of this.runners.values()) {
      all = all.concat(r.promisingAlphas);
    }
    return all.sort((a, b) => (b.sharpe || 0) - (a.sharpe || 0));
  }

  generatePromisingMarkdown() {
    const promising = this.getCombinedPromising();
    if (promising.length === 0) {
      return '# Promising Alphas (Sharpe > 1.0)\n\nNo promising alphas recorded yet.';
    }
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

  // ── Schedule & Targets ──────────────────────────────────────────────────────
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

    if (startAt) {
      const delay = Math.max(startAt - now, 0);
      const t = setTimeout(() => {
        this.startAll().catch(() => {});
      }, delay);
      this._scheduleTimers.push(t);
    }

    if (stopAt && stopAt > now) {
      const t = setTimeout(() => {
        this.schedule.triggeredBy = 'time';
        this.schedule.active = false;
        this.stopAll({ clearQueue: false });
      }, stopAt - now);
      this._scheduleTimers.push(t);
    }

    this.emit('status-update', this.getGlobalSnapshot());
  }

  cancelSchedule() {
    for (const t of this._scheduleTimers) clearTimeout(t);
    this._scheduleTimers = [];
    this.schedule = {
      active: false,
      startAt: null,
      stopAt: null,
      targetSimulations: 0,
      targetPassed: 0,
      sessionSimulated: 0,
      sessionPassed: 0,
      triggeredBy: null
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
    for (const runner of this.runners.values()) {
      runner.dedupRegistry.clearMemory();
    }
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
      version: '2.0.0-multi-local',
      exportedAt: new Date().toISOString(),
      settings: this.settings,
      autoPilot: this.autoPilot,
      globalMemory: this.globalMemory.exportState(),
      accountsData
    };
  }

  importBackup(backup) {
    if (!backup || typeof backup.accountsData !== 'object') {
      throw new Error('Invalid backup format.');
    }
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
    this.globalMemory.ingestFromRunners(this.runners.values());
    this.emit('status-update', this.getGlobalSnapshot());
    return restored;
  }
}

