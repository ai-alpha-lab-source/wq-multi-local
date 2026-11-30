// Single-Account Simultaneous 3-Slot Simulation Runner (Classic Time-Series Engine)
import EventEmitter from 'events';
import fs from 'fs';
import path from 'path';
import { WorldQuantClient } from './wq-client.js';
import { DedupRegistry } from './dedup-registry.js';

function getLocalDateKey(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class AccountRunner extends EventEmitter {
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

    this.generator = sharedContext.generator;
    this.getSettings = sharedContext.getSettings;
    this.getAutoPilot = sharedContext.getAutoPilot;
    this.notifier = sharedContext.notifier;
    this.globalMemory = sharedContext.globalMemory || null;
    this.isSharedMemoryEnabled = sharedContext.isSharedMemoryEnabled || (() => false);

    this.dataDir = path.join(sharedContext.dataDir, 'accounts', this.id);
    this.historyFile = path.join(this.dataDir, 'history.json');
    this.promisingFile = path.join(this.dataDir, 'promising.json');
    this.statsFile = path.join(this.dataDir, 'stats.json');

    this.client = new WorldQuantClient({
      accountId: this.id,
      label: this.label,
      email: this.email,
      password: this.password
    });
    this.client.on('log', (entry) => this.emit('log', entry));

    this.dedupRegistry = new DedupRegistry(this.dataDir, 0);

    this.status = 'STOPPED'; // STOPPED | RUNNING | PAUSED | STOPPING | AUTH_ERROR
    this.lastError = null;
    this.queue = [];
    this.slots = Array(this.maxConcurrent).fill(null);
    this.history = [];
    this.promisingAlphas = [];
    this.lifetimeStats = {
      totalSimulated: 0,
      totalPassed: 0,
      totalPromising: 0
    };
    this.dailyStats = {
      date: getLocalDateKey(),
      simulated: 0,
      passed: 0,
      promising: 0
    };

    this.categories = [];
    this.datasets = [];
    this.currentCategoryIdx = Number(this.dedupRegistry.cursor.categoryIdx) || 0;
    this.currentDatasetIdx = Number(this.dedupRegistry.cursor.datasetIdx) || 0;
    this.isFetchingData = false;
    this._explorationVersion = 0;
    this._syncedThisSession = false;
    this._needsStaggerInit = !this.dedupRegistry.cursor.lastUpdated;

    this.ensureDir();
    this.loadData();
  }

  ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  ensureTodayStats() {
    const today = getLocalDateKey();
    if (!this.dailyStats || this.dailyStats.date !== today) {
      this.dailyStats = {
        date: today,
        simulated: 0,
        passed: 0,
        promising: 0
      };
    }
    return this.dailyStats;
  }

  loadData() {
    try {
      if (fs.existsSync(this.historyFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.historyFile, 'utf-8'));
        if (Array.isArray(parsed)) {
          this.history = parsed.sort((a, b) => new Date(b.dateSimulated || 0) - new Date(a.dateSimulated || 0));
          this.dedupRegistry.ingestHistory(this.history);
        }
      }
      if (fs.existsSync(this.promisingFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.promisingFile, 'utf-8'));
        if (Array.isArray(parsed)) this.promisingAlphas = parsed;
      }
      const today = getLocalDateKey();
      let loadedDaily = false;
      if (fs.existsSync(this.statsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.statsFile, 'utf-8'));
        if (parsed && typeof parsed === 'object') {
          this.lifetimeStats = {
            totalSimulated: Number(parsed.totalSimulated || 0),
            totalPassed: Number(parsed.totalPassed || 0),
            totalPromising: Number(parsed.totalPromising || 0)
          };
          if (parsed.dailyStats && parsed.dailyStats.date === today) {
            this.dailyStats = {
              date: today,
              simulated: Number(parsed.dailyStats.simulated || 0),
              passed: Number(parsed.dailyStats.passed || 0),
              promising: Number(parsed.dailyStats.promising || 0)
            };
            loadedDaily = true;
          }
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
    } catch (e) {
      this.emitLog('warning', `Failed to load saved data: ${e.message}`);
    }
  }

  saveData() {
    try {
      this.ensureDir();
      this.ensureTodayStats();
      fs.writeFileSync(this.historyFile, JSON.stringify(this.history.slice(0, 1500), null, 2));
      fs.writeFileSync(this.promisingFile, JSON.stringify(this.promisingAlphas, null, 2));
      fs.writeFileSync(this.statsFile, JSON.stringify({
        ...this.lifetimeStats,
        dailyStats: this.dailyStats
      }, null, 2));
    } catch (e) {
      this.emitLog('warning', `Failed to save account data: ${e.message}`);
    }
  }

  updateConfig(cfg) {
    if (cfg.label !== undefined) this.label = cfg.label || cfg.email || this.id;
    if (cfg.email !== undefined) this.email = cfg.email;
    if (cfg.password !== undefined && cfg.password !== '') this.password = cfg.password;
    if (cfg.enabled !== undefined) this.enabled = Boolean(cfg.enabled);
    if (cfg.index !== undefined) this.accountIndex = Number(cfg.index);
    if (cfg.useCustomSettings !== undefined) this.useCustomSettings = Boolean(cfg.useCustomSettings);
    if (cfg.customSettings !== undefined) {
      this.customSettings = cfg.customSettings && typeof cfg.customSettings === 'object'
        ? { ...cfg.customSettings }
        : null;
    }

    const newMax = Math.min(Math.max(Number(cfg.maxConcurrent || this.maxConcurrent), 1), 3);
    if (newMax !== this.maxConcurrent) {
      this.maxConcurrent = newMax;
      if (this.status === 'STOPPED') {
        this.slots = Array(this.maxConcurrent).fill(null);
      } else {
        while (this.slots.length < this.maxConcurrent) this.slots.push(null);
      }
    }

    this.client.updateCredentials({
      email: this.email,
      password: this.password,
      label: this.label
    });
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
    if (!this.useCustomSettings || !this.customSettings) {
      return base;
    }
    return {
      ...base,
      ...this.customSettings,
      days: Array.isArray(this.customSettings.days) ? [...this.customSettings.days] : [...(base.days || [])],
      operators: Array.isArray(this.customSettings.operators) ? [...this.customSettings.operators] : [...(base.operators || [])],
      categories: Array.isArray(this.customSettings.categories) ? [...this.customSettings.categories] : [...(base.categories || [])]
    };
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
    const effectiveSettings = this.getEffectiveSettings();
    return {
      id: this.id,
      label: this.label,
      email: this.email,
      hasPassword: Boolean(this.password),
      enabled: this.enabled,
      maxConcurrent: this.maxConcurrent,
      useCustomSettings: this.useCustomSettings,
      customSettings: this.customSettings,
      effectiveSettings,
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
        code: q.code,
        fieldId: q.fieldId,
        datasetId: q.datasetId,
        operator: q.operator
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
    try {
      if (!this.client.cookie) {
        await this.client.authenticate();
      }
    } catch (e) {
      this.lastError = e.message;
      this.status = 'AUTH_ERROR';
      this.emitStatus();
      throw e;
    }

    this.status = 'RUNNING';
    this.emitLog('info', `Started Classic simulation pool (${this.maxConcurrent} slots).`);
    this.emitStatus();

    if (!this._syncedThisSession) {
      try {
        await this.syncAlphasFromBrain();
      } catch (e) {
        this.emitLog('warning', `Auto-sync before start failed: ${e.message}`);
      }
    }

    if (this.queue.length === 0 && this.getEffectiveAutoPilot()) {
      await this.replenishQueue();
    }

    this.checkAndFillSlots();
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
    if (this.globalMemory) {
      this.globalMemory.releasePending(code, settings);
    }
  }

  recordSimulated(code, settings = null, deferSave = false) {
    this.dedupRegistry.markSimulated(code, settings, deferSave);
    if (this.isSharedMemory()) {
      this.globalMemory.markSimulated(code, settings, deferSave);
    }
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

  stop(options = {}) {
    if (options.clearQueue) {
      this.clearQueue(options.unclaim !== false);
    }
    if (this.status === 'STOPPED') return;
    const active = this.slots.filter(s => s !== null).length;
    if (active > 0) {
      this.status = 'STOPPING';
      this.emitLog('warning', `Stopping: waiting for ${active} active simulation(s) to finish...`);
      this.emitStatus();
    } else {
      this.status = 'STOPPED';
      this.emitLog('info', 'Stopped.');
      this.emitStatus();
    }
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
      if (this.status === 'RUNNING') {
        this.checkAndFillSlots();
      }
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
    this._needsStaggerInit = true;
    this.dedupRegistry.setCursor(0, 0);
    this.dedupRegistry.flushCursor();

    if (clearPendingQueue && this.queue.length > 0) {
      const manualItems = this.queue.filter(q => q.datasetId === 'manual');
      this.clearQueue(true);
      if (manualItems.length > 0) {
        this.addRawExpressionsToQueue(manualItems.map(m => m.code));
      }
    }

    const eff = this.getEffectiveSettings();
    const catsLabel = Array.isArray(eff.categories) && eff.categories.length > 0
      ? eff.categories.join(', ')
      : 'All';
    this.emitLog('info', `Settings applied (${eff.region}/${eff.universe}, delay=${eff.delay}, decay=${eff.decay}, neut=${eff.neutralization}, categories=${catsLabel}).`);
    this.emitStatus();

    if (this.status === 'RUNNING' && !this.isFetchingData) {
      this.checkAndFillSlots();
    }
  }

  resolveCategories(rawCategories, selectedCategories) {
    if (!Array.isArray(selectedCategories) || selectedCategories.length === 0) {
      return rawCategories;
    }
    const selectedSet = new Set(
      selectedCategories.map(c => String(c).trim().toLowerCase()).filter(Boolean)
    );
    const matched = rawCategories.filter(cat => {
      const idMatch = cat?.id && selectedSet.has(String(cat.id).toLowerCase());
      const nameMatch = cat?.name && selectedSet.has(String(cat.name).toLowerCase());
      return idMatch || nameMatch;
    });
    if (matched.length > 0) {
      return matched;
    }
    this.emitLog('warning', `Selected categories (${selectedCategories.join(', ')}) not matched in /data-categories; trying IDs directly.`);
    return selectedCategories.map(id => ({ id, name: id }));
  }

  async replenishQueue() {
    if (this.isFetchingData) return;
    this.isFetchingData = true;
    const version = this._explorationVersion;
    const settings = this.getEffectiveSettings();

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
          const catNames = this.categories.map(c => c.id || c.name).join(', ');
          this.emitLog('info', `Scanning ${this.categories.length} data category(ies): ${catNames}`);
        }
      }

      if (this.categories.length === 0) {
        this.emitLog('warning', 'No data categories available to scan.');
        return;
      }

      let attempts = 0;
      let found = 0;

      while (found === 0 && attempts < 15 && this.status === 'RUNNING' && version === this._explorationVersion) {
        attempts++;
        if (this.currentCategoryIdx >= this.categories.length) {
          this.currentCategoryIdx = 0;
          this.currentDatasetIdx = 0;
        }

        const cat = this.categories[this.currentCategoryIdx];
        if (this.datasets.length === 0) {
          const fetchedDatasets = await this.client.getDatasets(cat.id, settings);
          if (version !== this._explorationVersion) return;
          this.datasets = fetchedDatasets;
        }

        if (this.currentDatasetIdx < this.datasets.length) {
          const ds = this.datasets[this.currentDatasetIdx];
          this.currentDatasetIdx++;
          this.dedupRegistry.setCursor(this.currentCategoryIdx, this.currentDatasetIdx);

          try {
            const fields = await this.client.getDataFields(ds.id, {
              region: settings.region,
              universe: settings.universe,
              delay: settings.delay,
              order: '-alphaCount',
              limit: 25
            });
            if (version !== this._explorationVersion) return;

            for (const f of fields) {
              const fullField = { ...f, dataset: ds, category: cat };
              const exprs = this.generator.generateForField(fullField, settings);
              const unsimulated = exprs.filter(e => !this.isAlreadyMemorized(e.code, e.settings));
              if (unsimulated.length > 0) {
                const added = this.addExpressionsToQueue(unsimulated);
                found += added;
                this.dedupRegistry.markFieldExplored(fullField.id);
                if (found >= 30) break;
              }
            }
          } catch (err) {
            this.emitLog('warning', `Skipping dataset ${ds.id}: ${err.message}`);
          }
        }

        if (this.currentDatasetIdx >= this.datasets.length) {
          this.datasets = [];
          this.currentCategoryIdx++;
          this.currentDatasetIdx = 0;
          this.dedupRegistry.setCursor(this.currentCategoryIdx, this.currentDatasetIdx);
        }
      }

      this.dedupRegistry.flushCursor();
    } catch (e) {
      this.emitLog('error', `Queue replenish error: ${e.message}`);
    } finally {
      this.isFetchingData = false;
      if (version !== this._explorationVersion && this.status === 'RUNNING') {
        setImmediate(() => this.checkAndFillSlots());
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
    const settings = item.settings || this.getEffectiveSettings();
    const alreadySimulated =
      this.dedupRegistry.hasSimulated(item.code, settings) ||
      (this.isSharedMemory() && this.globalMemory.hasSimulated(item.code, settings));

    if (alreadySimulated) {
      this.releasePendingClaim(item.code, settings);
      this.emitLog('info', `[Slot ${slotIndex + 1}] Skipped (already simulated in memory): ${item.code}`);
      if (this.status === 'RUNNING') {
        this.checkAndFillSlots();
      }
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
    try {
      this.emitLog('info', `[Slot ${slotIndex + 1}] Submitting: ${item.code}`);
      const { simId } = await this.client.postSimulation(item.code, settings);
      if (!simId) throw new Error('No simulation ID returned by Brain API.');

      submittedToBrain = true;
      this.recordSimulated(item.code, settings);

      if (this.slots[slotIndex]) {
        this.slots[slotIndex].simId = simId;
        this.emitStatus();
      }

      let simResult = null;
      const startTime = Date.now();
      const timeoutMs = 10 * 60 * 1000;

      while (Date.now() - startTime < timeoutMs) {
        await new Promise(r => setTimeout(r, 3000));
        const poll = await this.client.pollSimulation(simId);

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

      const alpha = await this.client.getAlpha(simResult.alpha);
      const is = alpha.is || {};
      const checks = Array.isArray(is.checks) ? is.checks : [];
      const passed = checks.length > 0 && checks.every(c => c.result === 'PASS' || c.result === 'PENDING');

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
        grade: alpha.grade || null,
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

      if (passed) {
        this.emitLog('success', `[Slot ${slotIndex + 1}] PASSED ALL CHECKS! Sharpe: ${resultEntry.sharpe}, Fitness: ${resultEntry.fitness} | ${item.code}`);
        this.notifier?.sendPassNotification(resultEntry).catch(() => {});
      } else {
        this.emitLog('info', `[Slot ${slotIndex + 1}] Completed (Sharpe: ${resultEntry.sharpe ?? 'N/A'}, Fitness: ${resultEntry.fitness ?? 'N/A'}) | ${item.code}`);
        if (resultEntry.sharpe != null && resultEntry.sharpe > 1.0) {
          this.notifier?.sendPromisingNotification(resultEntry).catch(() => {});
        }
      }

      this.emit('alpha-completed', resultEntry);
    } catch (e) {
      if (!submittedToBrain) {
        this.releasePendingClaim(item.code, settings);
      }
      this.emitLog('error', `[Slot ${slotIndex + 1}] Simulation error (${item.code}): ${e.message}`);
    } finally {
      this.slots[slotIndex] = null;
      this.emitStatus();
      if (this.status === 'STOPPING') {
        if (this.slots.every(s => s === null)) {
          this.status = 'STOPPED';
          this.emitLog('info', 'All active simulations completed. Stopped.');
          this.emitStatus();
        }
      } else if (this.status === 'RUNNING') {
        this.checkAndFillSlots();
      }
    }
  }

  async syncAlphasFromBrain() {
    if (!this.client.cookie) {
      await this.client.authenticate();
    }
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

      if (this.dedupRegistry.markSimulated(code, settings, true)) {
        newlyMemorized++;
      }
      if (this.isSharedMemory()) {
        this.globalMemory.markSimulated(code, settings, true);
      }

      if (!this.history.some(h => h.id === alpha.id)) {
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
          grade: alpha.grade || null,
          dateSimulated: alpha.dateCreated || new Date().toISOString()
        };
        this.history.push(entry);
        if (entry.sharpe != null && entry.sharpe > 1.0) {
          this.promisingAlphas.push(entry);
        }
        synced++;
      }
    }

    this._syncedThisSession = true;
    this.history.sort((a, b) => new Date(b.dateSimulated || 0) - new Date(a.dateSimulated || 0));
    this.promisingAlphas.sort((a, b) => (b.sharpe || 0) - (a.sharpe || 0));
    this.dedupRegistry.save();
    if (this.globalMemory) this.globalMemory.save();
    this.saveData();
    this.emitLog('success', `Synced ${alphas.length} Brain alphas (${synced} new to history, ${newlyMemorized} new memorized).`);
    this.emitStatus();
    return { totalFetched: alphas.length, newAdded: synced, newlyMemorized };
  }
}

