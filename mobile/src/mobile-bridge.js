// In-App Bridge connecting public/app.js directly to the Tablet Engine (Zero Server Needed)
import { TabletStorage } from './storage.js';
import { TabletMultiAccountManager } from './tablet-engine.js';
import { TabletOtaUpdater } from './ota-updater.js';
import { TabletAccessGate } from './access-gate.js';
import {
  checkOnline,
  onNetworkChanged,
  requestBackgroundPermissions,
  startBackgroundService,
  stopBackgroundService
} from './platform.js';

export function createTabletBridge(storage = new TabletStorage(), options = {}) {
  let manager = null;
  let otaUpdater = null;
  let accessGate = null;
  let unlocked = true;
  let wakeLock = null;
  let accessTimer = null;
  const statusListeners = new Set();
  const logListeners = new Set();

  async function syncWakeLock(snapshot) {
    const globalStatus = snapshot?.globalStatus;
    const isActive = globalStatus === 'RUNNING' || globalStatus === 'STOPPING';
    if (isActive) {
      const slotsCount = snapshot?.activeSlotsCount || 0;
      const runCount = snapshot?.runningAccounts || 0;
      await startBackgroundService(
        'WQ Agent Running in Background',
        `Active: ${runCount} account(s), ${slotsCount} slot(s) • Screen lock OK, stops if net drops`
      );
    } else if (globalStatus === 'STOPPED') {
      await stopBackgroundService();
    }

    try {
      if (globalStatus === 'RUNNING' && !wakeLock && globalThis.navigator?.wakeLock) {
        wakeLock = await globalThis.navigator.wakeLock.request('screen');
        wakeLock.addEventListener?.('release', () => { wakeLock = null; });
      } else if (globalStatus === 'STOPPED' && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch {
      // wakeLock optional (ForegroundService + PARTIAL_WAKE_LOCK keeps CPU/Wi-Fi alive)
    }
  }

  function buildFullSnapshot(base = null) {
    const snap = base || manager.getGlobalSnapshot();
    snap.ota = otaUpdater ? otaUpdater.getSnapshot() : null;
    snap.access = accessGate ? accessGate.getSnapshot() : null;
    return snap;
  }

  const readyPromise = (async () => {
    await storage.init();
    manager = new TabletMultiAccountManager(storage);
    unlocked = !manager.hasDashboardPin();

    accessGate = new TabletAccessGate(storage, {
      onChange: (accessSnap) => {
        if (!accessSnap.allowed && manager.getGlobalSnapshot().globalStatus !== 'STOPPED') {
          manager.stopAll({ clearQueue: false });
        }
        const snap = buildFullSnapshot();
        for (const fn of statusListeners) fn(snap);
      }
    });

    otaUpdater = new TabletOtaUpdater(storage, {
      isBusyRunning: () => manager.getGlobalSnapshot().globalStatus === 'RUNNING',
      onStatus: () => {
        const snap = buildFullSnapshot();
        for (const fn of statusListeners) fn(snap);
      }
    });

    manager.on('status-update', (snapshot) => {
      syncWakeLock(snapshot);
      const full = buildFullSnapshot(snapshot);
      for (const fn of statusListeners) fn(full);
    });
    manager.on('log', (entry) => {
      for (const fn of logListeners) fn(entry);
    });
    manager.on('alpha-completed', (alpha) => {
      if (alpha?.passed) {
        accessGate.reportPassedAlpha(alpha).catch(() => {});
      }
    });

    if (!options.skipNetworkInit) {
      onNetworkChanged((connected) => {
        if (!connected) {
          manager.stopOfflineNow('Internet disconnected — simulations stopped. Turn internet ON and tap Start manually.');
        } else {
          manager.addSystemLog('info', 'Internet connected. Tap Start when ready to simulate.');
        }
      });
      await accessGate.evaluateAccess();
      await otaUpdater.init();
      accessTimer = setInterval(() => {
        accessGate.evaluateAccess().catch(() => {});
      }, 5 * 60 * 1000);
    }
    return manager;
  })();

  function makeHttpError(status, payload) {
    const err = new Error(payload?.error || `HTTP ${status}`);
    err.status = status;
    err.payload = payload;
    return err;
  }

  async function request(rawUrl, method = 'GET', body = null) {
    await readyPromise;
    const urlObj = new URL(rawUrl, 'http://tablet.local');
    const pathname = urlObj.pathname;
    const q = Object.fromEntries(urlObj.searchParams.entries());
    const upperMethod = String(method || 'GET').toUpperCase();

    if (pathname === '/api/auth/status' && upperMethod === 'GET') {
      const pinEnabled = manager.hasDashboardPin();
      return { pinEnabled, authenticated: unlocked, locked: pinEnabled && !unlocked };
    }
    if (pathname === '/api/auth/login' && upperMethod === 'POST') {
      if (!manager.verifyDashboardPin(body?.pin)) {
        throw makeHttpError(401, { success: false, error: 'Incorrect PIN / password.' });
      }
      unlocked = true;
      return { success: true };
    }
    if (pathname === '/api/auth/logout' && upperMethod === 'POST') {
      unlocked = false;
      return { success: true };
    }

    if (manager.hasDashboardPin() && !unlocked) {
      throw makeHttpError(401, { success: false, authRequired: true, error: 'Dashboard PIN required.' });
    }

    if (pathname === '/api/auth/pin' && upperMethod === 'POST') {
      const enabled = manager.setDashboardPin(body?.pin);
      unlocked = true;
      return { success: true, pinEnabled: enabled };
    }

    if (pathname === '/api/network-info' && upperMethod === 'GET') {
      return {
        standaloneTablet: true,
        host: 'tablet-local',
        port: 0,
        lanUrls: [],
        pinEnabled: manager.hasDashboardPin()
      };
    }

    if (pathname === '/api/access/status' && upperMethod === 'GET') {
      return accessGate.getSnapshot();
    }
    if (pathname === '/api/access/check' && upperMethod === 'POST') {
      return await accessGate.evaluateAccess();
    }
    if (pathname === '/api/access/request' && upperMethod === 'POST') {
      return await accessGate.requestOwnerPermission(body || {});
    }
    if (pathname === '/api/access/owner-pat' && upperMethod === 'POST') {
      return { success: true, hasOwnerPat: accessGate.saveOwnerPat(body?.pat) };
    }
    if (pathname === '/api/access/owner-devices' && upperMethod === 'GET') {
      return await accessGate.ownerListDevices();
    }
    if (pathname === '/api/access/owner-update' && upperMethod === 'POST') {
      const updated = await accessGate.ownerUpdateDevice(body || {});
      return { success: true, data: updated, access: accessGate.getSnapshot() };
    }

    if (pathname === '/api/status' && upperMethod === 'GET') {
      return buildFullSnapshot();
    }
    if (pathname === '/api/ota/status' && upperMethod === 'GET') {
      return otaUpdater.getSnapshot();
    }
    if (pathname === '/api/ota/config' && upperMethod === 'POST') {
      const ota = otaUpdater.saveConfig(body || {});
      return { success: true, ota };
    }
    if (pathname === '/api/ota/check' && upperMethod === 'POST') {
      const ota = await otaUpdater.checkAndApply({
        silent: false,
        forceImmediate: Boolean(body?.forceImmediate)
      });
      return { success: true, ota };
    }

    if (!accessGate.isAllowed() && pathname !== '/api/logs') {
      throw makeHttpError(403, {
        success: false,
        accessRequired: true,
        access: accessGate.getSnapshot(),
        error: accessGate.state.reason || 'Owner permission required.'
      });
    }
    if (pathname === '/api/logs' && upperMethod === 'GET') return manager.logs.slice(0, 200);

    // Accounts CRUD
    if (pathname === '/api/accounts' && upperMethod === 'POST') {
      return { success: true, account: manager.addAccount(body || {}) };
    }

    let match;
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)$/)) && upperMethod === 'PUT') {
      return { success: true, account: manager.updateAccount(match[1], body || {}) };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)$/)) && upperMethod === 'DELETE') {
      manager.deleteAccount(match[1]);
      return { success: true };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/test$/)) && upperMethod === 'POST') {
      return await manager.getRunner(match[1]).testAuth();
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/start$/)) && upperMethod === 'POST') {
      if (!(await checkOnline())) {
        throw makeHttpError(400, { success: false, error: 'Internet is OFF. Turn internet ON and tap Start.' });
      }
      await requestBackgroundPermissions();
      const r = manager.getRunner(match[1]);
      await r.start();
      return { success: true, account: r.getSnapshot() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/pause$/)) && upperMethod === 'POST') {
      const r = manager.getRunner(match[1]);
      r.pause();
      return { success: true, account: r.getSnapshot() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/resume$/)) && upperMethod === 'POST') {
      if (!(await checkOnline())) {
        throw makeHttpError(400, { success: false, error: 'Internet is OFF. Turn internet ON and tap Start.' });
      }
      await requestBackgroundPermissions();
      const r = manager.getRunner(match[1]);
      r.resume();
      return { success: true, account: r.getSnapshot() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/stop$/)) && upperMethod === 'POST') {
      const r = manager.getRunner(match[1]);
      r.stop({ clearQueue: Boolean(body?.clearQueue), unclaim: true });
      return { success: true, account: r.getSnapshot() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/sync$/)) && upperMethod === 'POST') {
      const res = await manager.getRunner(match[1]).syncAlphasFromBrain();
      return { success: true, ...res };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/settings$/)) && upperMethod === 'PUT') {
      return { success: true, account: manager.updateAccountSettings(match[1], body || {}) };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/queue-expressions$/)) && upperMethod === 'POST') {
      const r = manager.getRunner(match[1]);
      const raw = body?.expressions;
      const list = Array.isArray(raw) ? raw : String(raw || '').split(/\r?\n/);
      const result = r.addRawExpressionsToQueue(list);
      return { success: true, ...result, account: r.getSnapshot() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/queue-clear$/)) && upperMethod === 'POST') {
      const r = manager.getRunner(match[1]);
      const removed = r.clearQueue(body?.unclaim !== false);
      return { success: true, removed, account: r.getSnapshot() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/memory\/clear$/)) && upperMethod === 'POST') {
      return { success: true, ...manager.clearAccountMemory(match[1]) };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/simulated-fields$/)) && upperMethod === 'GET') {
      const r = manager.getRunner(match[1]);
      return { success: true, fields: r.getSimulatedFieldSummary() };
    }
    if ((match = pathname.match(/^\/api\/accounts\/([^/]+)\/alphas\/([^/]+)\/check$/)) && upperMethod === 'POST') {
      const r = manager.getRunner(match[1]);
      return { success: true, ...(await r.checkAlphaById(match[2])) };
    }

    // Global controls
    if (pathname === '/api/start-all' && upperMethod === 'POST') {
      if (!(await checkOnline())) {
        throw makeHttpError(400, { success: false, error: 'Internet is OFF. Turn internet ON and tap Start All.' });
      }
      await requestBackgroundPermissions();
      return { success: true, results: await manager.startAll() };
    }
    if (pathname === '/api/pause-all' && upperMethod === 'POST') { manager.pauseAll(); return { success: true }; }
    if (pathname === '/api/resume-all' && upperMethod === 'POST') {
      if (!(await checkOnline())) {
        throw makeHttpError(400, { success: false, error: 'Internet is OFF. Turn internet ON and tap Start / Resume.' });
      }
      await requestBackgroundPermissions();
      manager.resumeAll();
      return { success: true };
    }
    if (pathname === '/api/stop-all' && upperMethod === 'POST') {
      manager.stopAll({ clearQueue: Boolean(body?.clearQueue), unclaim: true });
      return { success: true };
    }
    if (pathname === '/api/queue/clear-all' && upperMethod === 'POST') {
      return { success: true, removed: manager.clearAllQueues(body?.unclaim !== false) };
    }
    if (pathname === '/api/sync-all' && upperMethod === 'POST') {
      return { success: true, results: await manager.syncAllFromBrain() };
    }

    // History, Backup & Memory
    if (pathname === '/api/history' && upperMethod === 'GET') return manager.getCombinedHistory(q);
    if (pathname === '/api/promising' && upperMethod === 'GET') return manager.getCombinedPromising();
    if (pathname === '/api/backup/import' && upperMethod === 'POST') {
      return { success: true, restoredAccounts: manager.importBackup(body) };
    }
    if (pathname === '/api/memory/clear' && upperMethod === 'POST') {
      return { success: true, ...manager.clearAlphaMemory() };
    }

    // Explorer
    if (pathname === '/api/simulation-options' && upperMethod === 'GET') {
      const runner = manager.getAnyConnectedRunner(q.accountId);
      const options = await runner.client.getSimulationOptions();
      return { success: true, ...options };
    }
    if (pathname === '/api/categories' && upperMethod === 'GET') {
      const runner = manager.getAnyConnectedRunner(q.accountId);
      const cats = await runner.client.getCategories();
      return Array.isArray(cats) ? cats : (cats.results || []);
    }
    if (pathname === '/api/datasets' && upperMethod === 'GET') {
      const runner = manager.getAnyConnectedRunner(q.accountId);
      const eff = runner.getEffectiveSettings();
      return await runner.client.getDatasets(q.category || '', {
        region: q.region || eff.region,
        universe: q.universe || eff.universe,
        delay: q.delay !== undefined ? Number(q.delay) : eff.delay
      });
    }
    if (pathname === '/api/fields' && upperMethod === 'GET') {
      if (!q.dataset) throw makeHttpError(400, { error: 'dataset is required' });
      const runner = manager.getAnyConnectedRunner(q.accountId);
      const settings = runner.getEffectiveSettings();
      const targetLimit = Math.min(Math.max(Number(q.limit || 50), 1), 1000);
      const startOffset = Math.max(Number(q.offset || 0), 0);
      let offset = startOffset;
      const order = q.order || settings.fieldOrder || '-alphaCount';
      const search = q.search ? String(q.search).trim() : '';
      const all = [];
      let totalCount = 0;
      while (all.length < targetLimit) {
        const page = await runner.client.getDataFieldsPage(q.dataset, {
          region: q.region || settings.region,
          universe: q.universe || settings.universe,
          delay: q.delay !== undefined ? Number(q.delay) : settings.delay,
          order,
          search,
          limit: Math.min(50, targetLimit - all.length),
          offset
        });
        totalCount = Math.max(totalCount, Number(page.count || 0));
        const batch = page.results || [];
        if (batch.length === 0) break;
        all.push(...batch);
        offset += batch.length;
        if (batch.length < 50 || (totalCount > 0 && offset >= totalCount)) break;
      }
      if (q.withMeta === '1') {
        return { success: true, count: Math.max(totalCount, all.length + startOffset), offset: startOffset, fields: all };
      }
      return all;
    }
    if (pathname === '/api/queue/add-field' && upperMethod === 'POST') {
      const { fieldId, fieldType, datasetId, accountId } = body || {};
      if (!fieldId) throw makeHttpError(400, { error: 'fieldId is required' });
      const field = { id: fieldId.trim(), type: fieldType || 'MATRIX', dataset: { id: datasetId || 'custom' } };
      let totalAdded = 0;
      if (!accountId || accountId === 'ALL') {
        for (const r of manager.runners.values()) if (r.enabled) totalAdded += r.addFieldToQueue(field);
      } else {
        totalAdded = manager.getRunner(accountId).addFieldToQueue(field);
      }
      return { success: true, added: totalAdded };
    }

    // Settings, Schedule & Notifications
    if (pathname === '/api/settings' && upperMethod === 'POST') {
      manager.updateSettings(body || {});
      return { success: true, settings: manager.settings, notifications: manager.notifier.getConfigSummary() };
    }
    if (pathname === '/api/schedule' && upperMethod === 'GET') return { success: true, schedule: manager.schedule };
    if (pathname === '/api/schedule' && upperMethod === 'POST') {
      manager.setSchedule(body || {});
      return { success: true, schedule: manager.schedule };
    }
    if (pathname === '/api/schedule/cancel' && upperMethod === 'POST') {
      manager.cancelSchedule();
      manager.emit('status-update', manager.getGlobalSnapshot());
      return { success: true };
    }
    if (pathname === '/api/notifications/test' && upperMethod === 'POST') {
      if (body && Object.keys(body).length > 0) {
        manager.notifier.reloadConfig(body);
        manager.saveConfig();
      }
      return await manager.notifier.sendTestNotification();
    }

    throw makeHttpError(404, { error: `Unknown API route: ${upperMethod} ${pathname}` });
  }

  function subscribe(onStatus, onLog) {
    if (onStatus) statusListeners.add(onStatus);
    if (onLog) logListeners.add(onLog);
    return {
      close() {
        if (onStatus) statusListeners.delete(onStatus);
        if (onLog) logListeners.delete(onLog);
      }
    };
  }

  async function getDownloadPayload(kind) {
    await readyPromise;
    if (kind === 'backup') {
      return {
        filename: `wq_tablet_backup_${new Date().toISOString().split('T')[0]}.json`,
        mime: 'application/json',
        content: JSON.stringify(manager.exportBackup(), null, 2)
      };
    }
    if (kind === 'promising') {
      return {
        filename: 'promising_alphas_report.md',
        mime: 'text/markdown',
        content: manager.generatePromisingMarkdown()
      };
    }
    throw new Error('Unknown download type');
  }

  return { readyPromise, request, subscribe, getDownloadPayload };
}

if (typeof window !== 'undefined') {
  window.__WQ_BRIDGE__ = createTabletBridge();
}
