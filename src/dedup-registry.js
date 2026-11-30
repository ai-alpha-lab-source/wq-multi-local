// Per-Account Persistent Deduplication Engine & Exploration Cursor
import fs from 'fs';
import path from 'path';

export class DedupRegistry {
  constructor(dataDir, initialCategoryIdx = 0) {
    this.dataDir = dataDir;
    this.registryFile = path.join(this.dataDir, 'registry.json');
    this.registeredCodes = new Set();
    this.pendingClaims = new Set();
    this.exploredFields = new Set();
    this.completedDatasets = new Set();
    this.cursor = {
      categoryIdx: initialCategoryIdx,
      datasetIdx: 0,
      lastUpdated: null
    };
    this._cursorWriteCount = 0;

    this.ensureDir();
    this.load();
  }

  ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  static normalize(code) {
    if (!code || typeof code !== 'string') return '';
    return code.trim().replace(/\s+/g, '');
  }

  static getCompositeKey(code, settings = null) {
    const cleanCode = DedupRegistry.normalize(code);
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
    const cleanCode = DedupRegistry.normalize(code);
    if (!cleanCode) return false;
    if (!settings) return this.registeredCodes.has(cleanCode);
    const key = DedupRegistry.getCompositeKey(code, settings);
    return this.registeredCodes.has(key) || this.registeredCodes.has(cleanCode);
  }

  has(code, settings = null) {
    if (!code) return false;
    const cleanCode = DedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
    return this.hasSimulated(code, settings) || this.pendingClaims.has(key);
  }

  claimPending(code, settings = null) {
    if (!code) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
    if (!key || this.has(code, settings)) return false;
    this.pendingClaims.add(key);
    return true;
  }

  markSimulated(code, settings = null, deferSave = false) {
    if (!code) return false;
    const cleanCode = DedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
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
    if (!code) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
    if (!key) return false;
    return this.pendingClaims.delete(key);
  }

  unclaimBatch(expressions = []) {
    let count = 0;
    for (const exp of expressions) {
      if (exp?.code && this.release(exp.code, exp.settings)) count++;
    }
    return count;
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
    try {
      this.ensureDir();
      const payload = {
        registeredCodes: Array.from(this.registeredCodes),
        exploredFields: Array.from(this.exploredFields),
        completedDatasets: Array.from(this.completedDatasets),
        cursor: this.cursor
      };
      fs.writeFileSync(this.registryFile, JSON.stringify(payload, null, 2));
    } catch (e) {
      console.error(`Failed to save registry at ${this.registryFile}:`, e.message);
    }
  }

  load() {
    try {
      if (!fs.existsSync(this.registryFile)) return;
      const data = JSON.parse(fs.readFileSync(this.registryFile, 'utf-8'));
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
    } catch (e) {
      console.error(`Failed to load registry at ${this.registryFile}:`, e.message);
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
    if (Array.isArray(state.registeredCodes)) {
      for (const c of state.registeredCodes) this.registeredCodes.add(c);
    }
    if (Array.isArray(state.exploredFields)) {
      for (const f of state.exploredFields) this.exploredFields.add(f);
    }
    if (Array.isArray(state.completedDatasets)) {
      for (const d of state.completedDatasets) this.completedDatasets.add(d);
    }
    if (state.cursor) this.cursor = { ...this.cursor, ...state.cursor };
    this.save();
  }
}

