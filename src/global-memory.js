// Global Cross-Account Persistent Alpha Memory
// Ensures any simulated (or Brain-synced) alpha is never simulated again across any account.
import fs from 'fs';
import path from 'path';
import { DedupRegistry } from './dedup-registry.js';

export class GlobalAlphaMemory {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.memoryFile = path.join(this.dataDir, 'global-memory.json');
    this.simulatedKeys = new Set();
    this.pendingKeys = new Set();

    this.ensureDir();
    this.load();
  }

  ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  get size() {
    return this.simulatedKeys.size;
  }

  hasSimulated(code, settings = null) {
    const cleanCode = DedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
    return this.simulatedKeys.has(key) || this.simulatedKeys.has(cleanCode);
  }

  has(code, settings = null) {
    const cleanCode = DedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
    return this.hasSimulated(code, settings) || this.pendingKeys.has(key);
  }

  claimPending(code, settings = null) {
    const key = DedupRegistry.getCompositeKey(code, settings);
    if (!key || this.has(code, settings)) return false;
    this.pendingKeys.add(key);
    return true;
  }

  releasePending(code, settings = null) {
    const key = DedupRegistry.getCompositeKey(code, settings);
    if (!key) return false;
    return this.pendingKeys.delete(key);
  }

  markSimulated(code, settings = null, deferSave = false) {
    const cleanCode = DedupRegistry.normalize(code);
    if (!cleanCode) return false;
    const key = DedupRegistry.getCompositeKey(code, settings);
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
          if (item?.code && this.markSimulated(item.code, item.settings, true)) {
            added++;
          }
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
    try {
      this.ensureDir();
      fs.writeFileSync(this.memoryFile, JSON.stringify({
        updatedAt: new Date().toISOString(),
        count: this.simulatedKeys.size,
        simulatedKeys: Array.from(this.simulatedKeys)
      }, null, 2));
    } catch (e) {
      console.error(`Failed to save global alpha memory at ${this.memoryFile}:`, e.message);
    }
  }

  load() {
    try {
      if (!fs.existsSync(this.memoryFile)) return;
      const data = JSON.parse(fs.readFileSync(this.memoryFile, 'utf-8'));
      if (Array.isArray(data.simulatedKeys)) {
        this.simulatedKeys = new Set(data.simulatedKeys);
      }
    } catch (e) {
      console.error(`Failed to load global alpha memory at ${this.memoryFile}:`, e.message);
    }
  }

  exportState() {
    return {
      simulatedKeys: Array.from(this.simulatedKeys)
    };
  }

  importState(state) {
    if (!state || !Array.isArray(state.simulatedKeys)) return;
    for (const key of state.simulatedKeys) {
      if (key) this.simulatedKeys.add(key);
    }
    this.save();
  }
}
