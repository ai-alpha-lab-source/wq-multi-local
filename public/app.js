const MATRIX_OPS = [
  { id: 'ts_rank', label: 'ts_rank' },
  { id: 'ts_zscore', label: 'ts_zscore' },
  { id: 'ts_delta', label: 'ts_delta' },
  { id: 'ts_mean', label: 'ts_mean' },
  { id: 'ts_decay_linear', label: 'ts_decay_linear' },
  { id: 'ts_av_diff', label: 'ts_av_diff' },
  { id: 'ts_backfill', label: 'ts_backfill' }
];

const DEFAULT_CATEGORIES = [
  { id: 'analyst', name: 'Analyst' },
  { id: 'fundamental', name: 'Fundamental' },
  { id: 'model', name: 'Model' },
  { id: 'sentiment', name: 'Sentiment' },
  { id: 'news', name: 'News' },
  { id: 'pv', name: 'Price Volume (pv)' },
  { id: 'socialmedia', name: 'Social Media' },
  { id: 'macro', name: 'Macro' },
  { id: 'option', name: 'Option' },
  { id: 'earnings', name: 'Earnings' },
  { id: 'shortinterest', name: 'Short Interest' },
  { id: 'insiders', name: 'Insiders' },
  { id: 'institutions', name: 'Institutions' },
  { id: 'imbalance', name: 'Imbalance' },
  { id: 'relationship', name: 'Relationship' },
  { id: 'other', name: 'Other' }
];

let knownCategories = [...DEFAULT_CATEGORIES];

const DEFAULT_REGION_META = {
  USA: { universes: ['TOP3000', 'TOP1000', 'TOP500', 'TOP200', 'ILLIQUID_MINVOL1M'], delays: [1, 0], neutralizations: ['SUBINDUSTRY', 'INDUSTRY', 'SECTOR', 'MARKET', 'NONE'] },
  EUR: { universes: ['TOP2500', 'TOP1200', 'TOP800', 'TOP400', 'ILLIQUID_MINVOL1M'], delays: [1, 0], neutralizations: ['SUBINDUSTRY', 'INDUSTRY', 'SECTOR', 'MARKET', 'NONE'] },
  ASI: { universes: ['MINVOL1M', 'ILLIQUID_MINVOL1M'], delays: [1, 0], neutralizations: ['SUBINDUSTRY', 'INDUSTRY', 'SECTOR', 'MARKET', 'NONE'] },
  CHN: { universes: ['TOP2000U'], delays: [1, 0], neutralizations: ['SUBINDUSTRY', 'INDUSTRY', 'SECTOR', 'MARKET', 'NONE'] },
  GLB: { universes: ['TOP3000', 'MINVOL1M'], delays: [1, 0], neutralizations: ['SUBINDUSTRY', 'INDUSTRY', 'SECTOR', 'MARKET', 'NONE'] }
};
let regionOptionsMeta = { ...DEFAULT_REGION_META };
let syncedSimOptionsForAccount = null;

function applyRegionUniverseOptions(regionSelectId, universeSelectId, preferredUniverse = null, neutSelectId = null, preferredNeut = null) {
  const regEl = document.getElementById(regionSelectId);
  const uniEl = document.getElementById(universeSelectId);
  if (!regEl || !uniEl) return;

  const regIds = Object.keys(regionOptionsMeta);
  const currentReg = regEl.value || regIds[0] || 'USA';
  if (regIds.length > 0) {
    regEl.innerHTML = regIds.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    regEl.value = regIds.includes(currentReg) ? currentReg : regIds[0];
  }

  const meta = regionOptionsMeta[regEl.value] || DEFAULT_REGION_META[regEl.value] || DEFAULT_REGION_META.USA;
  const universes = (meta.universes && meta.universes.length > 0) ? meta.universes : ['TOP3000'];
  const currentUni = preferredUniverse || uniEl.value;
  uniEl.innerHTML = universes.map(u => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('');
  uniEl.value = universes.includes(currentUni) ? currentUni : universes[0];

  if (neutSelectId) {
    const neutEl = document.getElementById(neutSelectId);
    const neuts = (meta.neutralizations && meta.neutralizations.length > 0) ? meta.neutralizations : DEFAULT_REGION_META.USA.neutralizations;
    const curN = preferredNeut || neutEl?.value;
    if (neutEl) {
      neutEl.innerHTML = neuts.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
      neutEl.value = neuts.includes(curN) ? curN : neuts[0];
    }
  }
}

async function syncLiveSimulationOptions(accountId) {
  if (!accountId || syncedSimOptionsForAccount === accountId) return;
  syncedSimOptionsForAccount = accountId;
  try {
    const res = await api(`/api/simulation-options?accountId=${encodeURIComponent(accountId)}`);
    if (res?.rawAvailable && res.regions && Object.keys(res.regions).length > 0) {
      regionOptionsMeta = { ...DEFAULT_REGION_META, ...res.regions };
      applyRegionUniverseOptions('wsRegion', 'wsUniverse', null, 'wsNeutralization', null);
      applyRegionUniverseOptions('setRegion', 'setUniverse', null, 'setNeutralization', null);
    }
  } catch {
    // fallback silently to DEFAULT_REGION_META
  }
}

let currentState = null;
let allLogs = [];
let selectedAccountId = null;
let wsSettingsDirtyAccountId = null;
let activeWsTab = 'settings'; // 'settings' | 'studio' | 'queue' | 'logs'
let draftSelectedFieldsByDataset = {};
let draftSelectedFieldTypes = {};

async function api(url, method = 'GET', body = null) {
  if (window.__WQ_BRIDGE__) {
    try {
      return await window.__WQ_BRIDGE__.request(url, method, body);
    } catch (err) {
      if (err.status === 401 && err.payload?.authRequired) {
        showPinLockModal();
      }
      if (err.status === 403 && err.payload?.accessRequired && err.payload?.access) {
        renderAccessState(err.payload.access);
      }
      throw err;
    }
  }

  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`HTTP ${res.status} (Server returned non-JSON — if you just updated code, restart the Node server): ${text.slice(0, 120)}`);
  }
  if (!res.ok) {
    if (res.status === 401 && data.authRequired) {
      showPinLockModal();
    }
    if (res.status === 403 && data.accessRequired && data.access) {
      renderAccessState(data.access);
    }
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// ── Tabs ─────────────────────────────────────────────────────────────────────
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    if (btn.dataset.tab === 'history') loadHistory();
  });
});

// ── Render Global State ──────────────────────────────────────────────────────
function applySingleAccountModeLayout(state) {
  const isSingle = state.maxAccounts === 1;
  const setHidden = (id, hide) => document.getElementById(id)?.classList.toggle('hidden', Boolean(hide));

  const titleEl = document.getElementById('appMainTitle');
  const subEl = document.getElementById('appSubtitle');
  if (titleEl) titleEl.textContent = isSingle ? 'WQ Personal Alpha Agent' : 'WorldQuant Brain Multi-Account Agent';
  if (subEl) {
    subEl.textContent = isSingle
      ? 'Single-Account Engine • Up to 3 Concurrent Slots'
      : 'Local Simultaneous Classic Engine • Up to 10 Accounts (30 Concurrent Slots)';
  }

  // Topbar: hide multi-account "Start All / Pause All / Stop All / Sync All" & global pill in 1-account mode
  setHidden('globalStatusPill', isSingle);
  setHidden('btnStartAll', isSingle);
  setHidden('btnPauseAll', isSingle);
  setHidden('btnResumeAll', isSingle);
  setHidden('btnStopAll', isSingle);
  setHidden('btnSyncAll', isSingle);

  // Top KPI cards: hide global grid completely in single-account tablet mode (Hero Card & Workspace show clean KPIs)
  setHidden('mainKpiGrid', isSingle);
  setHidden('kpiCardAccounts', isSingle);
  setHidden('kpiCardSlots', isSingle);
  setHidden('kpiCardQueue', isSingle);

  // Navigation tabs
  const accTab = document.querySelector('.tab-btn[data-tab="accounts"]');
  if (accTab) accTab.textContent = isSingle ? 'Account' : 'Accounts & Live Slots';
  const setTab = document.querySelector('.tab-btn[data-tab="settings"]');
  if (setTab) setTab.textContent = isSingle ? 'Alerts & Updates' : 'Classic Settings & Alerts';
  document.querySelector('.tab-btn[data-tab="explorer"]')?.classList.toggle('hidden', isSingle);
  document.querySelector('.tab-btn[data-tab="logs"]')?.classList.toggle('hidden', isSingle);

  // Overview headings & buttons
  const headingEl = document.getElementById('accountsHeading');
  if (headingEl) {
    headingEl.innerHTML = isSingle
      ? 'My Brain Account'
      : `Configured Accounts (<span id="accountCountLabel">${state.totalAccounts}</span>/<span id="maxAccountsLabel">${state.maxAccounts}</span>)`;
  }
  const subTxt = document.getElementById('accountsSubtext');
  if (subTxt) {
    if (isSingle) {
      subTxt.classList.toggle('hidden', state.totalAccounts >= 1);
      subTxt.innerHTML = 'Connect your WorldQuant Brain account below to start simulating.';
    } else {
      subTxt.classList.remove('hidden');
      subTxt.innerHTML = 'Click any account card or <strong>Open Dashboard</strong> to customize its own settings &amp; expressions. Credentials stay local in <code>data/accounts.json</code>.';
    }
  }
  setHidden('btnClearQueues', isSingle);
  const addBtn = document.getElementById('btnOpenAddAccount');
  if (addBtn) {
    addBtn.textContent = isSingle ? '+ Connect Account' : '+ Add Account';
    addBtn.classList.toggle('hidden', isSingle && state.totalAccounts >= 1);
  }
  setHidden('accountsSlotsDivider', isSingle);
  setHidden('accountsSlotsHeader', isSingle);
  setHidden('liveSlotsContainer', isSingle);

  // Inside Account Workspace: single-account sub-tabs vs multi-account classic layout
  const backBtn = document.getElementById('btnBackToAccounts');
  if (backBtn) {
    backBtn.classList.remove('hidden');
    backBtn.textContent = isSingle ? '← Account Home' : '← All Accounts';
  }
  setHidden('wsAccountSwitcher', isSingle);
  setHidden('wsAccountTitle', !isSingle);
  setHidden('wsModeBadge', isSingle);
  setHidden('wsUseCustomWrap', isSingle);
  setHidden('btnWsCopyGlobal', isSingle);
  setHidden('btnWsResetGlobal', isSingle);
  setHidden('wsSubTabs', !isSingle);
  setHidden('wsScopeSummaryCard', !isSingle);
  setHidden('wsManualDataPickerWrap', isSingle);
  setHidden('wsAccountMaintCard', !isSingle);
  setHidden('explorerAccountSelect', isSingle);
  setHidden('manualTargetAccount', isSingle);
  setHidden('logAccountFilter', isSingle);
  setHidden('historyAccountFilter', isSingle);
  setHidden('globalClassicSettingsCard', isSingle);
  setHidden('sharedMemoryWrap', isSingle);
  setHidden('accEnabledWrap', isSingle);

  const logsHeading = document.getElementById('logsPanelHeading');
  if (logsHeading) logsHeading.textContent = isSingle ? 'Account Live Logs' : 'Live Multi-Account Logs';

  const explorerInner = document.getElementById('explorerPanelInner');
  const explorerTarget = document.getElementById('tab-explorer');
  if (explorerInner && explorerTarget && explorerInner.parentElement !== explorerTarget) {
    explorerInner.classList.remove('card');
    explorerInner.style.marginTop = '';
    delete explorerInner.dataset.wsStyled;
    explorerTarget.appendChild(explorerInner);
  }

  const logsInner = document.getElementById('logsPanelInner');
  const logsTarget = document.getElementById(isSingle ? 'wsLogsMount' : 'tab-logs');
  if (logsInner && logsTarget && logsInner.parentElement !== logsTarget) {
    if (isSingle && !logsInner.dataset.wsStyled) {
      logsInner.classList.add('card');
      logsInner.style.marginTop = '0';
      logsInner.dataset.wsStyled = '1';
    } else if (!isSingle && logsInner.dataset.wsStyled) {
      logsInner.classList.remove('card');
      logsInner.style.marginTop = '';
      delete logsInner.dataset.wsStyled;
    }
    logsTarget.appendChild(logsInner);
  }

  applyWsSubTabLayout(isSingle);
}

function applyWsSubTabLayout(isSingle) {
  const gridWrap = document.getElementById('wsGridWrap');
  const settingsForm = document.getElementById('wsSettingsForm');
  const queuePanel = document.getElementById('wsPanelQueue');
  const studioPanel = document.getElementById('wsPanelStudio');
  const logsPanel = document.getElementById('wsPanelLogs');

  if (!isSingle) {
    gridWrap?.classList.remove('ws-single-stack', 'hidden');
    settingsForm?.classList.remove('hidden');
    queuePanel?.classList.remove('hidden');
    studioPanel?.classList.add('hidden');
    logsPanel?.classList.add('hidden');
    return;
  }

  gridWrap?.classList.add('ws-single-stack');
  const showGrid = activeWsTab === 'settings' || activeWsTab === 'queue';
  gridWrap?.classList.toggle('hidden', !showGrid);
  settingsForm?.classList.toggle('hidden', activeWsTab !== 'settings');
  queuePanel?.classList.toggle('hidden', activeWsTab !== 'queue');
  studioPanel?.classList.toggle('hidden', activeWsTab !== 'studio');
  logsPanel?.classList.toggle('hidden', activeWsTab !== 'logs');

  document.querySelectorAll('#wsSubTabs .ws-subtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.wsTab === activeWsTab);
  });
}

function renderState(state) {
  currentState = state;
  const isSingle = state.maxAccounts === 1;
  applySingleAccountModeLayout(state);

  const pill = document.getElementById('globalStatusPill');
  pill.textContent = state.globalStatus;
  pill.className = `status-pill ${state.globalStatus.toLowerCase()}`;

  const isRunning = state.globalStatus === 'RUNNING';
  const isPaused = state.globalStatus === 'PAUSED';
  const hasAccounts = state.enabledAccounts > 0;

  document.getElementById('btnStartAll').disabled = isRunning || isPaused || !hasAccounts;
  document.getElementById('btnPauseAll').disabled = !isRunning;
  document.getElementById('btnResumeAll').style.display = isPaused ? 'inline-flex' : 'none';
  document.getElementById('btnStopAll').disabled = state.globalStatus === 'STOPPED';

  document.getElementById('kpiAccounts').textContent = `${state.runningAccounts} / ${state.totalAccounts}`;
  document.getElementById('kpiSlots').textContent = `${state.activeSlotsCount} / ${state.maxTotalSlots}`;
  document.getElementById('kpiQueue').textContent = state.queueLength;
  document.getElementById('kpiTodaySimulated').textContent = state.todaySimulated ?? 0;
  document.getElementById('kpiTodaySub').textContent = `Today passed: ${state.todayPassed ?? 0}`;
  document.getElementById('kpiSimulated').textContent = state.totalSimulated;
  document.getElementById('kpiPromising').textContent = state.totalPromising;
  document.getElementById('kpiPassed').textContent = state.totalPassed;
  document.getElementById('kpiMemory').textContent = state.totalMemoryCount ?? state.globalMemoryCount ?? 0;
  const memSub = document.getElementById('kpiMemorySub');
  if (memSub) {
    memSub.textContent = isSingle
      ? 'Stored on this tablet'
      : (state.settings?.sharedMemory ? 'Global shared across IDs' : 'Per-account separate');
  }
  const memLbl = document.getElementById('memoryCountLabel');
  if (memLbl) memLbl.textContent = state.totalMemoryCount ?? state.globalMemoryCount ?? 0;
  const lockBtn = document.getElementById('btnLockDashboard');
  if (lockBtn) lockBtn.classList.toggle('hidden', !state.pinEnabled);
  const pinLbl = document.getElementById('pinStatusLabel');
  if (pinLbl) pinLbl.textContent = state.pinEnabled ? '(Active — Protected)' : '(Not set)';
  if (state.ota) renderOtaState(state.ota);
  if (state.access) renderAccessState(state.access);
  const accCountLbl = document.getElementById('accountCountLabel');
  if (accCountLbl) accCountLbl.textContent = state.totalAccounts;
  document.getElementById('btnOpenAddAccount').disabled = state.totalAccounts >= state.maxAccounts;

  renderAccounts(state.accounts);
  if (!isSingle) renderLiveSlots(state.activeSlots);
  syncAccountDropdowns(state.accounts);
  renderScheduleBanner(state.schedule);

  const targetForSync = selectedAccountId || (isSingle ? state.accounts?.[0]?.id : null);
  if (targetForSync) {
    const selAcc = state.accounts?.find(a => a.id === targetForSync);
    if (selAcc?.authenticated) syncLiveSimulationOptions(selAcc.id);
  }
  renderAccountWorkspaceLive(state);
}

function formatAccountModeBadge(acc) {
  const eff = acc.effectiveSettings || {};
  const cats = Array.isArray(eff.categories) && eff.categories.length > 0
    ? eff.categories.join(', ')
    : 'All Categories';
  if (acc.useCustomSettings) {
    return `<span class="mode-badge custom">Custom: ${escapeHtml(eff.region || 'USA')} • ${escapeHtml(eff.universe || 'TOP3000')} • d${eff.delay ?? 1} • ${escapeHtml(cats)}</span>`;
  }
  return `<span class="mode-badge">Global: ${escapeHtml(eff.region || 'USA')} • ${escapeHtml(eff.universe || 'TOP3000')} • d${eff.delay ?? 1}</span>`;
}

function renderAccounts(accounts) {
  const grid = document.getElementById('accountsGrid');
  const isSingle = currentState?.maxAccounts === 1;
  if (!accounts || accounts.length === 0) {
    const emptyMsg = isSingle
      ? 'No account connected yet. Tap <strong>+ Connect Account</strong> to log in with your WorldQuant Brain account.'
      : 'No accounts added yet. Click <strong>+ Add Account</strong> to add up to 10 WorldQuant Brain accounts.';
    grid.innerHTML = `<div class="empty-state" style="grid-column: 1/-1;">${emptyMsg}</div>`;
    return;
  }

  if (isSingle && accounts.length === 1) {
    const acc = accounts[0];
    const isRunning = acc.status === 'RUNNING';
    const isPaused = acc.status === 'PAUSED';
    grid.innerHTML = `
      <div class="hero-acc-card" style="grid-column: 1/-1;">
        <div class="hero-acc-head">
          <div class="acc-clickable" onclick="openAccountWorkspace('${acc.id}')" title="Open Account Dashboard">
            <div class="hero-acc-title">${escapeHtml(acc.label)}</div>
            <div class="hero-acc-email">${escapeHtml(acc.email)}</div>
          </div>
          <span class="status-pill ${acc.status.toLowerCase()}">${acc.status}</span>
        </div>

        <div class="hero-kpi-row">
          <div class="hero-kpi-box">
            <span class="hero-kpi-val">${acc.todaySimulated ?? 0}</span>
            <span class="hero-kpi-lbl">Today Sims</span>
          </div>
          <div class="hero-kpi-box">
            <span class="hero-kpi-val" style="color:var(--green);">${acc.todayPassed ?? 0}</span>
            <span class="hero-kpi-lbl">Today Passed</span>
          </div>
          <div class="hero-kpi-box">
            <span class="hero-kpi-val" style="color:#93c5fd;">${(acc.dedupCount || 0).toLocaleString()}</span>
            <span class="hero-kpi-lbl">Account Memory</span>
          </div>
        </div>

        ${(isRunning || isPaused || acc.queueLength > 0) ? `
          <div class="hero-live-line">
            <span>⚡ Active Slots: <strong>${acc.activeSlotsCount}/${acc.maxConcurrent}</strong></span>
            <span>Queue: <strong>${acc.queueLength}</strong></span>
            <span>All-Time Passed: <strong>${acc.totalPassed}</strong></span>
          </div>
        ` : ''}

        ${acc.lastError ? `<div class="acc-err">${escapeHtml(acc.lastError)}</div>` : ''}

        <div class="hero-cta-row">
          <button type="button" class="btn btn-primary hero-cta-main" onclick="openAccountWorkspace('${acc.id}')">🚀 Open Dashboard →</button>
          ${isRunning
            ? `<button type="button" class="btn btn-warn" onclick="accAction('${acc.id}','pause')">⏸ Pause</button>
               <button type="button" class="btn btn-danger" onclick="accAction('${acc.id}','stop')">⏹ Stop</button>`
            : isPaused
              ? `<button type="button" class="btn btn-primary" onclick="accAction('${acc.id}','resume')">▶ Resume</button>
                 <button type="button" class="btn btn-danger" onclick="accAction('${acc.id}','stop')">⏹ Stop</button>`
              : `<button type="button" class="btn btn-secondary" onclick="accAction('${acc.id}','start')" ${!acc.enabled ? 'disabled' : ''}>▶ Start</button>`
          }
          <button type="button" class="btn btn-secondary" onclick="accAction('${acc.id}','sync')">🔄 Sync</button>
        </div>
      </div>
    `;
    return;
  }

  grid.innerHTML = accounts.map(acc => `
    <div class="account-card ${acc.enabled ? '' : 'disabled'}">
      <div class="acc-head">
        <div>
          <div class="acc-title acc-clickable" onclick="openAccountWorkspace('${acc.id}')" title="Open ${escapeHtml(acc.label)} Dashboard">${escapeHtml(acc.label)} →</div>
          <div class="acc-email">${escapeHtml(acc.email)} • ${acc.maxConcurrent} slots • Memory: ${acc.dedupCount || 0}</div>
        </div>
        <span class="status-pill ${acc.status.toLowerCase()}">${acc.status}</span>
      </div>
      <div>${formatAccountModeBadge(acc)}</div>
      ${acc.lastError ? `<div class="acc-err">${escapeHtml(acc.lastError)}</div>` : ''}
      <div class="acc-stats">
        <div><span class="acc-stat-val">${acc.activeSlotsCount}/${acc.maxConcurrent}</span><span class="acc-stat-lbl">Slots</span></div>
        <div><span class="acc-stat-val">${acc.queueLength}</span><span class="acc-stat-lbl">Queue</span></div>
        <div><span class="acc-stat-val">${acc.todaySimulated ?? 0}</span><span class="acc-stat-lbl">Today</span></div>
        <div><span class="acc-stat-val">${acc.totalSimulated}</span><span class="acc-stat-lbl">Total</span></div>
        <div><span class="acc-stat-val" style="color:var(--green)">${acc.totalPassed}</span><span class="acc-stat-lbl">Passed</span></div>
      </div>
      <div class="acc-actions">
        <button class="btn btn-primary btn-sm" onclick="openAccountWorkspace('${acc.id}')">📊 Open Dashboard</button>
        ${acc.status === 'RUNNING'
      ? `<button class="btn btn-warn btn-sm" onclick="accAction('${acc.id}','pause')">Pause</button>
             <button class="btn btn-danger btn-sm" onclick="accAction('${acc.id}','stop')">Stop</button>`
      : acc.status === 'PAUSED'
        ? `<button class="btn btn-primary btn-sm" onclick="accAction('${acc.id}','resume')">Resume</button>
             <button class="btn btn-danger btn-sm" onclick="accAction('${acc.id}','stop')">Stop</button>`
        : `<button class="btn btn-secondary btn-sm" onclick="accAction('${acc.id}','start')" ${!acc.enabled ? 'disabled' : ''}>▶ Start</button>`
    }
        <button class="btn btn-secondary btn-sm" onclick="accAction('${acc.id}','test')">Test</button>
        <button class="btn btn-secondary btn-sm" onclick="accAction('${acc.id}','sync')">Sync</button>
        <button class="btn btn-secondary btn-sm" onclick="openEditAccount('${acc.id}')">Edit</button>
        <button class="btn btn-danger btn-sm" onclick="deleteAccount('${acc.id}')">✕</button>
      </div>
    </div>
  `).join('');
}

function renderSlotsInto(container, slots, emptyMsg = 'No simulations currently running.') {
  if (!slots || slots.length === 0) {
    container.innerHTML = `<div class="empty-state" style="grid-column: 1/-1;">${emptyMsg}</div>`;
    return;
  }
  container.innerHTML = slots.map(s => `
    <div class="slot-card">
      <div class="slot-top">
        <strong>${escapeHtml(s.accountLabel)} • Slot ${s.slotIndex + 1}</strong>
        <span>${s.progress || 0}%</span>
      </div>
      <div class="slot-code">${escapeHtml(s.code)}</div>
      <div class="progress-bar"><div class="progress-fill" style="width:${s.progress || 5}%"></div></div>
    </div>
  `).join('');
}

function renderLiveSlots(slots) {
  renderSlotsInto(document.getElementById('liveSlotsContainer'), slots);
}

function syncAccountDropdowns(accounts) {
  const selects = [
    { el: document.getElementById('historyAccountFilter'), includeAll: true },
    { el: document.getElementById('logAccountFilter'), includeAll: true },
    { el: document.getElementById('manualTargetAccount'), includeAll: true },
    { el: document.getElementById('explorerAccountSelect'), includeAll: false },
    { el: document.getElementById('wsAccountSwitcher'), includeAll: false }
  ];
  for (const { el, includeAll } of selects) {
    if (!el) continue;
    const prev = el.value;
    const opts = includeAll ? [`<option value="ALL">All Accounts</option>`] : [];
    for (const a of accounts) {
      opts.push(`<option value="${a.id}">${escapeHtml(a.label)} (${escapeHtml(a.email)})</option>`);
    }
    el.innerHTML = opts.join('');
    if (el.id === 'wsAccountSwitcher' && selectedAccountId && Array.from(el.options).some(o => o.value === selectedAccountId)) {
      el.value = selectedAccountId;
    } else if (prev && Array.from(el.options).some(o => o.value === prev)) {
      el.value = prev;
    }
  }
}

// ── Account Actions & Modal ──────────────────────────────────────────────────
window.accAction = async (id, action) => {
  try {
    const res = await api(`/api/accounts/${id}/${action}`, 'POST');
    if (action === 'test' && res.success) {
      syncedSimOptionsForAccount = null;
      syncLiveSimulationOptions(id);
      alert(`Login OK! Connected as ${res.user?.id || 'User'}`);
    } else if (action === 'sync') {
      syncedSimOptionsForAccount = null;
      syncLiveSimulationOptions(id);
      alert(`Sync complete!\nFetched from Brain: ${res.totalFetched ?? 0}\nNew added to history: ${res.newAdded ?? 0}\nNew added to memory: ${res.newlyMemorized ?? 0}`);
      if (selectedAccountId === id) loadWsHistory(id);
    } else if (action === 'start') {
      syncLiveSimulationOptions(id);
    }
  } catch (e) {
    alert(`Action failed: ${e.message}`);
  }
};

window.deleteAccount = async (id) => {
  if (!confirm('Remove this account from local configuration?')) return;
  try {
    await api(`/api/accounts/${id}`, 'DELETE');
  } catch (e) {
    alert(e.message);
  }
};

window.openEditAccount = (id) => {
  const acc = currentState?.accounts?.find(a => a.id === id);
  if (!acc) return;
  document.getElementById('modalTitle').textContent = currentState?.maxAccounts === 1 ? 'Edit Account' : 'Edit WorldQuant Account';
  document.getElementById('accEditId').value = acc.id;
  document.getElementById('accLabel').value = acc.label;
  document.getElementById('accEmail').value = acc.email;
  document.getElementById('accPassword').value = '';
  document.getElementById('accPassword').required = false;
  document.getElementById('accPassHint').textContent = '(leave blank to keep existing)';
  document.getElementById('accMaxConcurrent').value = acc.maxConcurrent;
  document.getElementById('accEnabled').checked = acc.enabled;
  document.getElementById('accountModal').classList.remove('hidden');
};

document.getElementById('btnOpenAddAccount').addEventListener('click', () => {
  document.getElementById('modalTitle').textContent = currentState?.maxAccounts === 1 ? 'Connect WorldQuant Account' : 'Add WorldQuant Account';
  document.getElementById('accEditId').value = '';
  document.getElementById('accLabel').value = '';
  document.getElementById('accEmail').value = '';
  document.getElementById('accPassword').value = '';
  document.getElementById('accPassword').required = true;
  document.getElementById('accPassHint').textContent = '';
  document.getElementById('accMaxConcurrent').value = '3';
  document.getElementById('accEnabled').checked = true;
  document.getElementById('accountModal').classList.remove('hidden');
});

document.getElementById('btnCloseModal').addEventListener('click', () => {
  document.getElementById('accountModal').classList.add('hidden');
});

document.getElementById('accountForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const editId = document.getElementById('accEditId').value;
  const payload = {
    label: document.getElementById('accLabel').value,
    email: document.getElementById('accEmail').value,
    maxConcurrent: Number(document.getElementById('accMaxConcurrent').value),
    enabled: document.getElementById('accEnabled').checked
  };
  const pass = document.getElementById('accPassword').value;
  if (pass) payload.password = pass;

  try {
    if (editId) await api(`/api/accounts/${editId}`, 'PUT', payload);
    else await api('/api/accounts', 'POST', payload);
    document.getElementById('accountModal').classList.add('hidden');
  } catch (err) {
    alert(err.message);
  }
});

// ── Global Controls ──────────────────────────────────────────────────────────
document.getElementById('btnStartAll').addEventListener('click', async () => {
  try { await api('/api/start-all', 'POST'); } catch (e) { alert(e.message); }
});
document.getElementById('btnPauseAll').addEventListener('click', () => api('/api/pause-all', 'POST'));
document.getElementById('btnResumeAll').addEventListener('click', () => api('/api/resume-all', 'POST'));
document.getElementById('btnStopAll').addEventListener('click', () => api('/api/stop-all', 'POST'));
document.getElementById('btnClearQueues').addEventListener('click', () => api('/api/queue/clear-all', 'POST'));
document.getElementById('btnSyncAll').addEventListener('click', async () => {
  const btn = document.getElementById('btnSyncAll');
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Syncing...';
  try {
    const res = await api('/api/sync-all', 'POST');
    const summary = (res.results || []).map(r =>
      r.success
        ? `• ${r.label}: ${r.totalFetched ?? 0} Brain alphas (${r.newAdded ?? 0} new history, ${r.newlyMemorized ?? 0} new memory)`
        : `• ${r.label}: FAILED (${r.error})`
    ).join('\n');
    alert(summary ? `Sync All Complete:\n\n${summary}` : 'No enabled accounts to sync.');
    if (selectedAccountId) loadWsHistory(selectedAccountId);
  } catch (e) {
    alert(`Sync All failed: ${e.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

// ── History & Alpha Grade Inspection ─────────────────────────────────────────
function formatAlphaGradeBadge(grade) {
  if (!grade) return `<span class="muted">-</span>`;
  const g = String(grade).trim().toUpperCase();
  const map = {
    SPECTACULAR: { cls: 'grade-spectacular', icon: '👑' },
    EXCELLENT: { cls: 'grade-excellent', icon: '🌟' },
    GOOD: { cls: 'grade-good', icon: '✅' },
    AVERAGE: { cls: 'grade-average', icon: '🟡' },
    INFERIOR: { cls: 'grade-inferior', icon: '⬇' }
  };
  const cfg = map[g] || { cls: 'grade-average', icon: '🏷' };
  return `<span class="grade-badge ${cfg.cls}">${cfg.icon} ${escapeHtml(g)}</span>`;
}

function renderHistoryGradeSummary(rows) {
  const bar = document.getElementById('historyGradeSummary');
  if (!bar) return;
  const counts = { SPECTACULAR: 0, EXCELLENT: 0, GOOD: 0, AVERAGE: 0, INFERIOR: 0, OTHER: 0 };
  let totalWithGrade = 0;
  for (const r of rows || []) {
    if (!r.grade) continue;
    totalWithGrade++;
    const g = String(r.grade).trim().toUpperCase();
    if (counts[g] !== undefined) counts[g]++;
    else counts.OTHER++;
  }
  if (!rows || rows.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <span class="grade-badge grade-spectacular">👑 Spectacular: ${counts.SPECTACULAR}</span>
    <span class="grade-badge grade-excellent">🌟 Excellent: ${counts.EXCELLENT}</span>
    <span class="grade-badge grade-good">✅ Good: ${counts.GOOD}</span>
    <span class="grade-badge grade-average">🟡 Average: ${counts.AVERAGE}</span>
    ${counts.INFERIOR > 0 ? `<span class="grade-badge grade-inferior">⬇ Inferior: ${counts.INFERIOR}</span>` : ''}
    ${totalWithGrade === 0 ? `<span class="muted" style="align-self:center;">Tap "Check" on any row to fetch Brain Alpha Grade (Average / Good / Excellent / Spectacular)</span>` : ''}
  `;
}

window.checkAlphaFromHistory = async (accountId, alphaId, btnEl = null) => {
  if (!accountId || !alphaId) return alert('Alpha ID not available for submission check.');
  const prev = btnEl ? btnEl.textContent : '';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳...'; }
  try {
    const res = await api(`/api/accounts/${encodeURIComponent(accountId)}/alphas/${encodeURIComponent(alphaId)}/check`, 'POST');
    const gradeLabel = res.grade || 'Unrated (Not graded by Brain yet)';
    const clsText = Array.isArray(res.classifications) && res.classifications.length > 0
      ? `\nClassifications: ${res.classifications.join(', ')}`
      : '';
    const badChecks = (res.checks || []).filter(c => c.result !== 'PASS');
    const checksText = res.passed
      ? 'Submission Checks: ALL PASSED ✅'
      : (badChecks.length > 0
        ? 'Failed / Pending Checks:\n' + badChecks.map(c => `• ${c.name}: ${c.result}${c.value != null ? ` (${c.value} / limit ${c.limit})` : ''}`).join('\n')
        : 'Submission Checks: Completed');
    alert(
      `Alpha Submission Check (${alphaId})\n` +
      `Type / Grade: ${gradeLabel}${clsText}\n` +
      `Sharpe: ${res.sharpe ?? 'N/A'} | Fitness: ${res.fitness ?? 'N/A'} | Turnover: ${res.turnover != null ? (res.turnover * 100).toFixed(1) + '%' : 'N/A'}\n\n` +
      checksText
    );
    if (document.getElementById('tab-history')?.classList.contains('active')) loadHistory();
    if (selectedAccountId) loadWsHistory(selectedAccountId);
  } catch (e) {
    alert(`Check Submission failed: ${e.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = prev || '🔍 Check'; }
  }
};

async function loadHistory() {
  const accountId = document.getElementById('historyAccountFilter').value;
  const filter = document.getElementById('historyStatusFilter').value;
  const grade = document.getElementById('historyGradeFilter')?.value || 'ALL';
  const search = document.getElementById('historySearch').value;
  const rows = await api(`/api/history?accountId=${encodeURIComponent(accountId)}&filter=${encodeURIComponent(filter)}&grade=${encodeURIComponent(grade)}&search=${encodeURIComponent(search)}`);
  renderHistoryGradeSummary(rows);
  const tbody = document.getElementById('historyTableBody');
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" class="empty-state">No simulations match this filter.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const badge = r.passed
      ? `<span class="badge-pass">PASSED</span>`
      : (r.sharpe != null && r.sharpe > 1.0 ? `<span class="badge-promising">PROMISING</span>` : `<span class="badge-fail">DONE</span>`);
    const tvr = r.turnover != null ? `${(r.turnover * 100).toFixed(1)}%` : '-';
    const ret = r.returns != null ? `${(r.returns * 100).toFixed(1)}%` : '-';
    const checkBtn = r.id
      ? `<button type="button" class="btn btn-secondary btn-sm" onclick="checkAlphaFromHistory('${escapeHtml(r.accountId || '')}','${escapeHtml(r.id)}',this)">🔍 Check</button>`
      : '-';
    return `<tr>
      <td>${escapeHtml(r.accountLabel)}</td>
      <td>${badge}</td>
      <td>${formatAlphaGradeBadge(r.grade)}</td>
      <td>${r.sharpe != null ? Number(r.sharpe).toFixed(2) : '-'}</td>
      <td>${r.fitness != null ? Number(r.fitness).toFixed(2) : '-'}</td>
      <td>${tvr}</td>
      <td>${ret}</td>
      <td class="mono">${escapeHtml(r.code)}</td>
      <td>${escapeHtml(r.datasetId || '')} / ${escapeHtml(r.fieldId || '')}</td>
      <td>${r.dateSimulated ? new Date(r.dateSimulated).toLocaleTimeString() : ''}</td>
      <td>${checkBtn}</td>
    </tr>`;
  }).join('');
}

document.getElementById('btnRefreshHistory').addEventListener('click', loadHistory);
document.getElementById('historyAccountFilter').addEventListener('change', loadHistory);
document.getElementById('historyStatusFilter').addEventListener('change', loadHistory);
document.getElementById('historyGradeFilter')?.addEventListener('change', loadHistory);
document.getElementById('historySearch').addEventListener('input', loadHistory);

// ── Explorer ─────────────────────────────────────────────────────────────────
let lastExplorerDatasetId = null;

document.getElementById('btnLoadCategories').addEventListener('click', async () => {
  const accId = document.getElementById('explorerAccountSelect').value || selectedAccountId || currentState?.accounts?.[0]?.id || '';
  try {
    const cats = await api(`/api/categories?accountId=${encodeURIComponent(accId)}`);
    const box = document.getElementById('categoriesList');
    box.innerHTML = cats.map(c => `<div class="list-item" onclick="loadDatasets('${c.id}')"><span>${escapeHtml(c.name || c.id)}</span><span class="muted">→</span></div>`).join('');
  } catch (e) { alert(e.message); }
});

window.loadDatasets = async (catId) => {
  const accId = document.getElementById('explorerAccountSelect').value || selectedAccountId || currentState?.accounts?.[0]?.id || '';
  try {
    const dss = await api(`/api/datasets?category=${encodeURIComponent(catId)}&accountId=${encodeURIComponent(accId)}`);
    document.getElementById('datasetsList').innerHTML = dss.map(d => `
      <div class="list-item">
        <div style="flex:1; cursor:pointer;" onclick="loadFields('${escapeHtml(d.id)}')">
          <div><strong>${escapeHtml(d.name || d.id)}</strong></div>
          <div class="muted">${d.fieldCount ?? '?'} fields • ${Number(d.alphaCount || 0).toLocaleString()} alphas</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addDatasetToPriority('${escapeHtml(d.id)}')" title="Prioritize this dataset in Settings">+ Priority</button>
      </div>`).join('');
  } catch (e) { alert(e.message); }
};

window.loadFields = async (dsId) => {
  lastExplorerDatasetId = dsId;
  const accId = document.getElementById('explorerAccountSelect').value || selectedAccountId || currentState?.accounts?.[0]?.id || '';
  const order = document.getElementById('explorerFieldOrder')?.value || '-alphaCount';
  const limit = document.getElementById('explorerFieldLimit')?.value || '50';
  try {
    const fields = await api(`/api/fields?dataset=${encodeURIComponent(dsId)}&accountId=${encodeURIComponent(accId)}&order=${encodeURIComponent(order)}&limit=${encodeURIComponent(limit)}`);
    document.getElementById('fieldsList').innerHTML = fields.map((f, idx) => {
      const cov = f.coverage != null ? `${Math.round(Number(f.coverage) * 100)}% cov` : '';
      const stats = [
        f.alphaCount != null ? `${Number(f.alphaCount).toLocaleString()} alphas` : null,
        f.userCount != null ? `${Number(f.userCount).toLocaleString()} users` : null,
        cov || null
      ].filter(Boolean).join(' • ');
      return `
      <div class="list-item">
        <div>
          <div><strong>${idx + 1}. ${escapeHtml(f.id)}</strong> <span class="muted">(${f.type || 'MATRIX'})</span></div>
          ${stats ? `<div class="muted" style="font-size:11px;">${escapeHtml(stats)}</div>` : ''}
        </div>
        <button class="btn btn-primary btn-sm" onclick="queueField('${escapeHtml(f.id)}','${f.type || 'MATRIX'}','${escapeHtml(dsId)}')">${currentState?.maxAccounts === 1 ? '+ Queue Field' : '+ Queue All'}</button>
      </div>`;
    }).join('');
  } catch (e) { alert(e.message); }
};

document.getElementById('explorerFieldOrder')?.addEventListener('change', () => {
  if (lastExplorerDatasetId) window.loadFields(lastExplorerDatasetId);
});
document.getElementById('explorerFieldLimit')?.addEventListener('change', () => {
  if (lastExplorerDatasetId) window.loadFields(lastExplorerDatasetId);
});

window.addDatasetToPriority = (datasetId) => {
  const input = document.getElementById('wsCustomDatasets');
  if (!input) return;
  const list = input.value.split(',').map(s => s.trim()).filter(Boolean);
  if (!list.includes(datasetId)) list.unshift(datasetId);
  input.value = list.join(', ');
  if (typeof renderWsDatasetsList === 'function') renderWsDatasetsList();
  alert(`Added "${datasetId}" to top of Sub-Datasets Priority! Click Save Account Settings to apply.`);
};

window.queueField = async (fieldId, fieldType, datasetId) => {
  const accountId = currentState?.maxAccounts === 1
    ? (selectedAccountId || currentState?.accounts?.[0]?.id || 'ALL')
    : 'ALL';
  const res = await api('/api/queue/add-field', 'POST', { fieldId, fieldType, datasetId, accountId });
  alert(currentState?.maxAccounts === 1
    ? `Queued ${res.added} Classic formulas.`
    : `Queued ${res.added} Classic formulas across enabled accounts.`);
};

document.getElementById('btnManualAddField').addEventListener('click', async () => {
  const fieldId = document.getElementById('manualFieldId').value.trim();
  if (!fieldId) return alert('Enter a field ID.');
  const accountId = currentState?.maxAccounts === 1
    ? (selectedAccountId || currentState?.accounts?.[0]?.id || 'ALL')
    : document.getElementById('manualTargetAccount').value;
  const res = await api('/api/queue/add-field', 'POST', {
    fieldId,
    fieldType: document.getElementById('manualFieldType').value,
    accountId
  });
  alert(`Queued ${res.added} Classic formulas.`);
});

function mergeKnownCategories(list) {
  const byId = new Map(knownCategories.map(c => [String(c.id).toLowerCase(), c]));
  for (const item of list) {
    const id = typeof item === 'string' ? item.trim() : String(item?.id || '').trim();
    if (!id) continue;
    const name = typeof item === 'string' ? item.trim() : (item.name || id);
    const key = id.toLowerCase();
    if (!byId.has(key)) {
      byId.set(key, { id, name });
    } else if (typeof item === 'object' && item.name) {
      byId.set(key, { id: byId.get(key).id, name: item.name });
    }
  }
  knownCategories = Array.from(byId.values());
}

function renderCheckboxList(containerId, items, selectedIds = []) {
  const selectedSet = new Set((selectedIds || []).map(v => String(v).trim().toLowerCase()));
  document.getElementById(containerId).innerHTML = items.map(item => `
    <label class="inline-check">
      <input type="checkbox" value="${escapeHtml(item.id)}" ${selectedSet.has(String(item.id).toLowerCase()) ? 'checked' : ''} /> ${escapeHtml(item.label || item.name || item.id)}
    </label>
  `).join('');
}

function renderCategoryCheckboxes(selectedCategories = [], containerId = 'categoriesCheckboxes') {
  mergeKnownCategories(selectedCategories);
  renderCheckboxList(containerId, knownCategories, selectedCategories);
}

// ── Per-Account Workspace ────────────────────────────────────────────────────
function syncWsFieldsDisabledState() {
  if (currentState?.maxAccounts === 1) {
    document.getElementById('wsSettingsFields').classList.remove('ws-disabled-fields');
    return;
  }
  const useCustom = document.getElementById('wsUseCustomSettings').checked;
  document.getElementById('wsSettingsFields').classList.toggle('ws-disabled-fields', !useCustom);
}

function populateWsSettingsForm(acc, forceSettings = null, forceUseCustom = null) {
  const s = forceSettings || (acc.useCustomSettings && acc.customSettings ? acc.customSettings : acc.effectiveSettings) || {};
  const useCustom = forceUseCustom !== null ? forceUseCustom : Boolean(acc.useCustomSettings);
  const autoPilotVal = typeof s.autoPilot === 'boolean' ? s.autoPilot : Boolean(acc.effectiveAutoPilot);

  document.getElementById('wsSettingsAccountName').textContent = acc.label;
  document.getElementById('wsUseCustomSettings').checked = useCustom;
  document.getElementById('wsRegion').value = s.region || 'USA';
  applyRegionUniverseOptions('wsRegion', 'wsUniverse', s.universe || 'TOP3000', 'wsNeutralization', s.neutralization || 'SUBINDUSTRY');
  document.getElementById('wsDelay').value = String(s.delay ?? 1);
  document.getElementById('wsDecay').value = s.decay ?? 0;
  document.getElementById('wsTruncation').value = s.truncation ?? 0.08;
  document.getElementById('wsAutoPilot').checked = autoPilotVal;
  document.getElementById('wsIncludeInverted').checked = Boolean(s.includeInverted);
  document.getElementById('wsDays').value = (s.days || []).join(', ');
  document.getElementById('wsCustomCategories').value = '';
  const foEl = document.getElementById('wsFieldOrder');
  if (foEl) foEl.value = s.fieldOrder || '-alphaCount';
  const mfEl = document.getElementById('wsMaxFieldsPerDataset');
  if (mfEl) mfEl.value = Number(s.maxFieldsPerDataset || 0);
  const cdEl = document.getElementById('wsCustomDatasets');
  if (cdEl) cdEl.value = Array.isArray(s.datasets) ? s.datasets.join(', ') : '';

  renderCheckboxList('wsOperatorsCheckboxes', MATRIX_OPS, s.operators || []);
  renderCategoryCheckboxes(s.categories || [], 'wsCategoriesCheckboxes');
  draftSelectedFieldsByDataset = s.selectedFieldsByDataset && typeof s.selectedFieldsByDataset === 'object'
    ? JSON.parse(JSON.stringify(s.selectedFieldsByDataset))
    : {};
  draftSelectedFieldTypes = s.selectedFieldTypes && typeof s.selectedFieldTypes === 'object'
    ? { ...s.selectedFieldTypes }
    : {};
  if (typeof renderWsDatasetsList === 'function') renderWsDatasetsList();
  if (typeof updateWsScopeSummary === 'function') updateWsScopeSummary();
  syncWsFieldsDisabledState();
}

async function loadWsHistory(accId) {
  if (!accId) return;
  try {
    const rows = await api(`/api/history?accountId=${encodeURIComponent(accId)}&limit=25`);
    const body = document.getElementById('wsHistoryBody');
    if (!rows || rows.length === 0) {
      body.innerHTML = `<tr><td colspan="9" class="empty-state">No simulations recorded for this account yet.</td></tr>`;
      return;
    }
    body.innerHTML = rows.map(r => {
      const badge = r.passed
        ? `<span class="badge-pass">PASSED</span>`
        : (r.sharpe != null && r.sharpe > 1.0)
          ? `<span class="badge-promising">PROMISING</span>`
          : `<span class="badge-fail">DONE</span>`;
      const tvr = r.turnover != null ? `${(r.turnover * 100).toFixed(1)}%` : '-';
      const checkBtn = r.id
        ? `<button type="button" class="btn btn-secondary btn-sm" onclick="checkAlphaFromHistory('${escapeHtml(r.accountId || accId)}','${escapeHtml(r.id)}',this)">🔍 Check</button>`
        : '-';
      return `<tr>
        <td>${badge}</td>
        <td>${formatAlphaGradeBadge(r.grade)}</td>
        <td>${r.sharpe != null ? Number(r.sharpe).toFixed(2) : '-'}</td>
        <td>${r.fitness != null ? Number(r.fitness).toFixed(2) : '-'}</td>
        <td>${tvr}</td>
        <td class="mono">${escapeHtml(r.code)}</td>
        <td>${escapeHtml(r.datasetId || '')} / ${escapeHtml(r.fieldId || '')}</td>
        <td>${r.dateSimulated ? new Date(r.dateSimulated).toLocaleTimeString() : ''}</td>
        <td>${checkBtn}</td>
      </tr>`;
    }).join('');
  } catch {
    // ignore background refresh error
  }
}

function renderAccountWorkspaceLive(state) {
  if (!selectedAccountId) return;
  const acc = state.accounts?.find(a => a.id === selectedAccountId);
  if (!acc) {
    closeAccountWorkspace();
    return;
  }

  document.getElementById('accountsOverview').classList.add('hidden');
  document.getElementById('accountWorkspace').classList.remove('hidden');

  const isSingle = state.maxAccounts === 1;
  const wsAccTitle = document.getElementById('wsAccountTitle');
  if (wsAccTitle) {
    wsAccTitle.innerHTML = `<strong style="font-size:16px;">${escapeHtml(acc.label)}</strong><span class="muted">${escapeHtml(acc.email)} • ${acc.maxConcurrent} slots</span>`;
  }

  const pill = document.getElementById('wsStatusPill');
  pill.textContent = acc.status;
  pill.className = `status-pill ${acc.status.toLowerCase()}`;

  const modeBadge = document.getElementById('wsModeBadge');
  modeBadge.textContent = acc.useCustomSettings ? 'Custom Settings Active' : 'Using Global Settings';
  modeBadge.className = `mode-badge ${acc.useCustomSettings ? 'custom' : ''}`;

  const errEl = document.getElementById('wsErrorBanner');
  if (acc.lastError) {
    errEl.textContent = acc.lastError;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }

  document.getElementById('wsHeaderActions').innerHTML = `
    ${acc.status === 'RUNNING'
      ? `<button type="button" class="btn btn-warn btn-sm" onclick="accAction('${acc.id}','pause')">⏸ Pause</button>
         <button type="button" class="btn btn-danger btn-sm" onclick="accAction('${acc.id}','stop')">⏹ Stop</button>`
      : acc.status === 'PAUSED'
        ? `<button type="button" class="btn btn-primary btn-sm" onclick="accAction('${acc.id}','resume')">▶ Resume</button>
         <button type="button" class="btn btn-danger btn-sm" onclick="accAction('${acc.id}','stop')">⏹ Stop</button>`
        : `<button type="button" class="btn btn-primary btn-sm" onclick="accAction('${acc.id}','start')" ${!acc.enabled ? 'disabled' : ''}>▶ Start</button>`
    }
    <button type="button" class="btn btn-secondary btn-sm" onclick="accAction('${acc.id}','test')">Test Login</button>
    <button type="button" class="btn btn-secondary btn-sm" onclick="accAction('${acc.id}','sync')">🔄 Sync</button>
    ${!isSingle ? `<button type="button" class="btn btn-danger btn-sm" onclick="clearSingleAccountMemory('${acc.id}')">🗑 Clear Memory</button>` : ''}
  `;

  const maintEl = document.getElementById('wsMaintActions');
  if (maintEl && isSingle) {
    maintEl.innerHTML = `
      <button type="button" class="btn btn-secondary btn-sm" onclick="openEditAccount('${acc.id}')">✏ Edit Account / Password</button>
      <button type="button" class="btn btn-danger btn-sm" onclick="clearSingleAccountMemory('${acc.id}')">🗑 Clear Account Memory</button>
      <button type="button" class="btn btn-danger btn-sm" onclick="deleteAccount('${acc.id}')">✕ Remove Account</button>
    `;
  }

  document.getElementById('wsKpiSlots').textContent = `${acc.activeSlotsCount}/${acc.maxConcurrent}`;
  document.getElementById('wsKpiQueue').textContent = acc.queueLength;
  document.getElementById('wsKpiTodaySims').textContent = acc.todaySimulated ?? 0;
  document.getElementById('wsKpiSims').textContent = acc.totalSimulated;
  document.getElementById('wsKpiPromising').textContent = acc.totalPromising;
  document.getElementById('wsKpiPassed').textContent = acc.totalPassed;
  document.getElementById('wsKpiMemory').textContent = acc.dedupCount || 0;

  document.getElementById('wsQueueCountLabel').textContent = acc.queueLength;
  const qBox = document.getElementById('wsQueuePreview');
  const preview = acc.queuePreview || [];
  if (preview.length === 0) {
    qBox.innerHTML = `<div class="empty-state">Queue is empty. Add custom expressions above or enable Auto-Pilot.</div>`;
  } else {
    qBox.innerHTML = preview.map((q, idx) => `
      <div class="list-item" style="cursor:default;">
        <span class="mono" style="font-size:12px;">${idx + 1}. ${escapeHtml(q.code)}</span>
        <span class="muted">${escapeHtml(q.operator || '')}</span>
      </div>
    `).join('') + (acc.queueLength > preview.length ? `<div class="muted" style="padding:8px;">...and ${acc.queueLength - preview.length} more queued.</div>` : '');
  }

  renderSlotsInto(document.getElementById('wsLiveSlots'), (acc.slots || []).filter(Boolean), 'No active slots on this account.');

  if (wsSettingsDirtyAccountId !== acc.id) {
    populateWsSettingsForm(acc);
    wsSettingsDirtyAccountId = acc.id;
  }
}

window.clearSingleAccountMemory = async (id) => {
  if (!confirm('Clear alpha memory for ONLY this account? Other accounts are unaffected.')) return;
  try {
    await api(`/api/accounts/${id}/memory/clear`, 'POST');
    alert('This account\'s alpha memory has been cleared.');
  } catch (e) {
    alert(e.message);
  }
};

window.openAccountWorkspace = (id, initialTab = 'settings') => {
  selectedAccountId = id;
  wsSettingsDirtyAccountId = null;
  activeWsTab = initialTab || 'settings';
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === 'accounts'));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-accounts'));
  if (currentState) {
    applySingleAccountModeLayout(currentState);
    syncAccountDropdowns(currentState.accounts || []);
    renderAccountWorkspaceLive(currentState);
  }
  loadWsHistory(id);
};

window.closeAccountWorkspace = () => {
  selectedAccountId = null;
  wsSettingsDirtyAccountId = null;
  studioState.fetchAbortToken++;
  document.getElementById('accountWorkspace').classList.add('hidden');
  document.getElementById('accountsOverview').classList.remove('hidden');
};

document.getElementById('btnBackToAccounts').addEventListener('click', closeAccountWorkspace);
document.getElementById('wsAccountSwitcher').addEventListener('change', (e) => {
  if (e.target.value) openAccountWorkspace(e.target.value);
});
document.getElementById('wsUseCustomSettings').addEventListener('change', syncWsFieldsDisabledState);

function markWsCustomActive() {
  const cb = document.getElementById('wsUseCustomSettings');
  if (!cb.checked) {
    cb.checked = true;
    syncWsFieldsDisabledState();
  }
}

document.getElementById('wsSettingsFields').addEventListener('input', markWsCustomActive);
document.getElementById('wsSettingsFields').addEventListener('change', markWsCustomActive);
document.getElementById('wsRegion').addEventListener('change', () => {
  applyRegionUniverseOptions('wsRegion', 'wsUniverse', null, 'wsNeutralization', null);
});
document.getElementById('setRegion').addEventListener('change', () => {
  applyRegionUniverseOptions('setRegion', 'setUniverse', null, 'setNeutralization', null);
});

document.getElementById('btnWsCopyGlobal').addEventListener('click', () => {
  const acc = currentState?.accounts?.find(a => a.id === selectedAccountId);
  if (!acc || !currentState) return;
  populateWsSettingsForm(acc, { ...currentState.settings, autoPilot: currentState.autoPilot }, true);
});

document.getElementById('btnWsResetGlobal').addEventListener('click', async () => {
  if (!selectedAccountId) return;
  try {
    const res = await api(`/api/accounts/${selectedAccountId}/settings`, 'PUT', { useCustomSettings: false });
    wsSettingsDirtyAccountId = null;
    if (res.account) populateWsSettingsForm(res.account);
    alert('Switched this account back to Global Settings.');
  } catch (err) {
    alert(`Failed to switch to Global Settings: ${err.message}`);
  }
});

document.getElementById('btnWsSelectAllCategories').addEventListener('click', () => {
  markWsCustomActive();
  document.querySelectorAll('#wsCategoriesCheckboxes input[type="checkbox"]').forEach(cb => { cb.checked = true; });
});

document.getElementById('btnWsClearCategories').addEventListener('click', () => {
  markWsCustomActive();
  document.querySelectorAll('#wsCategoriesCheckboxes input[type="checkbox"]').forEach(cb => { cb.checked = false; });
  document.getElementById('wsCustomCategories').value = '';
});

document.getElementById('btnWsLoadLiveCategories').addEventListener('click', async () => {
  if (!selectedAccountId) return;
  const checkedBefore = Array.from(document.querySelectorAll('#wsCategoriesCheckboxes input:checked')).map(i => i.value);
  try {
    const cats = await api(`/api/categories?accountId=${encodeURIComponent(selectedAccountId)}`);
    if (Array.isArray(cats) && cats.length > 0) {
      knownCategories = cats.map(c => ({ id: c.id, name: c.name || c.id }));
      renderCategoryCheckboxes(checkedBefore, 'wsCategoriesCheckboxes');
      alert(`Loaded ${cats.length} live categories from WorldQuant Brain.`);
    } else {
      alert('No categories returned by Brain API.');
    }
  } catch (e) {
    alert(`Could not load live categories: ${e.message}`);
  }
});

let loadedWsDatasets = [];

function getWsOrderedDatasets() {
  const txt = document.getElementById('wsCustomDatasets')?.value || '';
  return Array.from(new Set(txt.split(',').map(s => s.trim()).filter(Boolean)));
}

function setWsOrderedDatasets(list) {
  const el = document.getElementById('wsCustomDatasets');
  if (el) el.value = Array.from(new Set(list.map(s => String(s).trim()).filter(Boolean))).join(', ');
  renderWsDatasetsList();
}

function renderWsDatasetsList() {
  const box = document.getElementById('wsDatasetsList');
  if (!box) return;
  const selected = getWsOrderedDatasets();
  if (loadedWsDatasets.length === 0 && selected.length === 0) {
    box.innerHTML = `<div class="empty-state" style="padding:10px;">Select category above &amp; click "Load Sub-Datasets" to choose/order datasets (shows alpha count &amp; field count).</div>`;
    return;
  }

  const byId = new Map(loadedWsDatasets.map(d => [String(d.id), d]));
  const items = [];
  selected.forEach((id, idx) => {
    const info = byId.get(id);
    items.push({
      id,
      name: info?.name || id,
      fieldCount: info?.fieldCount,
      alphaCount: info?.alphaCount,
      selected: true,
      priority: idx + 1
    });
  });
  for (const d of loadedWsDatasets) {
    if (!selected.includes(String(d.id))) {
      items.push({
        id: String(d.id),
        name: d.name || d.id,
        fieldCount: d.fieldCount,
        alphaCount: d.alphaCount,
        selected: false,
        priority: null
      });
    }
  }

  box.innerHTML = items.map(item => `
    <div class="list-item" style="cursor:default;">
      <label class="inline-check" style="flex:1; margin:0;">
        <input type="checkbox" ${item.selected ? 'checked' : ''} onchange="toggleWsDataset('${escapeHtml(item.id)}', this.checked)" />
        <span>
          ${item.priority ? `<strong style="color:var(--primary);">#${item.priority}</strong> ` : ''}
          <strong>${escapeHtml(item.name)}</strong>
          <span class="muted">(${escapeHtml(item.id)}${item.fieldCount != null ? ` • ${item.fieldCount} fields` : ''}${item.alphaCount != null ? ` • ${Number(item.alphaCount).toLocaleString()} alphas` : ''})</span>
        </span>
      </label>
      ${item.selected ? `
        <div class="panel-actions">
          <button type="button" class="btn btn-secondary btn-sm" onclick="moveWsDataset('${escapeHtml(item.id)}', -1)" title="Move Up (Run Earlier)">↑</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="moveWsDataset('${escapeHtml(item.id)}', 1)" title="Move Down (Run Later)">↓</button>
        </div>` : ''}
    </div>
  `).join('');
}

window.toggleWsDataset = (id, checked) => {
  markWsCustomActive();
  const list = getWsOrderedDatasets();
  if (checked && !list.includes(id)) list.push(id);
  else if (!checked) {
    const idx = list.indexOf(id);
    if (idx !== -1) list.splice(idx, 1);
  }
  setWsOrderedDatasets(list);
};

window.moveWsDataset = (id, delta) => {
  markWsCustomActive();
  const list = getWsOrderedDatasets();
  const idx = list.indexOf(id);
  const nextIdx = idx + delta;
  if (idx === -1 || nextIdx < 0 || nextIdx >= list.length) return;
  [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];
  setWsOrderedDatasets(list);
};

document.getElementById('btnWsLoadDatasets')?.addEventListener('click', async () => {
  if (!selectedAccountId) return;
  const checkedCats = Array.from(document.querySelectorAll('#wsCategoriesCheckboxes input:checked')).map(i => i.value);
  const customCats = document.getElementById('wsCustomCategories').value.split(',').map(s => s.trim()).filter(Boolean);
  const cats = Array.from(new Set([...checkedCats, ...customCats]));
  const region = document.getElementById('wsRegion').value;
  const universe = document.getElementById('wsUniverse').value;
  const delay = document.getElementById('wsDelay').value;
  const btn = document.getElementById('btnWsLoadDatasets');
  btn.disabled = true;
  btn.textContent = '⏳ Loading...';
  try {
    const targets = cats.length > 0 ? cats : [''];
    const merged = [];
    const seen = new Set();
    for (const c of targets) {
      const list = await api(`/api/datasets?accountId=${encodeURIComponent(selectedAccountId)}&category=${encodeURIComponent(c)}&region=${encodeURIComponent(region)}&universe=${encodeURIComponent(universe)}&delay=${encodeURIComponent(delay)}`);
      for (const ds of list || []) {
        if (ds?.id && !seen.has(ds.id)) {
          seen.add(ds.id);
          merged.push(ds);
        }
      }
    }
    merged.sort((a, b) => Number(b.alphaCount || 0) - Number(a.alphaCount || 0));
    loadedWsDatasets = merged;
    renderWsDatasetsList();
  } catch (e) {
    alert(`Could not load sub-datasets: ${e.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Load Sub-Datasets';
  }
});

document.getElementById('btnWsClearDatasets')?.addEventListener('click', () => {
  markWsCustomActive();
  setWsOrderedDatasets([]);
});

document.getElementById('wsCustomDatasets')?.addEventListener('input', renderWsDatasetsList);

function buildWsSettingsPayload(overrides = {}) {
  const days = document.getElementById('wsDays').value.split(',').map(s => Number(s.trim())).filter(n => n > 0 && n < 500);
  const operators = Array.from(document.querySelectorAll('#wsOperatorsCheckboxes input:checked')).map(i => i.value);
  const checkedCategories = Array.from(document.querySelectorAll('#wsCategoriesCheckboxes input:checked')).map(i => i.value);
  const customCategories = document.getElementById('wsCustomCategories').value.split(',').map(s => s.trim()).filter(Boolean);
  const categories = overrides.categories !== undefined
    ? overrides.categories
    : Array.from(new Set([...checkedCategories, ...customCategories]));
  const datasets = overrides.datasets !== undefined ? overrides.datasets : getWsOrderedDatasets();
  const fieldOrder = overrides.fieldOrder || document.getElementById('wsFieldOrder')?.value || '-alphaCount';
  const maxFieldsPerDataset = overrides.maxFieldsPerDataset !== undefined
    ? Math.max(Math.floor(Number(overrides.maxFieldsPerDataset) || 0), 0)
    : Math.max(Math.floor(Number(document.getElementById('wsMaxFieldsPerDataset')?.value || 0) || 0), 0);
  const selectedFieldsByDataset = overrides.selectedFieldsByDataset !== undefined
    ? overrides.selectedFieldsByDataset
    : draftSelectedFieldsByDataset;
  const selectedFieldTypes = overrides.selectedFieldTypes !== undefined
    ? overrides.selectedFieldTypes
    : draftSelectedFieldTypes;

  return {
    useCustomSettings: currentState?.maxAccounts === 1 ? true : document.getElementById('wsUseCustomSettings').checked,
    autoPilot: overrides.autoPilot !== undefined ? overrides.autoPilot : document.getElementById('wsAutoPilot').checked,
    settings: {
      region: document.getElementById('wsRegion').value,
      universe: document.getElementById('wsUniverse').value,
      delay: Number(document.getElementById('wsDelay').value),
      decay: Number(document.getElementById('wsDecay').value),
      neutralization: document.getElementById('wsNeutralization').value,
      truncation: Number(document.getElementById('wsTruncation').value),
      includeInverted: document.getElementById('wsIncludeInverted').checked,
      days,
      operators,
      categories,
      datasets,
      selectedFieldsByDataset,
      selectedFieldTypes,
      fieldOrder,
      maxFieldsPerDataset
    }
  };
}

document.getElementById('wsSettingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedAccountId) return;
  const payload = buildWsSettingsPayload();
  try {
    const res = await api(`/api/accounts/${selectedAccountId}/settings`, 'PUT', payload);
    wsSettingsDirtyAccountId = null;
    if (res.account) populateWsSettingsForm(res.account);
    alert('Account settings saved and applied!');
  } catch (err) {
    alert(`Failed to save account settings: ${err.message}`);
  }
});

// ── Dashboard Sub-Tabs & 3-Level Brain Data Studio ───────────────────────────
const studioState = {
  accountId: null,
  level: 'categories', // 'categories' | 'datasets' | 'fields'
  category: null,
  dataset: null,
  datasets: [],
  fields: [],
  totalFieldsInBrain: 0,
  selectedFieldIds: new Set(),
  selectedTopPreset: null,
  simulatedFieldsMap: {},
  fetchAbortToken: 0,
  datasetsCache: new Map(),
  fieldsCache: new Map()
};

function getWsFormContext() {
  return {
    region: document.getElementById('wsRegion')?.value || 'USA',
    universe: document.getElementById('wsUniverse')?.value || 'TOP3000',
    delay: Number(document.getElementById('wsDelay')?.value ?? 1)
  };
}

function getCheckedWsCategories() {
  const checked = Array.from(document.querySelectorAll('#wsCategoriesCheckboxes input:checked')).map(i => i.value);
  const extra = (document.getElementById('wsCustomCategories')?.value || '').split(',').map(s => s.trim()).filter(Boolean);
  return Array.from(new Set([...checked, ...extra]));
}

function updateWsScopeSummary() {
  const el = document.getElementById('wsScopeSummaryText');
  if (!el) return;
  const cats = getCheckedWsCategories();
  const dss = getWsOrderedDatasets();
  const parts = [];
  parts.push(cats.length > 0 ? `Categories: ${cats.join(', ')}` : 'All Brain Categories');
  if (dss.length > 0) {
    const dsLabels = dss.map(id => {
      const cnt = Array.isArray(draftSelectedFieldsByDataset?.[id]) ? draftSelectedFieldsByDataset[id].length : 0;
      return cnt > 0 ? `${id} (${cnt} fields)` : id;
    });
    parts.push(`Datasets: ${dsLabels.join(', ')}`);
  } else {
    parts.push('All Datasets');
  }
  el.textContent = parts.join(' • ');
}

function switchWsTab(tabName) {
  activeWsTab = tabName || 'settings';
  applyWsSubTabLayout(currentState?.maxAccounts === 1);
  if (activeWsTab === 'studio') {
    openStudioAtCurrentLevel();
  } else if (activeWsTab === 'queue' && selectedAccountId) {
    loadWsHistory(selectedAccountId);
  }
}

document.querySelectorAll('#wsSubTabs .ws-subtab').forEach(btn => {
  btn.addEventListener('click', () => switchWsTab(btn.dataset.wsTab));
});

document.getElementById('btnOpenDataStudioFromSettings')?.addEventListener('click', () => {
  switchWsTab('studio');
});

function renderStudioBreadcrumb() {
  const el = document.getElementById('studioBreadcrumb');
  const ctxEl = document.getElementById('studioContextBadge');
  const ctx = getWsFormContext();
  if (ctxEl) ctxEl.textContent = `${ctx.region} • ${ctx.universe} • d${ctx.delay}`;
  if (!el) return;

  const crumbs = [];
  const isCats = studioState.level === 'categories';
  crumbs.push(`<button type="button" class="studio-crumb-btn ${isCats ? 'current' : ''}" onclick="openStudioCategories()">🌐 Categories</button>`);
  if (studioState.category && (studioState.level === 'datasets' || studioState.level === 'fields')) {
    const isDs = studioState.level === 'datasets';
    crumbs.push(`<span class="studio-crumb-sep">›</span>`);
    crumbs.push(`<button type="button" class="studio-crumb-btn ${isDs ? 'current' : ''}" onclick="openStudioDatasets('${escapeHtml(studioState.category.id)}','${escapeHtml(studioState.category.name)}')">📁 ${escapeHtml(studioState.category.name)}</button>`);
  }
  if (studioState.dataset && studioState.level === 'fields') {
    crumbs.push(`<span class="studio-crumb-sep">›</span>`);
    crumbs.push(`<span class="studio-crumb-btn current">📊 ${escapeHtml(studioState.dataset.id)}</span>`);
  }
  el.innerHTML = crumbs.join('');
}

function setStudioView(level) {
  studioState.level = level;
  document.getElementById('studioViewCategories')?.classList.toggle('hidden', level !== 'categories');
  document.getElementById('studioViewDatasets')?.classList.toggle('hidden', level !== 'datasets');
  document.getElementById('studioViewFields')?.classList.toggle('hidden', level !== 'fields');
  renderStudioBreadcrumb();
}

function openStudioAtCurrentLevel() {
  if (studioState.accountId !== selectedAccountId) {
    studioState.accountId = selectedAccountId;
    studioState.category = null;
    studioState.dataset = null;
    studioState.level = 'categories';
  }
  if (studioState.level === 'fields' && studioState.dataset) {
    setStudioView('fields');
    renderStudioFieldsList();
  } else if (studioState.level === 'datasets' && studioState.category) {
    setStudioView('datasets');
    renderStudioDatasetsGrid();
  } else {
    openStudioCategories();
  }
}

window.openStudioCategories = () => {
  studioState.fetchAbortToken++;
  setStudioView('categories');
  renderStudioCategoriesGrid();
};

function renderStudioCategoriesGrid() {
  const grid = document.getElementById('studioCategoriesGrid');
  if (!grid) return;
  const activeCats = new Set(getCheckedWsCategories().map(c => c.toLowerCase()));
  grid.innerHTML = knownCategories.map(cat => {
    const isActive = activeCats.has(String(cat.id).toLowerCase());
    return `
      <div class="studio-cat-card ${isActive ? 'is-active' : ''}" onclick="openStudioDatasets('${escapeHtml(cat.id)}','${escapeHtml(cat.name || cat.id)}')">
        <div>
          <div class="studio-cat-name">${escapeHtml(cat.name || cat.id)}</div>
          <div class="muted" style="font-family:var(--mono); font-size:11px;">${escapeHtml(cat.id)}</div>
        </div>
        <div class="studio-cat-foot">
          <span>${isActive ? '<strong style="color:var(--green);">✓ Active</strong>' : 'Tap to browse'}</span>
          <span>Datasets →</span>
        </div>
      </div>
    `;
  }).join('');
}

document.getElementById('btnStudioSyncCategories')?.addEventListener('click', async () => {
  if (!selectedAccountId) return;
  const btn = document.getElementById('btnStudioSyncCategories');
  btn.disabled = true;
  btn.textContent = '⏳ Syncing...';
  try {
    const cats = await api(`/api/categories?accountId=${encodeURIComponent(selectedAccountId)}`);
    if (Array.isArray(cats) && cats.length > 0) {
      knownCategories = cats.map(c => ({ id: c.id, name: c.name || c.id }));
      renderCategoryCheckboxes(getCheckedWsCategories(), 'wsCategoriesCheckboxes');
      renderStudioCategoriesGrid();
    } else {
      alert('No categories returned by Brain.');
    }
  } catch (e) {
    alert(`Could not sync categories: ${e.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Sync Live Categories';
  }
});

document.getElementById('btnStudioResetScope')?.addEventListener('click', async () => {
  if (!selectedAccountId) return;
  if (!confirm('Reset Categories, Datasets & Chosen Fields back to Scan All Categories?')) return;
  draftSelectedFieldsByDataset = {};
  draftSelectedFieldTypes = {};
  document.querySelectorAll('#wsCategoriesCheckboxes input[type="checkbox"]').forEach(cb => { cb.checked = false; });
  const ccEl = document.getElementById('wsCustomCategories');
  if (ccEl) ccEl.value = '';
  setWsOrderedDatasets([]);
  try {
    const res = await api(`/api/accounts/${selectedAccountId}/settings`, 'PUT', buildWsSettingsPayload({
      categories: [],
      datasets: [],
      selectedFieldsByDataset: {},
      selectedFieldTypes: {}
    }));
    wsSettingsDirtyAccountId = null;
    if (res.account) populateWsSettingsForm(res.account);
    openStudioCategories();
  } catch (e) {
    alert(e.message);
  }
});

window.openStudioDatasets = async (catId, catName = catId) => {
  if (!selectedAccountId) return;
  studioState.fetchAbortToken++;
  studioState.category = { id: catId, name: catName || catId };
  studioState.dataset = null;
  setStudioView('datasets');
  document.getElementById('studioDatasetsHeading').textContent = `${catName || catId} Datasets`;

  const searchEl = document.getElementById('studioDatasetSearch');
  if (searchEl) searchEl.value = '';

  const ctx = getWsFormContext();
  const cacheKey = `${selectedAccountId}|${ctx.region}|${ctx.universe}|${ctx.delay}|${catId}`;
  const grid = document.getElementById('studioDatasetsGrid');

  if (studioState.datasetsCache.has(cacheKey)) {
    studioState.datasets = studioState.datasetsCache.get(cacheKey);
    renderStudioDatasetsGrid();
    return;
  }

  grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">⏳ Syncing datasets &amp; alpha counts from Brain for ${escapeHtml(catName || catId)}...</div>`;
  try {
    const list = await api(`/api/datasets?accountId=${encodeURIComponent(selectedAccountId)}&category=${encodeURIComponent(catId)}&region=${encodeURIComponent(ctx.region)}&universe=${encodeURIComponent(ctx.universe)}&delay=${encodeURIComponent(ctx.delay)}`);
    studioState.datasets = Array.isArray(list) ? list : [];
    studioState.datasetsCache.set(cacheKey, studioState.datasets);
    renderStudioDatasetsGrid();
  } catch (e) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1; color:var(--red);">Failed to load datasets: ${escapeHtml(e.message)}</div>`;
  }
};

function renderStudioDatasetsGrid() {
  const grid = document.getElementById('studioDatasetsGrid');
  if (!grid) return;
  const search = (document.getElementById('studioDatasetSearch')?.value || '').trim().toLowerCase();
  const sortBy = document.getElementById('studioDatasetSort')?.value || '-alphaCount';
  const pinnedList = getWsOrderedDatasets();

  let list = [...(studioState.datasets || [])];
  if (search) {
    list = list.filter(d =>
      String(d.id || '').toLowerCase().includes(search) ||
      String(d.name || '').toLowerCase().includes(search) ||
      String(d.description || '').toLowerCase().includes(search)
    );
  }
  list.sort((a, b) => {
    if (sortBy === '-fieldCount') return Number(b.fieldCount || 0) - Number(a.fieldCount || 0);
    if (sortBy === '-userCount') return Number(b.userCount || 0) - Number(a.userCount || 0);
    if (sortBy === '-coverage') return Number(b.coverage || 0) - Number(a.coverage || 0);
    return Number(b.alphaCount || 0) - Number(a.alphaCount || 0);
  });

  if (list.length === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No datasets found for this category/filter (${escapeHtml(getWsFormContext().region)} / ${escapeHtml(getWsFormContext().universe)}).</div>`;
    return;
  }

  grid.innerHTML = list.map(d => {
    const pinIdx = pinnedList.indexOf(d.id);
    const chosenCount = Array.isArray(draftSelectedFieldsByDataset?.[d.id]) ? draftSelectedFieldsByDataset[d.id].length : 0;
    const covPct = d.coverage != null ? `${Math.round(Number(d.coverage) * 100)}%` : null;
    const subcatName = typeof d.subcategory === 'object' ? (d.subcategory?.name || d.subcategory?.id) : d.subcategory;
    return `
      <div class="studio-ds-card ${pinIdx !== -1 ? 'is-pinned' : ''}">
        <div class="studio-ds-head">
          <div style="cursor:pointer; flex:1;" onclick="openStudioFieldsById('${escapeHtml(d.id)}')">
            <div class="studio-ds-name">${escapeHtml(d.name || d.id)}</div>
            <div class="studio-ds-id">${escapeHtml(d.id)}${subcatName ? ` • ${escapeHtml(subcatName)}` : ''}</div>
          </div>
          ${pinIdx !== -1 ? `<span class="mode-badge custom">Pinned #${pinIdx + 1}</span>` : ''}
        </div>
        <div class="studio-ds-stats">
          <span class="studio-stat-pill alphas">🏆 ${Number(d.alphaCount || 0).toLocaleString()} alphas</span>
          <span class="studio-stat-pill">🧬 ${Number(d.fieldCount || 0).toLocaleString()} fields</span>
          ${d.userCount != null ? `<span class="studio-stat-pill">👥 ${Number(d.userCount).toLocaleString()} users</span>` : ''}
          ${covPct ? `<span class="studio-stat-pill cov">📈 ${covPct} cov</span>` : ''}
          ${chosenCount > 0 ? `<span class="studio-stat-pill sim">✓ ${chosenCount} chosen</span>` : ''}
        </div>
        ${d.description ? `<div class="muted" style="font-size:12px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${escapeHtml(d.description)}</div>` : ''}
        <div class="panel-actions" style="justify-content:space-between; margin-top:auto;">
          <button type="button" class="btn btn-primary btn-sm" style="flex:1; justify-content:center;" onclick="openStudioFieldsById('${escapeHtml(d.id)}')">Explore Fields →</button>
          <button type="button" class="btn ${pinIdx !== -1 ? 'btn-secondary' : 'btn-secondary'} btn-sm" onclick="toggleStudioDatasetPin('${escapeHtml(d.id)}')">${pinIdx !== -1 ? '✓ Pinned' : '+ Pin'}</button>
        </div>
      </div>
    `;
  }).join('');
}

document.getElementById('btnStudioBackToCats')?.addEventListener('click', openStudioCategories);
document.getElementById('studioDatasetSearch')?.addEventListener('input', renderStudioDatasetsGrid);
document.getElementById('studioDatasetSort')?.addEventListener('change', renderStudioDatasetsGrid);

window.toggleStudioDatasetPin = async (dsId) => {
  if (!selectedAccountId || !studioState.category) return;
  const cats = Array.from(new Set([...getCheckedWsCategories(), studioState.category.id]));
  const dss = getWsOrderedDatasets();
  const idx = dss.indexOf(dsId);
  if (idx === -1) dss.unshift(dsId);
  else dss.splice(idx, 1);

  renderCategoryCheckboxes(cats, 'wsCategoriesCheckboxes');
  setWsOrderedDatasets(dss);
  updateWsScopeSummary();
  renderStudioDatasetsGrid();
  try {
    await api(`/api/accounts/${selectedAccountId}/settings`, 'PUT', buildWsSettingsPayload({ categories: cats, datasets: dss }));
  } catch (e) {
    alert(`Failed to update pinned datasets: ${e.message}`);
  }
};

document.getElementById('btnStudioUseWholeCategory')?.addEventListener('click', async () => {
  if (!selectedAccountId || !studioState.category) return;
  const catId = studioState.category.id;
  renderCategoryCheckboxes([catId], 'wsCategoriesCheckboxes');
  setWsOrderedDatasets([]);
  draftSelectedFieldsByDataset = {};
  updateWsScopeSummary();
  try {
    const res = await api(`/api/accounts/${selectedAccountId}/settings`, 'PUT', buildWsSettingsPayload({
      categories: [catId],
      datasets: [],
      selectedFieldsByDataset: {}
    }));
    wsSettingsDirtyAccountId = null;
    if (res.account) populateWsSettingsForm(res.account);
    alert(`Set account to scan ALL datasets in "${studioState.category.name}"!`);
  } catch (e) {
    alert(e.message);
  }
});

window.openStudioFieldsById = (dsId) => {
  const ds = (studioState.datasets || []).find(d => d.id === dsId) || { id: dsId, name: dsId };
  openStudioFields(ds);
};

async function openStudioFields(ds) {
  if (!selectedAccountId || !ds?.id) return;
  studioState.dataset = ds;
  studioState.selectedTopPreset = null;
  const existingSelected = Array.isArray(draftSelectedFieldsByDataset?.[ds.id]) ? draftSelectedFieldsByDataset[ds.id] : [];
  studioState.selectedFieldIds = new Set(existingSelected);
  setStudioView('fields');

  const searchEl = document.getElementById('studioFieldSearch');
  if (searchEl) searchEl.value = '';
  updateTopNPresetButtons();

  document.getElementById('studioFieldsHeading').textContent = ds.name || ds.id;
  document.getElementById('studioFieldsSub').textContent = `${ds.id} • ${Number(ds.alphaCount || 0).toLocaleString()} alphas in Brain`;

  // Sync already-simulated field summary in background
  api(`/api/accounts/${selectedAccountId}/simulated-fields`).then(res => {
    if (res?.fields && studioState.dataset?.id === ds.id) {
      studioState.simulatedFieldsMap = res.fields;
      renderStudioFieldsList();
    }
  }).catch(() => {});

  await loadStudioFieldsFresh(100);
}

async function loadStudioFieldsFresh(initialLimit = 100) {
  if (!selectedAccountId || !studioState.dataset?.id) return;
  const ds = studioState.dataset;
  const ctx = getWsFormContext();
  const order = document.getElementById('studioFieldSort')?.value || '-alphaCount';
  const cacheKey = `${selectedAccountId}|${ctx.region}|${ctx.universe}|${ctx.delay}|${ds.id}|${order}`;

  const token = ++studioState.fetchAbortToken;
  const listEl = document.getElementById('studioFieldsList');

  if (studioState.fieldsCache.has(cacheKey)) {
    const cached = studioState.fieldsCache.get(cacheKey);
    studioState.fields = [...cached.fields];
    studioState.totalFieldsInBrain = cached.total;
    if (studioState.fields.length >= initialLimit || (cached.total > 0 && studioState.fields.length >= cached.total)) {
      renderStudioFieldsList();
      return;
    }
  } else {
    studioState.fields = [];
    studioState.totalFieldsInBrain = Number(ds.fieldCount || 0);
    listEl.innerHTML = `<div class="empty-state">⏳ Fetching fields from Brain for ${escapeHtml(ds.id)}...</div>`;
  }

  await ensureStudioFieldsLoaded(initialLimit, token, cacheKey);
}

async function ensureStudioFieldsLoaded(targetCount, token = studioState.fetchAbortToken, cacheKeyOverride = null) {
  if (!selectedAccountId || !studioState.dataset?.id) return false;
  const ds = studioState.dataset;
  const ctx = getWsFormContext();
  const order = document.getElementById('studioFieldSort')?.value || '-alphaCount';
  const cacheKey = cacheKeyOverride || `${selectedAccountId}|${ctx.region}|${ctx.universe}|${ctx.delay}|${ds.id}|${order}`;
  const progEl = document.getElementById('studioFetchProgress');

  try {
    while (studioState.fields.length < targetCount) {
      if (token !== studioState.fetchAbortToken || studioState.level !== 'fields') return false;
      if (studioState.totalFieldsInBrain > 0 && studioState.fields.length >= studioState.totalFieldsInBrain) break;

      const offset = studioState.fields.length;
      const batchSize = Math.min(50, targetCount - offset);
      if (progEl) {
        progEl.classList.remove('hidden');
        const capLabel = studioState.totalFieldsInBrain > 0 ? Math.min(targetCount, studioState.totalFieldsInBrain) : targetCount;
        progEl.textContent = `⏳ Syncing Brain fields: ${offset} / ${capLabel}...`;
      }

      const res = await api(`/api/fields?dataset=${encodeURIComponent(ds.id)}&accountId=${encodeURIComponent(selectedAccountId)}&region=${encodeURIComponent(ctx.region)}&universe=${encodeURIComponent(ctx.universe)}&delay=${encodeURIComponent(ctx.delay)}&order=${encodeURIComponent(order)}&limit=${batchSize}&offset=${offset}&withMeta=1`);
      if (token !== studioState.fetchAbortToken || studioState.level !== 'fields') return false;

      const batch = Array.isArray(res?.fields) ? res.fields : (Array.isArray(res) ? res : []);
      if (res?.count != null && Number(res.count) > 0) {
        studioState.totalFieldsInBrain = Number(res.count);
      }
      if (batch.length === 0) {
        studioState.totalFieldsInBrain = studioState.fields.length;
        break;
      }

      const seenIds = new Set(studioState.fields.map(f => f.id));
      for (const f of batch) {
        if (f?.id && !seenIds.has(f.id)) {
          seenIds.add(f.id);
          studioState.fields.push(f);
          draftSelectedFieldTypes[f.id] = f.type || 'MATRIX';
        }
      }
      studioState.fieldsCache.set(cacheKey, {
        total: Math.max(studioState.totalFieldsInBrain, studioState.fields.length),
        fields: [...studioState.fields]
      });

      if (offset === 0 || studioState.fields.length % 150 === 0) {
        renderStudioFieldsList();
      }
      if (batch.length < batchSize) {
        studioState.totalFieldsInBrain = Math.max(studioState.totalFieldsInBrain, studioState.fields.length);
        break;
      }
    }
  } catch (e) {
    if (studioState.fields.length === 0) {
      document.getElementById('studioFieldsList').innerHTML = `<div class="empty-state" style="color:var(--red);">Failed to load fields: ${escapeHtml(e.message)}</div>`;
    } else {
      alert(`Stopped loading fields early: ${e.message}`);
    }
  } finally {
    if (progEl && token === studioState.fetchAbortToken) {
      progEl.classList.add('hidden');
      progEl.textContent = '';
    }
  }

  if (token === studioState.fetchAbortToken && studioState.level === 'fields') {
    renderStudioFieldsList();
    return true;
  }
  return false;
}

function getFilteredStudioFields() {
  const search = (document.getElementById('studioFieldSearch')?.value || '').trim().toLowerCase();
  const hideSim = Boolean(document.getElementById('studioHideSimulated')?.checked);
  return (studioState.fields || []).filter(f => {
    if (hideSim && studioState.simulatedFieldsMap?.[f.id]?.count > 0) return false;
    if (search) {
      return String(f.id || '').toLowerCase().includes(search) ||
        String(f.description || '').toLowerCase().includes(search);
    }
    return true;
  });
}

function updateTopNPresetButtons() {
  document.querySelectorAll('.studio-topn-btn').forEach(btn => {
    const n = Number(btn.dataset.topn);
    btn.classList.toggle('active-preset', studioState.selectedTopPreset === n);
  });
}

function updateStudioSelectionBar() {
  const dsId = studioState.dataset?.id || '';
  const count = studioState.selectedFieldIds.size;
  const lbl = document.getElementById('studioSelectedCountLabel');
  const hint = document.getElementById('studioSelectedHint');
  if (lbl) lbl.textContent = `${count} field${count === 1 ? '' : 's'} selected in ${dsId}`;
  if (hint) {
    hint.textContent = count > 0
      ? 'Save Selection to Auto-Pilot or tap Save & Run Now'
      : 'Tap Top 50 / 100 / 200 / 500 / 1000 or check individual fields below';
  }
}

function renderStudioFieldsList() {
  const ds = studioState.dataset;
  const listEl = document.getElementById('studioFieldsList');
  if (!ds || !listEl) return;

  const total = Math.max(studioState.totalFieldsInBrain || 0, studioState.fields.length);
  document.getElementById('studioFieldsSub').textContent =
    `${ds.id} • Loaded ${studioState.fields.length.toLocaleString()} of ${total.toLocaleString()} fields • ${Number(ds.alphaCount || 0).toLocaleString()} alphas`;

  const loadMoreBtn = document.getElementById('btnStudioLoadMoreFields');
  if (loadMoreBtn) {
    loadMoreBtn.classList.toggle('hidden', studioState.fields.length >= total);
  }

  updateStudioSelectionBar();
  const rows = getFilteredStudioFields();
  if (rows.length === 0) {
    listEl.innerHTML = `<div class="empty-state">No fields match your filter.</div>`;
    return;
  }

  listEl.innerHTML = rows.map((f, idx) => {
    const checked = studioState.selectedFieldIds.has(f.id);
    const covPct = f.coverage != null ? `${(Number(f.coverage) * 100).toFixed(1)}%` : 'N/A';
    const simInfo = studioState.simulatedFieldsMap?.[f.id];
    const simBadge = simInfo?.count > 0
      ? `<span class="studio-stat-pill sim">✓ ${simInfo.count} sim${simInfo.bestSharpe != null ? ` • Best S: ${simInfo.bestSharpe.toFixed(2)}` : ''}</span>`
      : `<span class="studio-stat-pill">Fresh</span>`;

    return `
      <div class="studio-field-card ${checked ? 'selected' : ''}">
        <label class="studio-field-left">
          <input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleStudioFieldCheck('${escapeHtml(f.id)}', this.checked)" />
          <div style="min-width:0; flex:1;">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px;">
              <span class="muted">#${idx + 1}</span>
              <span class="studio-field-id">${escapeHtml(f.id)}</span>
              <span class="mode-badge">${escapeHtml(f.type || 'MATRIX')}</span>
            </div>
            ${f.description ? `<div class="studio-field-desc">${escapeHtml(f.description)}</div>` : '<div style="height:4px;"></div>'}
            <div class="studio-ds-stats">
              <span class="studio-stat-pill alphas">🏆 ${Number(f.alphaCount || 0).toLocaleString()} alphas</span>
              <span class="studio-stat-pill cov">📈 Cov: ${covPct}</span>
              <span class="studio-stat-pill">👥 ${Number(f.userCount || 0).toLocaleString()} users</span>
              ${simBadge}
            </div>
          </div>
        </label>
        <button type="button" class="btn btn-secondary btn-sm" onclick="queueField('${escapeHtml(f.id)}','${escapeHtml(f.type || 'MATRIX')}','${escapeHtml(ds.id)}')">+ Run 1</button>
      </div>
    `;
  }).join('');
}

window.toggleStudioFieldCheck = (fieldId, isChecked) => {
  studioState.selectedTopPreset = null;
  updateTopNPresetButtons();
  if (isChecked) studioState.selectedFieldIds.add(fieldId);
  else studioState.selectedFieldIds.delete(fieldId);
  renderStudioFieldsList();
};

document.querySelectorAll('.studio-topn-btn').forEach(btn => {
  btn.addEventListener('click', async () => {
    const n = Number(btn.dataset.topn || 50);
    studioState.selectedTopPreset = n;
    updateTopNPresetButtons();

    const token = ++studioState.fetchAbortToken;
    const ok = await ensureStudioFieldsLoaded(n, token);
    if (!ok) return;

    const topIds = studioState.fields.slice(0, n).map(f => f.id);
    studioState.selectedFieldIds = new Set(topIds);
    renderStudioFieldsList();
  });
});

document.getElementById('btnStudioSelectAllLoaded')?.addEventListener('click', () => {
  studioState.selectedTopPreset = null;
  updateTopNPresetButtons();
  getFilteredStudioFields().forEach(f => studioState.selectedFieldIds.add(f.id));
  renderStudioFieldsList();
});

document.getElementById('btnStudioClearFields')?.addEventListener('click', () => {
  studioState.selectedTopPreset = null;
  updateTopNPresetButtons();
  studioState.selectedFieldIds.clear();
  renderStudioFieldsList();
});

document.getElementById('btnStudioLoadMoreFields')?.addEventListener('click', async () => {
  const target = studioState.fields.length + 100;
  const token = ++studioState.fetchAbortToken;
  await ensureStudioFieldsLoaded(target, token);
});

document.getElementById('studioFieldSort')?.addEventListener('change', () => {
  const n = studioState.selectedTopPreset || Math.max(studioState.fields.length, 100);
  loadStudioFieldsFresh(Math.min(n, 200));
});
document.getElementById('studioFieldSearch')?.addEventListener('input', renderStudioFieldsList);
document.getElementById('studioHideSimulated')?.addEventListener('change', renderStudioFieldsList);

document.getElementById('btnStudioBackToDatasets')?.addEventListener('click', () => {
  studioState.fetchAbortToken++;
  if (studioState.category) openStudioDatasets(studioState.category.id, studioState.category.name);
  else openStudioCategories();
});

async function saveStudioSelection(runNow = false) {
  if (!selectedAccountId || !studioState.dataset?.id) return;
  const ds = studioState.dataset;
  const chosenIds = Array.from(studioState.selectedFieldIds);
  if (chosenIds.length === 0) {
    return alert('Please choose at least 1 field (or tap Top 50 / Top 100 / Top 200).');
  }

  // Keep chosen IDs ordered cleanly according to current field list order
  const rankMap = new Map(studioState.fields.map((f, i) => [f.id, i]));
  chosenIds.sort((a, b) => (rankMap.get(a) ?? 999999) - (rankMap.get(b) ?? 999999));

  draftSelectedFieldsByDataset[ds.id] = chosenIds;
  for (const f of studioState.fields) {
    if (studioState.selectedFieldIds.has(f.id)) {
      draftSelectedFieldTypes[f.id] = f.type || 'MATRIX';
    }
  }

  const existingCats = getCheckedWsCategories();
  const catId = studioState.category?.id;
  const cats = catId ? Array.from(new Set([catId, ...existingCats])) : existingCats;
  const existingDss = getWsOrderedDatasets().filter(id => id !== ds.id);
  const dss = [ds.id, ...existingDss];
  const foEl = document.getElementById('wsFieldOrder');
  const sortOrder = document.getElementById('studioFieldSort')?.value || foEl?.value || '-alphaCount';

  renderCategoryCheckboxes(cats, 'wsCategoriesCheckboxes');
  setWsOrderedDatasets(dss);
  if (foEl) foEl.value = sortOrder;
  updateWsScopeSummary();

  const btn = document.getElementById(runNow ? 'btnStudioSaveAndRun' : 'btnStudioSaveFields');
  if (btn) btn.disabled = true;

  try {
    const res = await api(`/api/accounts/${selectedAccountId}/settings`, 'PUT', buildWsSettingsPayload({
      autoPilot: true,
      categories: cats,
      datasets: dss,
      fieldOrder: sortOrder,
      selectedFieldsByDataset: draftSelectedFieldsByDataset,
      selectedFieldTypes: draftSelectedFieldTypes
    }));
    wsSettingsDirtyAccountId = null;
    if (res.account) populateWsSettingsForm(res.account);

    if (runNow) {
      const acc = currentState?.accounts?.find(a => a.id === selectedAccountId);
      if (acc?.status === 'PAUSED') {
        await api(`/api/accounts/${selectedAccountId}/resume`, 'POST');
      } else if (!acc || acc.status === 'STOPPED' || acc.status === 'AUTH_ERROR') {
        await api(`/api/accounts/${selectedAccountId}/start`, 'POST');
      }
      switchWsTab('queue');
      alert(`Saved ${chosenIds.length} field(s) in ${ds.id} and started simulation!`);
    } else {
      alert(`Saved ${chosenIds.length} selected field(s) for ${ds.id} to Auto-Pilot!`);
    }
  } catch (e) {
    alert(`Failed to save/run selection: ${e.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.getElementById('btnStudioSaveFields')?.addEventListener('click', () => saveStudioSelection(false));
document.getElementById('btnStudioSaveAndRun')?.addEventListener('click', () => saveStudioSelection(true));

document.getElementById('btnWsQueueExprs').addEventListener('click', async () => {
  if (!selectedAccountId) return;
  const text = document.getElementById('wsRawExpressions').value.trim();
  if (!text) return alert('Enter at least one FASTEXPR formula.');
  try {
    const res = await api(`/api/accounts/${selectedAccountId}/queue-expressions`, 'POST', { expressions: text });
    document.getElementById('wsRawExpressions').value = '';
    alert(`Queued ${res.added} expression(s) (${res.skipped} skipped as duplicates/in memory).`);
  } catch (e) {
    alert(e.message);
  }
});

document.getElementById('btnWsQueueField').addEventListener('click', async () => {
  if (!selectedAccountId) return;
  const fieldId = document.getElementById('wsManualFieldId').value.trim();
  if (!fieldId) return alert('Enter a field ID.');
  try {
    const res = await api('/api/queue/add-field', 'POST', {
      fieldId,
      fieldType: document.getElementById('wsManualFieldType').value,
      accountId: selectedAccountId
    });
    document.getElementById('wsManualFieldId').value = '';
    alert(`Queued ${res.added} Classic formulas for this account.`);
  } catch (e) {
    alert(e.message);
  }
});

document.getElementById('btnWsClearQueue').addEventListener('click', async () => {
  if (!selectedAccountId) return;
  await api(`/api/accounts/${selectedAccountId}/queue-clear`, 'POST', {});
});

document.getElementById('btnWsRefreshHistory').addEventListener('click', () => loadWsHistory(selectedAccountId));

// ── Settings & Alerts ────────────────────────────────────────────────────────
function initSettingsUI(state) {
  renderCheckboxList('operatorsCheckboxes', MATRIX_OPS, state.settings.operators || []);

  renderCategoryCheckboxes(state.settings.categories || []);
  document.getElementById('setCustomCategories').value = '';

  document.getElementById('setRegion').value = state.settings.region;
  applyRegionUniverseOptions('setRegion', 'setUniverse', state.settings.universe, 'setNeutralization', state.settings.neutralization);
  document.getElementById('setDelay').value = String(state.settings.delay);
  document.getElementById('setDecay').value = state.settings.decay;
  document.getElementById('setTruncation').value = state.settings.truncation;
  document.getElementById('setAutoPilot').checked = state.autoPilot;
  document.getElementById('setIncludeInverted').checked = state.settings.includeInverted;
  document.getElementById('setSharedMemory').checked = state.settings.sharedMemory === true;
  document.getElementById('setDays').value = (state.settings.days || []).join(', ');
  document.getElementById('setNtfyTopic').value = state.notifications?.ntfyTopic || '';
}

document.getElementById('btnSelectAllCategories').addEventListener('click', () => {
  document.querySelectorAll('#categoriesCheckboxes input[type="checkbox"]').forEach(cb => { cb.checked = true; });
});

document.getElementById('btnClearCategories').addEventListener('click', () => {
  document.querySelectorAll('#categoriesCheckboxes input[type="checkbox"]').forEach(cb => { cb.checked = false; });
  document.getElementById('setCustomCategories').value = '';
});

document.getElementById('btnLoadLiveCategories').addEventListener('click', async () => {
  const checkedBefore = Array.from(document.querySelectorAll('#categoriesCheckboxes input:checked')).map(i => i.value);
  try {
    const cats = await api('/api/categories');
    if (Array.isArray(cats) && cats.length > 0) {
      knownCategories = cats.map(c => ({ id: c.id, name: c.name || c.id }));
      renderCategoryCheckboxes(checkedBefore);
      alert(`Loaded ${cats.length} live categories from WorldQuant Brain.`);
    } else {
      alert('No categories returned by Brain API.');
    }
  } catch (e) {
    alert(`Could not load live categories: ${e.message}. Make sure at least one account is added and logged in.`);
  }
});

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const days = document.getElementById('setDays').value.split(',').map(s => Number(s.trim())).filter(n => n > 0 && n < 500);
  const operators = Array.from(document.querySelectorAll('#operatorsCheckboxes input:checked')).map(i => i.value);
  const checkedCategories = Array.from(document.querySelectorAll('#categoriesCheckboxes input:checked')).map(i => i.value);
  const customCategories = document.getElementById('setCustomCategories').value
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const categories = Array.from(new Set([...checkedCategories, ...customCategories]));

  const payload = {
    autoPilot: document.getElementById('setAutoPilot').checked,
    settings: {
      region: document.getElementById('setRegion').value,
      universe: document.getElementById('setUniverse').value,
      delay: Number(document.getElementById('setDelay').value),
      decay: Number(document.getElementById('setDecay').value),
      neutralization: document.getElementById('setNeutralization').value,
      truncation: Number(document.getElementById('setTruncation').value),
      includeInverted: document.getElementById('setIncludeInverted').checked,
      sharedMemory: document.getElementById('setSharedMemory').checked,
      days,
      operators,
      categories
    },
    notifications: {
      ntfyTopic: document.getElementById('setNtfyTopic').value.trim()
    }
  };
  const tgToken = document.getElementById('setTelegramToken').value.trim();
  const tgChat = document.getElementById('setTelegramChatId').value.trim();
  const discord = document.getElementById('setDiscordWebhook').value.trim();
  if (tgToken) payload.notifications.telegramToken = tgToken;
  if (tgChat) payload.notifications.telegramChatId = tgChat;
  if (discord) payload.notifications.discordWebhookUrl = discord;

  try {
    await api('/api/settings', 'POST', payload);
    renderCategoryCheckboxes(categories);
    document.getElementById('setCustomCategories').value = '';
    alert('Classic settings & notification preferences saved!');
  } catch (err) {
    alert(`Failed to save settings: ${err.message}`);
  }
});

document.getElementById('btnTestNotification').addEventListener('click', async () => {
  const res = await api('/api/notifications/test', 'POST', {
    ntfyTopic: document.getElementById('setNtfyTopic').value.trim()
  });
  alert(res.sent ? 'Test alert dispatched!' : (res.reason || 'Not configured.'));
});

// ── Schedule & Backup ────────────────────────────────────────────────────────
function renderScheduleBanner(sched) {
  const el = document.getElementById('scheduleStatusBanner');
  if (!sched || !sched.active) {
    el.textContent = sched?.triggeredBy ? `Last schedule stopped by: ${sched.triggeredBy}` : 'No active schedule.';
    return;
  }
  el.textContent = `Active Schedule • Session Sims: ${sched.sessionSimulated}${sched.targetSimulations ? '/' + sched.targetSimulations : ''} • Session Passed: ${sched.sessionPassed}${sched.targetPassed ? '/' + sched.targetPassed : ''}`;
}

document.getElementById('btnSaveSchedule').addEventListener('click', async () => {
  await api('/api/schedule', 'POST', {
    startAt: document.getElementById('schedStartAt').value || null,
    stopAt: document.getElementById('schedStopAt').value || null,
    targetSimulations: Number(document.getElementById('schedTargetSim').value || 0),
    targetPassed: Number(document.getElementById('schedTargetPassed').value || 0)
  });
  alert('Schedule armed.');
});
document.getElementById('btnCancelSchedule').addEventListener('click', () => api('/api/schedule/cancel', 'POST'));

document.getElementById('importBackupFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const res = await api('/api/backup/import', 'POST', JSON.parse(text));
  alert(`Restored backup for ${res.restoredAccounts} account(s).`);
});

document.getElementById('btnClearMemory').addEventListener('click', async () => {
  if (!confirm('Clear all remembered simulated alphas? Previously simulated alphas could run again.')) return;
  try {
    await api('/api/memory/clear', 'POST');
    alert('Alpha memory cleared.');
  } catch (e) {
    alert(e.message);
  }
});

// ── Logs & SSE ───────────────────────────────────────────────────────────────
function renderLogs() {
  const filterAcc = document.getElementById('logAccountFilter').value;
  const box = document.getElementById('logsContainer');
  const filtered = allLogs.filter(l => filterAcc === 'ALL' || l.accountId === filterAcc);
  box.innerHTML = filtered.slice(0, 200).map(l => {
    const t = l.timestamp ? new Date(l.timestamp).toLocaleTimeString() : '';
    return `<div class="log-line ${l.level || 'info'}">[${t}] [${escapeHtml(l.accountLabel || 'System')}] ${escapeHtml(l.message)}</div>`;
  }).join('');
}

document.getElementById('logAccountFilter').addEventListener('change', renderLogs);
document.getElementById('btnClearLogs').addEventListener('click', () => { allLogs = []; renderLogs(); });

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── PWA Install, Network Info & Dashboard PIN ────────────────────────────────
let deferredInstallPrompt = null;
let sseSource = null;

function isStandaloneMode() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isAppleTouchDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (!isStandaloneMode()) {
    document.getElementById('btnInstallApp').classList.remove('hidden');
  }
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  document.getElementById('btnInstallApp').classList.add('hidden');
});

if (isAppleTouchDevice() && !isStandaloneMode()) {
  document.getElementById('btnInstallApp').classList.remove('hidden');
}

document.getElementById('btnInstallApp').addEventListener('click', async () => {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById('btnInstallApp').classList.add('hidden');
  } else if (isAppleTouchDevice()) {
    alert('On iPad / iPhone Safari: tap the Share button (↑) and choose "Add to Home Screen" to install as an app.');
  } else {
    alert('In Chrome/Edge menu (⋮), choose "Install app" or "Add to Home screen".');
  }
});

if ('serviceWorker' in navigator && !window.__WQ_BRIDGE__) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { });
  });
}

async function loadNetworkInfo() {
  const box = document.getElementById('tabletUrlsBox');
  if (!box) return;
  try {
    const info = await api('/api/network-info');
    if (info.standaloneTablet) {
      box.innerHTML = `<span class="muted">✅ Running <strong>Standalone inside Tablet Memory</strong> (IndexedDB + Native HTTP). No laptop or server required!</span>`;
      return;
    }
    if (!info.lanUrls || info.lanUrls.length === 0) {
      box.innerHTML = `<span class="muted">No LAN IPv4 found. Local URL: <code>http://localhost:${info.port}</code></span>`;
      return;
    }
    box.innerHTML = info.lanUrls.map(url => `
      <div class="tablet-url-row">
        <code>${escapeHtml(url)}</code>
        <button type="button" class="btn btn-secondary btn-sm" onclick="copyText('${escapeHtml(url)}')">Copy URL</button>
      </div>
    `).join('');
  } catch {
    box.innerHTML = `<span class="muted">Could not load LAN URLs.</span>`;
  }
}

window.copyText = async (txt) => {
  try {
    await navigator.clipboard.writeText(txt);
    alert(`Copied: ${txt}`);
  } catch {
    prompt('Copy this URL for your tablet:', txt);
  }
};

function showPinLockModal() {
  document.getElementById('pinLockModal').classList.remove('hidden');
  document.getElementById('loginPinInput').focus();
}

function hidePinLockModal() {
  document.getElementById('pinLockModal').classList.add('hidden');
  document.getElementById('pinLoginError').classList.add('hidden');
  document.getElementById('loginPinInput').value = '';
}

document.getElementById('btnSavePin').addEventListener('click', async () => {
  const pin = document.getElementById('setDashboardPin').value.trim();
  if (!pin) return alert('Enter a PIN/password first (or click Remove PIN).');
  try {
    await api('/api/auth/pin', 'POST', { pin });
    document.getElementById('setDashboardPin').value = '';
    alert('Dashboard PIN saved! Tablet/browser sessions will now require this PIN.');
  } catch (e) {
    alert(e.message);
  }
});

document.getElementById('btnClearPin').addEventListener('click', async () => {
  if (!confirm('Remove Dashboard PIN protection?')) return;
  try {
    await api('/api/auth/pin', 'POST', { pin: '' });
    document.getElementById('setDashboardPin').value = '';
    alert('Dashboard PIN removed.');
  } catch (e) {
    alert(e.message);
  }
});

document.getElementById('btnLockDashboard').addEventListener('click', async () => {
  await api('/api/auth/logout', 'POST');
  if (sseSource) { sseSource.close(); sseSource = null; }
  showPinLockModal();
});

document.getElementById('pinLoginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = document.getElementById('loginPinInput').value;
  const errEl = document.getElementById('pinLoginError');
  try {
    await api('/api/auth/login', 'POST', { pin });
    hidePinLockModal();
    await startDashboard();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

function formatRemainingTime(ms) {
  const totalMin = Math.max(Math.floor(ms / 60000), 0);
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${hrs}h ${mins}m`;
}

function renderAccessState(access) {
  if (!access || !window.__WQ_BRIDGE__) return;
  const badge = document.getElementById('trialBadge');
  const modal = document.getElementById('accessGateModal');
  const closeTrialBtn = document.getElementById('btnGateCloseTrial');
  const devEl = document.getElementById('settingsDeviceId');
  if (devEl) devEl.textContent = access.deviceId || '-';

  const ownerSec = document.getElementById('ownerAdminSection');
  if (ownerSec) ownerSec.classList.remove('hidden');
  const patHint = document.getElementById('ownerPatHint');
  if (patHint) patHint.textContent = access.hasOwnerPat ? '(Saved)' : '(Not saved)';

  if (badge) {
    badge.classList.remove('hidden');
    if (access.status === 'APPROVED') {
      badge.className = 'mode-badge custom';
      badge.textContent = access.expiresAt
        ? `✅ Approved (exp ${new Date(access.expiresAt).toLocaleDateString()})`
        : '✅ Approved';
    } else if (access.status === 'TRIAL') {
      badge.className = 'mode-badge';
      badge.textContent = `⏳ Trial: ${formatRemainingTime(access.trialRemainingMs)} left`;
    } else {
      badge.className = 'mode-badge';
      badge.textContent = '🔒 Permission Required';
    }
  }

  document.getElementById('gateDeviceId').textContent = access.deviceId || '-';
  const nameInput = document.getElementById('gateUserName');
  if (access.userName && !nameInput.value) nameInput.value = access.userName;

  if (!access.allowed) {
    document.getElementById('gateTitle').textContent = access.status === 'BLOCKED' ? '🚫 Access Blocked' : '🔐 Owner Permission Required';
    document.getElementById('gateReasonText').textContent = access.reason || 'Request Owner permission to use this app.';
    closeTrialBtn.classList.add('hidden');
    modal.classList.remove('hidden');
  } else {
    closeTrialBtn.classList.remove('hidden');
  }
}

document.getElementById('trialBadge')?.addEventListener('click', () => {
  if (currentState?.access) {
    renderAccessState(currentState.access);
    document.getElementById('accessGateModal').classList.remove('hidden');
  }
});

document.getElementById('btnGateCloseTrial')?.addEventListener('click', () => {
  document.getElementById('accessGateModal').classList.add('hidden');
});

document.getElementById('btnCopyDeviceId')?.addEventListener('click', () => {
  const id = document.getElementById('gateDeviceId').textContent;
  window.copyText(id);
});

document.getElementById('btnGateSendRequest')?.addEventListener('click', async () => {
  const btn = document.getElementById('btnGateSendRequest');
  const msgEl = document.getElementById('gateStatusMsg');
  const name = document.getElementById('gateUserName').value.trim();
  const note = document.getElementById('gateUserNote').value.trim();
  if (!name) return alert('Please enter your name first.');

  btn.disabled = true;
  msgEl.textContent = 'Sending request to Owner on Telegram...';
  try {
    const res = await api('/api/access/request', 'POST', { name, note });
    msgEl.textContent = res.sent
      ? `✅ Request sent! Ask Owner to approve Device ID: ${res.deviceId}, then tap "Check Approval".`
      : (res.reason || 'Could not send request.');
  } catch (e) {
    msgEl.textContent = `Error: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btnGateCheckApproval')?.addEventListener('click', async () => {
  const btn = document.getElementById('btnGateCheckApproval');
  const msgEl = document.getElementById('gateStatusMsg');
  btn.disabled = true;
  msgEl.textContent = 'Checking approval status...';
  try {
    const access = await api('/api/access/check', 'POST');
    renderAccessState(access);
    if (access.allowed) {
      document.getElementById('accessGateModal').classList.add('hidden');
      alert(access.status === 'APPROVED' ? '✅ Approved! App unlocked.' : 'Trial active.');
    } else {
      msgEl.textContent = `Still waiting for approval (${access.status}).`;
    }
  } catch (e) {
    msgEl.textContent = `Error: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btnSaveOwnerPat')?.addEventListener('click', async () => {
  const pat = document.getElementById('setOwnerPat').value.trim();
  try {
    await api('/api/access/owner-pat', 'POST', { pat });
    document.getElementById('setOwnerPat').value = '';
    alert(pat ? 'Owner PAT saved on this device.' : 'Owner PAT cleared.');
  } catch (e) {
    alert(e.message);
  }
});

async function refreshOwnerDevices() {
  const box = document.getElementById('ownerDevicesList');
  const data = await api('/api/access/owner-devices');
  const entries = Object.entries(data?.devices || {});
  box.classList.remove('hidden');
  if (entries.length === 0) {
    box.innerHTML = '<span class="muted">No devices in list yet.</span>';
    return;
  }
  box.innerHTML = entries.map(([id, d]) => {
    const st = d.blocked ? 'BLOCKED' : (d.approved ? 'APPROVED' : 'PENDING');
    return `<div class="tablet-url-row">
      <span><strong>${escapeHtml(id)}</strong> (${escapeHtml(d.name || 'User')}) • ${st}</span>
      <div class="panel-actions">
        <button type="button" class="btn btn-primary btn-sm" onclick="quickOwnerAction('${escapeHtml(id)}','${escapeHtml(d.name || '')}',true,false)">Approve</button>
        <button type="button" class="btn btn-danger btn-sm" onclick="quickOwnerAction('${escapeHtml(id)}','${escapeHtml(d.name || '')}',false,true)">Block</button>
      </div>
    </div>`;
  }).join('');
}

window.quickOwnerAction = async (targetDeviceId, name, approved, blocked) => {
  const days = Number(document.getElementById('ownerTargetDays').value || 0);
  try {
    await api('/api/access/owner-update', 'POST', { targetDeviceId, name, approved, blocked, days });
    await refreshOwnerDevices();
    alert(`Updated ${targetDeviceId}: ${blocked ? 'BLOCKED' : (approved ? 'APPROVED' : 'UPDATED')}`);
  } catch (e) {
    alert(e.message);
  }
};

document.getElementById('btnLoadOwnerDevices')?.addEventListener('click', () => {
  refreshOwnerDevices().catch(e => alert(e.message));
});

document.getElementById('btnOwnerApprove')?.addEventListener('click', () => {
  const id = document.getElementById('ownerTargetDeviceId').value.trim();
  const name = document.getElementById('ownerTargetName').value.trim();
  if (!id) return alert('Enter Target Device ID.');
  window.quickOwnerAction(id, name, true, false);
});

document.getElementById('btnOwnerBlock')?.addEventListener('click', () => {
  const id = document.getElementById('ownerTargetDeviceId').value.trim();
  const name = document.getElementById('ownerTargetName').value.trim();
  if (!id) return alert('Enter Target Device ID.');
  window.quickOwnerAction(id, name, false, true);
});

function renderOtaState(ota) {
  const sec = document.getElementById('otaSection');
  if (!sec || !window.__WQ_BRIDGE__) return;
  sec.classList.remove('hidden');
  document.getElementById('otaCurrentVersion').textContent = ota.currentVersion || '2.0.0';
  document.getElementById('otaStatusText').textContent = ota.lastError ? `Error: ${ota.lastError}` : (ota.message || 'Idle');
  document.getElementById('setOtaEnabled').checked = ota.config?.enabled !== false;
  const repoInput = document.getElementById('setOtaRepo');
  if (document.activeElement !== repoInput) {
    repoInput.value = ota.config?.repo || '';
  }
  const hint = document.getElementById('otaTokenHint');
  if (hint) hint.textContent = ota.config?.hasToken ? '(Saved)' : '(for private repo)';
}

document.getElementById('btnSaveOtaConfig')?.addEventListener('click', async () => {
  const payload = {
    enabled: document.getElementById('setOtaEnabled').checked,
    repo: document.getElementById('setOtaRepo').value.trim()
  };
  const tok = document.getElementById('setOtaToken').value.trim();
  if (tok) payload.token = tok;
  try {
    const res = await api('/api/ota/config', 'POST', payload);
    document.getElementById('setOtaToken').value = '';
    if (res.ota) renderOtaState(res.ota);
    alert('OTA update settings saved!');
  } catch (e) {
    alert(e.message);
  }
});

document.getElementById('btnCheckOtaNow')?.addEventListener('click', async () => {
  const btn = document.getElementById('btnCheckOtaNow');
  btn.disabled = true;
  btn.textContent = '⏳ Checking...';
  try {
    const res = await api('/api/ota/check', 'POST', { forceImmediate: true });
    if (res.ota) renderOtaState(res.ota);
    alert(res.ota?.lastError ? `OTA Error: ${res.ota.lastError}` : (res.ota?.message || 'Checked.'));
  } catch (e) {
    alert(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Check & Update Now';
  }
});

async function startDashboard() {
  const [status, logs] = await Promise.all([api('/api/status'), api('/api/logs')]);
  allLogs = logs;
  renderState(status);
  initSettingsUI(status);
  renderLogs();
  loadNetworkInfo();

  if (sseSource) sseSource.close();
  if (window.__WQ_BRIDGE__) {
    sseSource = window.__WQ_BRIDGE__.subscribe(
      (snapshot) => renderState(snapshot),
      (entry) => {
        allLogs.unshift(entry);
        if (allLogs.length > 400) allLogs.pop();
        renderLogs();
      }
    );
  } else {
    sseSource = new EventSource('/api/events');
    sseSource.addEventListener('status', (e) => renderState(JSON.parse(e.data)));
    sseSource.addEventListener('log', (e) => {
      allLogs.unshift(JSON.parse(e.data));
      if (allLogs.length > 400) allLogs.pop();
      renderLogs();
    });
  }
}

function wireTabletDownloads() {
  if (!window.__WQ_BRIDGE__) return;
  const triggerBlobDownload = async (kind) => {
    const { filename, mime, content } = await window.__WQ_BRIDGE__.getDownloadPayload(kind);
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  document.querySelector('a[href="/api/backup/export"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    triggerBlobDownload('backup').catch(err => alert(err.message));
  });
  document.querySelector('a[href="/api/reports/promising"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    triggerBlobDownload('promising').catch(err => alert(err.message));
  });
}

// ── Bootstrap ────────────────────────────────────────────────────────────────
(async function init() {
  wireTabletDownloads();
  const auth = await api('/api/auth/status');
  if (auth.locked) {
    showPinLockModal();
    return;
  }
  await startDashboard();
})();

