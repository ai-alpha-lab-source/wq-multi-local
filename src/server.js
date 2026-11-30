// Local Multi-Account WorldQuant Brain Agent Server
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MultiAccountManager } from './multi-account-manager.js';

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'wq_dash_session';
const validSessions = new Set();

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const ifaceList of Object.values(nets)) {
    for (const iface of ifaceList || []) {
      if (iface && iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }
  return urls;
}

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.resolve(process.cwd(), 'public')));

const manager = new MultiAccountManager();
const sseClients = new Set();

function isAuthorized(req) {
  if (!manager.hasDashboardPin()) return true;
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE];
  return Boolean(token && validSessions.has(token));
}

app.get('/api/auth/status', (req, res) => {
  const pinEnabled = manager.hasDashboardPin();
  const authenticated = isAuthorized(req);
  res.json({ pinEnabled, authenticated, locked: pinEnabled && !authenticated });
});

app.post('/api/auth/login', (req, res) => {
  const { pin } = req.body || {};
  if (!manager.verifyDashboardPin(pin)) {
    return res.status(401).json({ success: false, error: 'Incorrect PIN / password.' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  validSessions.add(token);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
  res.json({ success: true });
});

app.post('/api/auth/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies[SESSION_COOKIE]) validSessions.delete(cookies[SESSION_COOKIE]);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ success: true });
});

app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/auth/status') || req.path.startsWith('/auth/login') || req.path.startsWith('/auth/logout')) {
    return next();
  }
  if (!isAuthorized(req)) {
    return res.status(401).json({ success: false, authRequired: true, error: 'Dashboard PIN required.' });
  }
  next();
});

app.post('/api/auth/pin', (req, res) => {
  const { pin } = req.body || {};
  const enabled = manager.setDashboardPin(pin);
  if (!enabled) {
    validSessions.clear();
  } else {
    const token = crypto.randomBytes(24).toString('hex');
    validSessions.add(token);
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
  }
  res.json({ success: true, pinEnabled: enabled });
});

app.get('/api/network-info', (req, res) => {
  res.json({
    host: HOST,
    port: PORT,
    lanUrls: getLanUrls(PORT),
    pinEnabled: manager.hasDashboardPin()
  });
});

function broadcastEvent(eventType, data) {
  const payload = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000);

manager.on('log', (entry) => broadcastEvent('log', entry));
manager.on('status-update', (snapshot) => broadcastEvent('status', snapshot));
manager.on('alpha-completed', (alpha) => broadcastEvent('alpha', alpha));

app.get('/health', (req, res) => {
  const snap = manager.getGlobalSnapshot();
  res.json({
    status: 'ok',
    globalStatus: snap.globalStatus,
    totalAccounts: snap.totalAccounts,
    activeSlotsCount: snap.activeSlotsCount
  });
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  res.write('\n');
  sseClients.add(res);
  res.write(`event: status\ndata: ${JSON.stringify(manager.getGlobalSnapshot())}\n\n`);
  req.on('close', () => sseClients.delete(res));
});

app.get('/api/status', (req, res) => {
  res.json(manager.getGlobalSnapshot());
});

app.get('/api/logs', (req, res) => {
  res.json(manager.logs.slice(0, 200));
});

// ── Account Management (Up to 10 Accounts, No Hardcoded Credentials) ─────────
app.post('/api/accounts', (req, res) => {
  try {
    const account = manager.addAccount(req.body || {});
    res.status(201).json({ success: true, account });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.put('/api/accounts/:id', (req, res) => {
  try {
    const account = manager.updateAccount(req.params.id, req.body || {});
    res.json({ success: true, account });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.delete('/api/accounts/:id', (req, res) => {
  try {
    manager.deleteAccount(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(404).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/test', async (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    const result = await runner.testAuth();
    res.json(result);
  } catch (e) {
    res.status(404).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/start', async (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    await runner.start();
    res.json({ success: true, account: runner.getSnapshot() });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/pause', (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    runner.pause();
    res.json({ success: true, account: runner.getSnapshot() });
  } catch (e) {
    res.status(404).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/resume', (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    runner.resume();
    res.json({ success: true, account: runner.getSnapshot() });
  } catch (e) {
    res.status(404).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/stop', (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    runner.stop({ clearQueue: Boolean(req.body?.clearQueue), unclaim: true });
    res.json({ success: true, account: runner.getSnapshot() });
  } catch (e) {
    res.status(404).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/sync', async (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    const result = await runner.syncAlphasFromBrain();
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/accounts/:id/settings', (req, res) => {
  try {
    const account = manager.updateAccountSettings(req.params.id, req.body || {});
    res.json({ success: true, account });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/queue-expressions', (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    const raw = req.body?.expressions;
    const list = Array.isArray(raw)
      ? raw
      : String(raw || '').split(/\r?\n/);
    const result = runner.addRawExpressionsToQueue(list);
    res.json({ success: true, ...result, account: runner.getSnapshot() });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/queue-clear', (req, res) => {
  try {
    const runner = manager.getRunner(req.params.id);
    const removed = runner.clearQueue(req.body?.unclaim !== false);
    res.json({ success: true, removed, account: runner.getSnapshot() });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

// ── Simultaneous Global Controls ─────────────────────────────────────────────
app.post('/api/start-all', async (req, res) => {
  try {
    const results = await manager.startAll();
    res.json({ success: true, results });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.post('/api/pause-all', (req, res) => {
  manager.pauseAll();
  res.json({ success: true });
});

app.post('/api/resume-all', (req, res) => {
  manager.resumeAll();
  res.json({ success: true });
});

app.post('/api/stop-all', (req, res) => {
  const { clearQueue } = req.body || {};
  manager.stopAll({ clearQueue: Boolean(clearQueue), unclaim: true });
  res.json({ success: true });
});

app.post('/api/queue/clear-all', (req, res) => {
  const removed = manager.clearAllQueues(req.body?.unclaim !== false);
  res.json({ success: true, removed });
});

app.post('/api/sync-all', async (req, res) => {
  try {
    const results = await manager.syncAllFromBrain();
    res.json({ success: true, results });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── History, Promising, Reports & Backup ─────────────────────────────────────
app.get('/api/history', (req, res) => {
  res.json(manager.getCombinedHistory({
    accountId: req.query.accountId,
    filter: req.query.filter,
    grade: req.query.grade,
    search: req.query.search,
    limit: req.query.limit
  }));
});

app.get('/api/promising', (req, res) => {
  res.json(manager.getCombinedPromising());
});

app.get('/api/reports/promising', (req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename=promising_alphas_report.md');
  res.type('text/markdown').send(manager.generatePromisingMarkdown());
});

app.get('/api/backup/export', (req, res) => {
  const backup = manager.exportBackup();
  res.setHeader('Content-Disposition', `attachment; filename=wq_multi_backup_${new Date().toISOString().split('T')[0]}.json`);
  res.json(backup);
});

app.post('/api/backup/import', (req, res) => {
  try {
    const restored = manager.importBackup(req.body);
    res.json({ success: true, restoredAccounts: restored });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.post('/api/memory/clear', (req, res) => {
  try {
    const result = manager.clearAlphaMemory();
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/accounts/:id/memory/clear', (req, res) => {
  try {
    const result = manager.clearAccountMemory(req.params.id);
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(404).json({ success: false, error: e.message });
  }
});

// ── Explorer & Manual Queue ──────────────────────────────────────────────────
app.get('/api/categories', async (req, res) => {
  try {
    const runner = manager.getAnyConnectedRunner(req.query.accountId);
    const categories = await runner.client.getCategories();
    res.json(Array.isArray(categories) ? categories : (categories.results || []));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/datasets', async (req, res) => {
  try {
    const runner = manager.getAnyConnectedRunner(req.query.accountId);
    const settings = runner.getEffectiveSettings();
    const datasets = await runner.client.getDatasets(req.query.category, settings);
    res.json(datasets);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/fields', async (req, res) => {
  try {
    if (!req.query.dataset) return res.status(400).json({ error: 'dataset is required' });
    const runner = manager.getAnyConnectedRunner(req.query.accountId);
    const settings = runner.getEffectiveSettings();
    const fields = await runner.client.getDataFields(req.query.dataset, {
      region: settings.region,
      universe: settings.universe,
      delay: settings.delay,
      order: req.query.order || '-alphaCount',
      limit: Number(req.query.limit || 30)
    });
    res.json(fields);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/queue/add-field', (req, res) => {
  try {
    const { fieldId, fieldType, datasetId, accountId } = req.body || {};
    if (!fieldId) return res.status(400).json({ error: 'fieldId is required' });

    const field = {
      id: fieldId.trim(),
      type: fieldType || 'MATRIX',
      dataset: { id: datasetId || 'custom' }
    };

    let totalAdded = 0;
    if (!accountId || accountId === 'ALL') {
      for (const r of manager.runners.values()) {
        if (r.enabled) totalAdded += r.addFieldToQueue(field);
      }
    } else {
      const runner = manager.getRunner(accountId);
      totalAdded = runner.addFieldToQueue(field);
    }
    res.json({ success: true, added: totalAdded });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

// ── Settings, Schedule & Notifications ───────────────────────────────────────
app.post('/api/settings', (req, res) => {
  try {
    manager.updateSettings(req.body || {});
    res.json({ success: true, settings: manager.settings, notifications: manager.notifier.getConfigSummary() });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

app.get('/api/schedule', (req, res) => {
  res.json({ success: true, schedule: manager.schedule });
});

app.post('/api/schedule', (req, res) => {
  manager.setSchedule(req.body || {});
  res.json({ success: true, schedule: manager.schedule });
});

app.post('/api/schedule/cancel', (req, res) => {
  manager.cancelSchedule();
  manager.emit('status-update', manager.getGlobalSnapshot());
  res.json({ success: true });
});

app.post('/api/notifications/test', async (req, res) => {
  try {
    if (req.body && Object.keys(req.body).length > 0) {
      manager.notifier.reloadConfig(req.body);
      manager.saveConfig();
    }
    const result = await manager.notifier.sendTestNotification();
    res.json(result);
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

app.listen(PORT, HOST, () => {
  const lanUrls = getLanUrls(PORT);
  console.log('==========================================================');
  console.log(' WorldQuant Brain Multi-Account Local Agent (Classic Mode)');
  console.log(` Local URL : http://localhost:${PORT}`);
  for (const u of lanUrls) {
    console.log(` Tablet URL: ${u}`);
  }
  console.log('==========================================================');
});

