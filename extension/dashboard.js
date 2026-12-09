// Tabs the extension can drive — must stay within manifest host_permissions /
// content_scripts.matches. The "Allowed site" guardrail (auto-filled from the
// tab you pick) pins a single origin per run.
const TAB_QUERY_URL = 'https://*.ucalgary.ca/*';

function isSupportedTabUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)ucalgary\.ca$/i.test(u.host);
  } catch {
    return false;
  }
}

const csvFileInput = document.getElementById('csvFile');
const addCurrentTabBtn = document.getElementById('addCurrentTabBtn');
const testRunBtn = document.getElementById('testRunBtn');
const fullRunBtn = document.getElementById('fullRunBtn');
const downloadLogBtn = document.getElementById('downloadLogBtn');
const downloadOutputBtn = document.getElementById('downloadOutputBtn');
const downloadSettingsBtn = document.getElementById('downloadSettingsBtn');
const stopRunBtn = document.getElementById('stopRunBtn');
const renderWaitMsInput = document.getElementById('renderWaitMs');
const fileSummaryEl = document.getElementById('fileSummary');
const rowSummaryEl = document.getElementById('rowSummary');
const runBadge = document.getElementById('runBadge');
const tabSelect = document.getElementById('tabSelect');
const refreshTabsBtn = document.getElementById('refreshTabsBtn');
const runModeSelect = document.getElementById('runMode');
const testHint = document.getElementById('testHint');
const RUN_MODES = ['blocks', 'capture', 'page_safe', 'page_override'];
const OVERRIDE_VERIFIED_KEY = 'overrideVerifiedOriginsV1';
/** Sites where an override 1-page test saved a page cleanly; unlocks Run all. */
let overrideVerifiedOrigins = {};
/** Mode and kind of the run in progress, to judge the result at RUN_COMPLETE. */
let currentRun = null;

const targetsBody = document.getElementById('targetsBody');
const saveTargetsBtn = document.getElementById('saveTargetsBtn');
const addTargetBtn = document.getElementById('addTargetBtn');
const downloadCleanCsvBtn = document.getElementById('downloadCleanCsvBtn');
const targetsStatus = document.getElementById('targetsStatus');

const statPages = document.getElementById('statPages');
const statBlocks = document.getElementById('statBlocks');
const statOk = document.getElementById('statOk');
const statFail = document.getElementById('statFail');
const failuresList = document.getElementById('failuresList');
const failuresHeading = document.getElementById('failuresHeading');
const copyFailuresBtn = document.getElementById('copyFailuresBtn');

const activityLogEl = document.getElementById('activityLog');
const copyActivityBtn = document.getElementById('copyActivityBtn');
const clearActivityBtn = document.getElementById('clearActivityBtn');
const allowedOriginInput = document.getElementById('allowedOrigin');
const pathPrefixInput = document.getElementById('pathPrefix');
const maxPagesInput = document.getElementById('maxPages');
const maxAssignmentsInput = document.getElementById('maxAssignments');
const assignGapMsInput = document.getElementById('assignGapMs');
const postSaveWaitMsInput = document.getElementById('postSaveWaitMs');
const anomalyAutoPauseEnabled = document.getElementById('anomalyAutoPauseEnabled');
const pauseOnSettingsChange = document.getElementById('pauseOnSettingsChange');
const soundAlertsEnabled = document.getElementById('soundAlertsEnabled');
const pauseOnSettingsChangeRow = document.getElementById('pauseOnSettingsChangeRow');
const anomalyMinSample = document.getElementById('anomalyMinSample');
const anomalyErrorRatePct = document.getElementById('anomalyErrorRatePct');
const anomalyConsecutiveTeamNotFound = document.getElementById('anomalyConsecutiveTeamNotFound');
const anomalyReceiverErrorsInWindow = document.getElementById('anomalyReceiverErrorsInWindow');
const anomalyWindowSize = document.getElementById('anomalyWindowSize');
const autoPauseModal = document.getElementById('autoPauseModal');
const autoPauseReason = document.getElementById('autoPauseReason');
const autoPauseCloseBtn = document.getElementById('autoPauseCloseBtn');
const autoPauseResumeBtn = document.getElementById('autoPauseResumeBtn');
const setOutputFileBtn = document.getElementById('setOutputFileBtn');
const outputFileStatus = document.getElementById('outputFileStatus');

let pages = [];
let inputFileName = '';
let activityLines = [];
let isRunning = false;
let outputFileHandle = null;
let outputCsvRows = [];
let runEntries = [];
let scannedPageUrls = new Set();

const LOG_SESSION_KEY = 'activityLogLines';
const MAX_LOG_LINES = 500;

function formatTs(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString(undefined, { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  } catch {
    return iso;
  }
}

function appendActivityLine(entry) {
  const line = document.createElement('div');
  line.className = `log-line level-${entry.level || 'info'}`;
  const ts = formatTs(entry.timestamp || new Date().toISOString());
  const details = entry.details ? ` — ${entry.details}` : '';
  line.textContent = `[${ts}] [${(entry.level || 'info').toUpperCase()}] ${entry.message || ''}${details}`;
  activityLogEl.insertBefore(line, activityLogEl.firstChild);

  activityLines.unshift({
    text: `[${entry.timestamp || new Date().toISOString()}] [${(entry.level || 'info').toUpperCase()}] ${entry.message || ''}${details}`
  });
  while (activityLogEl.children.length > MAX_LOG_LINES) {
    activityLogEl.removeChild(activityLogEl.lastChild);
  }
  while (activityLines.length > MAX_LOG_LINES) activityLines.pop();
  persistActivityLog();
}

function persistActivityLog() {
  const slice = activityLines.slice(0, 200).map((x) => x.text);
  chrome.storage.session.set({ [LOG_SESSION_KEY]: slice }).catch(() => {});
}

async function loadActivityLogFromSession() {
  try {
    const { [LOG_SESSION_KEY]: lines } = await chrome.storage.session.get(LOG_SESSION_KEY);
    if (!lines || !lines.length) return;
    activityLogEl.innerHTML = '';
    activityLines = [];
    for (const text of lines) {
      const m = text.match(/^\[([^\]]+)\]\s*\[(\w+)\]\s*(.*)$/);
      const level = m && m[2] ? m[2].toLowerCase() : 'info';
      const line = document.createElement('div');
      line.className = `log-line level-${level}`;
      line.textContent = text;
      activityLogEl.appendChild(line);
      activityLines.push({ text });
    }
  } catch {
    /* ignore */
  }
}

function getSelectedTabId() {
  const v = tabSelect.value;
  if (!v) return null;
  const id = parseInt(v, 10);
  return Number.isFinite(id) ? id : null;
}

async function refreshTabList() {
  const selected = getSelectedTabId();
  const tabs = await chrome.tabs.query({ url: TAB_QUERY_URL });
  tabSelect.innerHTML = '';
  if (!tabs.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No ucalgary.ca tabs open';
    tabSelect.appendChild(opt);
    return;
  }
  for (const t of tabs) {
    const opt = document.createElement('option');
    opt.value = String(t.id);
    const title = (t.title || '').slice(0, 60);
    opt.textContent = `${title || 'Tab'} — ${(t.url || '').slice(0, 80)}`;
    tabSelect.appendChild(opt);
  }
  if (selected && tabs.some((t) => t.id === selected)) {
    tabSelect.value = String(selected);
  }
  await syncAllowedOriginFromTab();
}

/* ─── CSV preprocessing ───────────────────────────────────────────────
 * Non-tech-friendly parsing: one team per URL, tolerant of spaces after the
 * comma, optional header row, and surrounding quotes.
 */

function stripQuotes(s) {
  const t = (s || '').trim();
  if (
    t.length >= 2 &&
    ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function splitUrlTeam(line) {
  const idx = line.indexOf(',');
  if (idx === -1) return { page_url: stripQuotes(line), page_teams: '' };
  const url = stripQuotes(line.slice(0, idx));
  // Everything after the first comma is the team; drop any trailing empty columns.
  const team = stripQuotes(line.slice(idx + 1).trim().replace(/,+\s*$/, ''));
  return { page_url: url, page_teams: team };
}

function isHeaderRow(row) {
  const u = (row.page_url || '').toLowerCase();
  const t = (row.page_teams || '').toLowerCase();
  return (
    u === 'page_url' ||
    u === 'url' ||
    u === 'page url' ||
    t === 'page_teams' ||
    t === 'team' ||
    t === 'teams' ||
    t === 'team_name'
  );
}

function parseCsv(text) {
  const clean = (text || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  const rows = [];
  let checkedHeader = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const row = splitUrlTeam(line);
    if (!checkedHeader) {
      checkedHeader = true;
      if (isHeaderRow(row)) continue;
    }
    if (!row.page_url) continue;
    rows.push(row);
  }
  return rows;
}

/* ─── Targets table (editable preview) ────────────────────────────────── */

function makeTargetRow(url, team) {
  const tr = document.createElement('tr');

  const tdIndex = document.createElement('td');
  tdIndex.className = 'row-index';

  const tdUrl = document.createElement('td');
  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.className = 't-url';
  urlInput.placeholder = 'https://…';
  urlInput.value = url || '';
  tdUrl.appendChild(urlInput);

  const tdTeam = document.createElement('td');
  const teamInput = document.createElement('input');
  teamInput.type = 'text';
  teamInput.className = 't-team';
  teamInput.placeholder = 'Team name';
  teamInput.value = team || '';
  tdTeam.appendChild(teamInput);

  const tdRemove = document.createElement('td');
  tdRemove.className = 'row-remove';
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 't-del';
  del.title = 'Remove row';
  del.textContent = '✕';
  del.addEventListener('click', () => {
    tr.remove();
    if (!targetsBody.querySelector('.t-url')) renderTargetsTable([]);
    renumberTargetRows();
    syncTargetsFromTable();
  });
  tdRemove.appendChild(del);

  tr.appendChild(tdIndex);
  tr.appendChild(tdUrl);
  tr.appendChild(tdTeam);
  tr.appendChild(tdRemove);
  return tr;
}

function renumberTargetRows() {
  const rows = targetsBody.querySelectorAll('tr');
  let i = 0;
  rows.forEach((tr) => {
    const idxCell = tr.querySelector('.row-index');
    if (idxCell) idxCell.textContent = String(++i);
  });
}

function renderTargetsTable(rows) {
  targetsBody.innerHTML = '';
  const list = rows || [];
  if (!list.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'targets-empty';
    td.textContent = 'No pages yet — load a CSV, or use “Add row”.';
    tr.appendChild(td);
    targetsBody.appendChild(tr);
    return;
  }
  list.forEach((r) => targetsBody.appendChild(makeTargetRow(r.page_url, r.page_teams)));
  renumberTargetRows();
}

function readTargetsTable() {
  const out = [];
  targetsBody.querySelectorAll('tr').forEach((tr) => {
    const url = (tr.querySelector('.t-url')?.value || '').trim();
    const team = (tr.querySelector('.t-team')?.value || '').trim();
    tr.classList.toggle('row-invalid', !!url && !/^https?:\/\//i.test(url));
    if (!url) return;
    out.push({ page_url: url, page_teams: team });
  });
  return out;
}

/** Recompute `pages` + counts + toolbar from whatever is currently in the table. */
function syncTargetsFromTable() {
  pages = readTargetsTable();
  const n = pages.length;
  rowSummaryEl.textContent = n ? `${n} page${n === 1 ? '' : 's'}` : '0 pages';
  refreshToolbar();
}

function addTargetRow(url, team) {
  const emptyRow = targetsBody.querySelector('.targets-empty');
  if (emptyRow && emptyRow.parentElement) emptyRow.parentElement.remove();
  targetsBody.appendChild(makeTargetRow(url, team));
  renumberTargetRows();
  syncTargetsFromTable();
}

/* ─── Guardrails / run options ────────────────────────────────────────── */

function parseAllowedOriginInput() {
  const raw = (allowedOriginInput.value || '').trim();
  if (!raw) return 'https://arts.ucalgary.ca';
  try {
    const u = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (u.protocol !== 'https:') return 'https://arts.ucalgary.ca';
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'https://arts.ucalgary.ca';
  }
}

/** Point the "Allowed site" guardrail at whatever tab the user selected. */
async function syncAllowedOriginFromTab() {
  const tid = getSelectedTabId();
  if (!tid) return;
  try {
    const tab = await chrome.tabs.get(tid);
    const u = new URL(tab.url);
    if (u.protocol === 'https:') {
      allowedOriginInput.value = `${u.protocol}//${u.host}`;
      await saveRunOptionsToStorage();
      refreshToolbar();
    }
  } catch {
    /* ignore */
  }
}

function buildGuardrailPayload() {
  return {
    allowedOrigin: parseAllowedOriginInput(),
    pathPrefix: (pathPrefixInput.value || '').trim(),
    maxPages: Math.max(0, parseInt(maxPagesInput.value, 10) || 0),
    maxAssignments: Math.max(0, parseInt(maxAssignmentsInput.value, 10) || 0),
    assignGapMs: Math.max(0, parseInt(assignGapMsInput.value, 10) || 0),
    postSaveWaitMs: Math.max(0, parseInt(postSaveWaitMsInput.value, 10) || 0),
    anomalyAutoPauseEnabled: !!anomalyAutoPauseEnabled.checked,
    pauseOnSettingsChange: !!pauseOnSettingsChange.checked,
    anomalyMinSample: Math.max(0, parseInt(anomalyMinSample.value, 10) || 0),
    anomalyErrorRatePct: Math.max(0, parseInt(anomalyErrorRatePct.value, 10) || 0),
    anomalyConsecutiveTeamNotFound: Math.max(0, parseInt(anomalyConsecutiveTeamNotFound.value, 10) || 0),
    anomalyReceiverErrorsInWindow: Math.max(0, parseInt(anomalyReceiverErrorsInWindow.value, 10) || 0),
    anomalyWindowSize: Math.max(1, parseInt(anomalyWindowSize.value, 10) || 1)
  };
}

async function saveRunOptionsToStorage() {
  const g = buildGuardrailPayload();
  await chrome.storage.local.set({
    renderWaitMs: Math.max(0, parseInt(renderWaitMsInput.value, 10) || 0),
    runMode: getRunMode(),
    guardrailAllowedOrigin: g.allowedOrigin,
    guardrailPathPrefix: g.pathPrefix,
    guardrailMaxPages: g.maxPages,
    guardrailMaxAssignments: g.maxAssignments,
    guardrailAssignGapMs: g.assignGapMs,
    guardrailPostSaveWaitMs: g.postSaveWaitMs,
    anomalyAutoPauseEnabled: g.anomalyAutoPauseEnabled,
    pauseOnSettingsChange: g.pauseOnSettingsChange,
    soundAlertsEnabled: !!soundAlertsEnabled.checked,
    anomalyMinSample: g.anomalyMinSample,
    anomalyErrorRatePct: g.anomalyErrorRatePct,
    anomalyConsecutiveTeamNotFound: g.anomalyConsecutiveTeamNotFound,
    anomalyReceiverErrorsInWindow: g.anomalyReceiverErrorsInWindow,
    anomalyWindowSize: g.anomalyWindowSize
  });
}

/**
 * Run modes replace the old "set page team" / "check page settings"
 * checkboxes. Everyone starts in Block assignment — the mode that never saves
 * pages — whatever the old checkboxes said.
 */
async function migrateToRunModes() {
  const key = 'runModesMigrationV1';
  const { [key]: done } = await chrome.storage.local.get(key);
  if (done) return;
  await chrome.storage.local.remove(['assignPageTeam', 'captureNodeSettings']);
  await chrome.storage.local.set({ runMode: 'blocks', [key]: true });
  appendActivityLine({
    level: 'warn',
    message: 'New: choose what each run does under "Choose what to do"',
    details: 'Runs now do one job each. Starting in Block assignment, which never saves pages.',
    timestamp: new Date().toISOString()
  });
}

function getRunMode() {
  return RUN_MODES.includes(runModeSelect.value) ? runModeSelect.value : 'blocks';
}

function currentOrigin() {
  return (allowedOriginInput.value || '').trim().replace(/\/+$/, '');
}

function isOverrideLocked() {
  return getRunMode() === 'page_override' && !overrideVerifiedOrigins[currentOrigin()];
}

function updateModeUi() {
  const mode = getRunMode();
  document.querySelectorAll('.mode-hint').forEach((el) => {
    el.classList.toggle('active', el.dataset.mode === mode);
  });
  testHint.textContent =
    mode === 'blocks'
      ? 'Test does the first block of the first page.'
      : mode === 'capture'
        ? 'Test reads the first page.'
        : 'Test saves the first page only.';
  pauseOnSettingsChangeRow.hidden = mode !== 'page_override';
  refreshToolbar();
}

async function loadRunOptionsFromStorage() {
  const data = await chrome.storage.local.get([
    'renderWaitMs',
    'runMode',
    OVERRIDE_VERIFIED_KEY,
    'guardrailAllowedOrigin',
    'guardrailPathPrefix',
    'guardrailMaxPages',
    'guardrailMaxAssignments',
    'guardrailAssignGapMs',
    'guardrailPostSaveWaitMs',
    'anomalyAutoPauseEnabled',
    'pauseOnSettingsChange',
    'soundAlertsEnabled',
    'anomalyMinSample',
    'anomalyErrorRatePct',
    'anomalyConsecutiveTeamNotFound',
    'anomalyReceiverErrorsInWindow',
    'anomalyWindowSize'
  ]);
  if (typeof data.renderWaitMs === 'number') renderWaitMsInput.value = String(data.renderWaitMs);
  // Default (and anything unknown, incl. installs from before run modes) is
  // the mode that never saves pages.
  runModeSelect.value = RUN_MODES.includes(data.runMode) ? data.runMode : 'blocks';
  const verified = data[OVERRIDE_VERIFIED_KEY];
  overrideVerifiedOrigins = verified && typeof verified === 'object' ? verified : {};
  updateModeUi();
  if (typeof data.guardrailAllowedOrigin === 'string' && data.guardrailAllowedOrigin) {
    allowedOriginInput.value = data.guardrailAllowedOrigin;
  } else {
    allowedOriginInput.value = 'https://arts.ucalgary.ca';
  }
  if (typeof data.guardrailPathPrefix === 'string') pathPrefixInput.value = data.guardrailPathPrefix;
  if (typeof data.guardrailMaxPages === 'number') maxPagesInput.value = String(data.guardrailMaxPages);
  if (typeof data.guardrailMaxAssignments === 'number') {
    maxAssignmentsInput.value = String(data.guardrailMaxAssignments);
  }
  if (typeof data.guardrailAssignGapMs === 'number') {
    assignGapMsInput.value = String(data.guardrailAssignGapMs);
  }
  if (typeof data.guardrailPostSaveWaitMs === 'number') {
    postSaveWaitMsInput.value = String(data.guardrailPostSaveWaitMs);
  }
  if (typeof data.anomalyAutoPauseEnabled === 'boolean') {
    anomalyAutoPauseEnabled.checked = data.anomalyAutoPauseEnabled;
  }
  if (typeof data.pauseOnSettingsChange === 'boolean') {
    pauseOnSettingsChange.checked = data.pauseOnSettingsChange;
  }
  if (typeof data.soundAlertsEnabled === 'boolean') {
    soundAlertsEnabled.checked = data.soundAlertsEnabled;
  }
  if (typeof data.anomalyMinSample === 'number') anomalyMinSample.value = String(data.anomalyMinSample);
  if (typeof data.anomalyErrorRatePct === 'number') {
    anomalyErrorRatePct.value = String(data.anomalyErrorRatePct);
  }
  if (typeof data.anomalyConsecutiveTeamNotFound === 'number') {
    anomalyConsecutiveTeamNotFound.value = String(data.anomalyConsecutiveTeamNotFound);
  }
  if (typeof data.anomalyReceiverErrorsInWindow === 'number') {
    anomalyReceiverErrorsInWindow.value = String(data.anomalyReceiverErrorsInWindow);
  }
  if (typeof data.anomalyWindowSize === 'number') {
    anomalyWindowSize.value = String(data.anomalyWindowSize);
  }
}

/* ─── CSV file load ───────────────────────────────────────────────────── */

csvFileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  inputFileName = file.name;
  try {
    const text = await file.text();
    const parsed = parseCsv(text);
    fileSummaryEl.textContent = inputFileName;
    renderTargetsTable(parsed);
    syncTargetsFromTable();
    if (!pages.length) {
      targetsStatus.textContent = 'No usable rows found. Each row needs a URL, a comma, then a team.';
      return;
    }
    await pushPagesToBackground();
    setRunningState(false);
    targetsStatus.textContent = `Loaded ${pages.length} page(s). Edit if needed, then Save targets or Run.`;
    appendActivityLine({
      level: 'info',
      message: `Loaded CSV: ${pages.length} pages`,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    appendActivityLine({
      level: 'error',
      message: `Error reading CSV: ${String(err)}`,
      timestamp: new Date().toISOString()
    });
  }
});

async function pushPagesToBackground() {
  await saveRunOptionsToStorage();
  const g = buildGuardrailPayload();
  await chrome.runtime.sendMessage({
    type: 'SET_BLOCKS',
    blocks: pages,
    inputFileName,
    targetTabId: getSelectedTabId(),
    renderWaitMs: Math.max(0, parseInt(renderWaitMsInput.value, 10) || 0),
    runMode: getRunMode(),
    ...g
  });
}

function buildStartRunMessage(mode, limit) {
  const g = buildGuardrailPayload();
  return {
    type: 'START_RUN',
    mode,
    limit: mode === 'test' ? limit || 1 : undefined,
    targetTabId: getSelectedTabId(),
    renderWaitMs: Math.max(0, parseInt(renderWaitMsInput.value, 10) || 0),
    runMode: getRunMode(),
    ...g
  };
}

function refreshToolbar() {
  testRunBtn.disabled = isRunning || !pages.length;
  const locked = isOverrideLocked();
  fullRunBtn.disabled = isRunning || !pages.length || locked;
  fullRunBtn.title = locked
    ? 'Run a clean override Test (1 page) on this site first.'
    : '';
  stopRunBtn.disabled = !isRunning;
  runBadge.textContent = isRunning ? 'Running' : 'Ready';
  runBadge.classList.toggle('running', isRunning);
}

function setRunningState(running) {
  isRunning = running;
  refreshToolbar();
}

function openAutoPauseModal(reason) {
  autoPauseReason.textContent = reason || 'Paused due to anomaly thresholds.';
  autoPauseModal.classList.add('open');
}

/* ─── sound alerts ────────────────────────────────────────────────────── */

let audioCtx = null;

/** Play a short tone sequence: [[frequencyHz, seconds], ...]. Generated, no audio file. */
function playTones(notes) {
  if (!soundAlertsEnabled.checked) return;
  try {
    audioCtx = audioCtx || new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    let t = audioCtx.currentTime + 0.02;
    for (const [freq, dur] of notes) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      t += dur + 0.06;
    }
  } catch {
    /* sound is best-effort */
  }
}

/** Paused: two descending tones, played twice — "needs you". */
function playPauseSound() {
  playTones([[880, 0.22], [587, 0.32], [880, 0.22], [587, 0.32]]);
}

/** Finished: one soft rising chime. */
function playDoneSound() {
  playTones([[523, 0.15], [784, 0.3]]);
}

function closeAutoPauseModal() {
  autoPauseModal.classList.remove('open');
}

/* ─── run analytics ───────────────────────────────────────────────────── */

function isEntryOk(e) {
  return e.status === 'success' || e.status === 'already_set';
}

/** Guardrail declined it on purpose — report it, but never as a failure. */
function isEntrySkipped(e) {
  return (
    e.status === 'skipped_menu_risk' ||
    e.status === 'skipped_wrong_node' ||
    e.status === 'skipped_no_snapshot'
  );
}

function entryType(e) {
  if (e.status === 'skipped_invalid_url') return 'skip';
  if (isEntrySkipped(e)) return 'guard';
  if (e.block_label === '(page settings)') return 'settings';
  if (e.block_label === '(page team)') return 'page';
  return 'block';
}

function resetAnalytics() {
  runEntries = [];
  scannedPageUrls = new Set();
  recomputeAnalytics();
}

function recomputeAnalytics() {
  const blocks = runEntries.filter((e) => entryType(e) === 'block');
  // Guardrail skips are listed under "needs attention" but are not failures.
  const failures = runEntries.filter((e) => !isEntryOk(e) && !isEntrySkipped(e));
  const skips = runEntries.filter(isEntrySkipped);
  const attention = failures.concat(skips);

  statPages.textContent = String(scannedPageUrls.size);
  statBlocks.textContent = String(blocks.length);
  statOk.textContent = String(runEntries.filter(isEntryOk).length);
  statFail.textContent = String(failures.length);

  failuresHeading.textContent = attention.length
    ? `Needs attention (${attention.length})`
    : 'Needs attention';
  copyFailuresBtn.disabled = attention.length === 0;
  renderFailures(attention);
}

function failureChip(type) {
  if (type === 'skip') return { cls: 'type-skip', text: 'Skipped' };
  if (type === 'guard') return { cls: 'type-guard', text: 'Not saved' };
  if (type === 'page') return { cls: 'type-page', text: 'Page team' };
  if (type === 'settings') return { cls: 'type-settings', text: 'Page settings' };
  return { cls: 'type-block', text: 'Block' };
}

function makeLink(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = text;
  return a;
}

function makeFailureRow(e) {
  const type = entryType(e);
  const chipInfo = failureChip(type);

  const row = document.createElement('div');
  row.className = 'failure';

  const chip = document.createElement('span');
  chip.className = `failure-chip ${chipInfo.cls}`;
  chip.textContent = chipInfo.text;

  const main = document.createElement('div');
  main.className = 'failure-main';

  const title = document.createElement('div');
  title.className = 'failure-title';
  const labelText =
    type === 'skip'
      ? 'Page skipped (outside allowed site)'
      : type === 'guard'
        ? 'Page team not set — page left untouched on purpose'
        : type === 'settings'
          ? e.status === 'node_settings_changed'
            ? 'Page settings CHANGED during the run'
            : e.status === 'public_url_unknown'
              ? 'Fields unchanged, public URL could not be compared'
              : 'Could not read page settings'
          : type === 'page'
          ? 'Page team not set'
          : `Block: ${e.block_label || 'unknown'}`;
  title.textContent = `${labelText} — `;
  const statusSpan = document.createElement('span');
  statusSpan.className = type === 'guard' ? 'failure-status neutral' : 'failure-status';
  statusSpan.textContent = e.status;
  title.appendChild(statusSpan);
  main.appendChild(title);

  const links = document.createElement('div');
  links.className = 'failure-links';
  if (e.page_url) links.appendChild(makeLink(e.page_url, 'Open page'));
  if (e.block_edit_url && e.block_edit_url !== e.page_url) {
    const editLabel =
      type === 'page' || type === 'guard' || type === 'settings' ? 'Open edit form' : 'Open block';
    links.appendChild(makeLink(e.block_edit_url, editLabel));
  }
  if (links.childNodes.length) main.appendChild(links);

  if (e.notes) {
    const notes = document.createElement('div');
    notes.className = 'failure-notes';
    notes.textContent = e.notes;
    main.appendChild(notes);
  }

  row.appendChild(chip);
  row.appendChild(main);
  return row;
}

function renderFailures(failures) {
  failuresList.innerHTML = '';
  if (!failures.length) {
    const empty = document.createElement('div');
    empty.className = 'failures-empty';
    empty.textContent = runEntries.length ? 'No failures so far. ✅' : 'Problems and skipped pages show up here.';
    failuresList.appendChild(empty);
    return;
  }
  for (let i = failures.length - 1; i >= 0; i--) {
    failuresList.appendChild(makeFailureRow(failures[i]));
  }
}

/* ─── output.csv (live file + on-demand download) ─────────────────────── */

const NODE_SETTING_KEYS = [
  'title',
  'provide_menu_link',
  'menu_link_title',
  'parent_link',
  'weight',
  'enable_in_menu',
  'auto_url_alias',
  'url_alias',
  'public_url',
  'teams',
  'has_target_team'
];
const OUTPUT_CSV_KEYS = [
  'page_title',
  'page_url',
  'page_team',
  'blocks_no_team_before',
  'blocks_no_team_after',
  'page_team_status',
  'node_settings_status',
  'node_changes',
  ...NODE_SETTING_KEYS.flatMap((k) => [`${k}_before`, `${k}_after`])
];

function formatOutputCsvRow(row) {
  return OUTPUT_CSV_KEYS
    .map((k) => {
      const raw = row && row[k] != null ? row[k] : '';
      return `"${String(raw).replace(/"/g, '""')}"`;
    })
    .join(',');
}

async function writeOutputCsvToFile() {
  if (!outputFileHandle) return;
  const header = OUTPUT_CSV_KEYS.join(',');
  const lines = [header, ...outputCsvRows.map(formatOutputCsvRow)];
  try {
    const writable = await outputFileHandle.createWritable();
    await writable.write(lines.join('\n') + '\n');
    await writable.close();
  } catch (e) {
    appendActivityLine({
      level: 'error',
      message: `Output file write failed: ${String(e)}`,
      timestamp: new Date().toISOString()
    });
  }
}

setOutputFileBtn.addEventListener('click', async () => {
  try {
    outputFileHandle = await window.showSaveFilePicker({
      suggestedName: 'output.csv',
      types: [{ description: 'CSV files', accept: { 'text/csv': ['.csv'] } }]
    });
    outputFileStatus.textContent = outputFileHandle.name;
    appendActivityLine({
      level: 'success',
      message: `Output file set: ${outputFileHandle.name}`,
      timestamp: new Date().toISOString()
    });
  } catch (e) {
    if (e.name !== 'AbortError') {
      appendActivityLine({
        level: 'error',
        message: `Failed to pick output file: ${String(e)}`,
        timestamp: new Date().toISOString()
      });
    }
  }
});

/* ─── option change listeners ─────────────────────────────────────────── */

renderWaitMsInput.addEventListener('change', () => saveRunOptionsToStorage());
runModeSelect.addEventListener('change', () => {
  updateModeUi();
  saveRunOptionsToStorage();
});
allowedOriginInput.addEventListener('change', () => refreshToolbar());

[
  allowedOriginInput,
  pathPrefixInput,
  maxPagesInput,
  maxAssignmentsInput,
  assignGapMsInput,
  postSaveWaitMsInput,
  anomalyAutoPauseEnabled,
  pauseOnSettingsChange,
  anomalyMinSample,
  anomalyErrorRatePct,
  anomalyConsecutiveTeamNotFound,
  anomalyReceiverErrorsInWindow,
  anomalyWindowSize
].forEach((el) => el.addEventListener('change', () => saveRunOptionsToStorage()));

soundAlertsEnabled.addEventListener('change', () => {
  saveRunOptionsToStorage();
  if (soundAlertsEnabled.checked) playDoneSound(); // preview
});

// Browsers only let a page play sound after a click on it: unlock audio on the
// first click so a pause later in an unattended run can still be heard.
document.addEventListener(
  'pointerdown',
  () => {
    try {
      audioCtx = audioCtx || new AudioContext();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch {
      /* ignore */
    }
  },
  { once: true }
);

tabSelect.addEventListener('change', () => {
  syncAllowedOriginFromTab();
});

/* ─── targets table events ────────────────────────────────────────────── */

targetsBody.addEventListener('input', (e) => {
  if (e.target && (e.target.classList.contains('t-url') || e.target.classList.contains('t-team'))) {
    syncTargetsFromTable();
  }
});

addTargetBtn.addEventListener('click', () => {
  addTargetRow('', '');
  targetsStatus.textContent = 'Added an empty row.';
});

saveTargetsBtn.addEventListener('click', async () => {
  syncTargetsFromTable();
  renderTargetsTable(pages); // normalise (drops blank rows, re-numbers)
  syncTargetsFromTable();
  await pushPagesToBackground();
  targetsStatus.textContent = pages.length
    ? `Saved ${pages.length} target(s).`
    : 'No targets to save — add at least one URL.';
  appendActivityLine({
    level: 'success',
    message: `Targets saved: ${pages.length} page(s)`,
    timestamp: new Date().toISOString()
  });
});

downloadCleanCsvBtn.addEventListener('click', () => {
  const rows = readTargetsTable();
  if (!rows.length) {
    targetsStatus.textContent = 'Nothing to download — add at least one URL.';
    return;
  }
  const header = 'page_url,team_name';
  const lines = [header];
  for (const r of rows) {
    const url = `"${String(r.page_url).replace(/"/g, '""')}"`;
    const team = `"${String(r.page_teams).replace(/"/g, '""')}"`;
    lines.push(`${url},${team}`);
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'targets_cleaned.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  targetsStatus.textContent = `Downloaded ${rows.length} cleaned row(s).`;
});

/* ─── run controls ────────────────────────────────────────────────────── */

addCurrentTabBtn.addEventListener('click', async () => {
  const tid = getSelectedTabId();
  if (!tid) {
    targetsStatus.textContent = 'Pick a site tab first (step 2).';
    return;
  }
  try {
    const tab = await chrome.tabs.get(tid);
    if (!tab.url) {
      targetsStatus.textContent = 'That tab has no URL.';
      return;
    }
    addTargetRow(tab.url, '');
    targetsStatus.textContent = 'Added the selected tab. Fill in its team, then Save targets.';
  } catch (e) {
    targetsStatus.textContent = `Could not read the tab: ${String(e)}`;
  }
});

function confirmPageSaving(kind) {
  const mode = getRunMode();
  if (mode === 'page_override') {
    return window.confirm(
      `Page assignment (override) — ${kind}\n\n` +
        'This SAVES pages, including ones with "Provide a menu link" or "Generate automatic URL alias" on. ' +
        'Drupal may re-create deleted menu links or rebuild URLs, and that cannot be undone automatically.\n\n' +
        'The run pauses at the first page whose settings or URL changed. Continue?'
    );
  }
  if (mode === 'page_safe') {
    return window.confirm(
      `Page assignment (safe) — ${kind}\n\nThis saves pages that have no menu link and no automatic URL alias. Continue?`
    );
  }
  return true;
}

testRunBtn.addEventListener('click', async () => {
  syncTargetsFromTable();
  if (!pages.length) return;
  if (!confirmPageSaving('test, 1 page')) return;
  currentRun = { mode: getRunMode(), kind: 'test', origin: currentOrigin() };
  outputCsvRows = [];
  downloadSettingsBtn.disabled = true;
  resetAnalytics();
  await pushPagesToBackground();
  chrome.runtime.sendMessage(buildStartRunMessage('test', 1));
  setRunningState(true);
  writeOutputCsvToFile();
});

fullRunBtn.addEventListener('click', async () => {
  syncTargetsFromTable();
  if (!pages.length) return;
  if (isOverrideLocked()) return;
  if (!confirmPageSaving(`all ${pages.length} pages`)) return;
  currentRun = { mode: getRunMode(), kind: 'full', origin: currentOrigin() };
  outputCsvRows = [];
  downloadSettingsBtn.disabled = true;
  resetAnalytics();
  await pushPagesToBackground();
  chrome.runtime.sendMessage(buildStartRunMessage('full'));
  setRunningState(true);
  writeOutputCsvToFile();
});

downloadLogBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'DOWNLOAD_LOG' });
});

downloadSettingsBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'DOWNLOAD_NODE_SETTINGS' });
});

downloadOutputBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'DOWNLOAD_OUTPUT_LOG' });
});

stopRunBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'STOP_RUN' });
});

copyFailuresBtn.addEventListener('click', async () => {
  const failures = runEntries.filter((e) => !isEntryOk(e));
  if (!failures.length) return;
  const lines = failures.map((e) => {
    const t = entryType(e);
    const kind =
      t === 'page' ? 'Page team' : t === 'guard' ? 'Not saved (guardrail)' : t === 'skip' ? 'Skipped' : e.block_label || 'Block';
    const parts = [e.status, kind, e.page_url];
    if (e.block_edit_url && e.block_edit_url !== e.page_url) parts.push(e.block_edit_url);
    if (e.notes) parts.push(`(${e.notes})`);
    return parts.filter(Boolean).join(' | ');
  });
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    appendActivityLine({
      level: 'success',
      message: `Copied ${lines.length} failed item(s) to clipboard`,
      timestamp: new Date().toISOString()
    });
  } catch (e) {
    appendActivityLine({
      level: 'error',
      message: `Copy failed: ${String(e)}`,
      timestamp: new Date().toISOString()
    });
  }
});

refreshTabsBtn.addEventListener('click', refreshTabList);

copyActivityBtn.addEventListener('click', async () => {
  const text = [...activityLogEl.querySelectorAll('.log-line')]
    .map((el) => el.textContent)
    .reverse()
    .join('\n');
  try {
    await navigator.clipboard.writeText(text || activityLines.map((x) => x.text).join('\n'));
    appendActivityLine({
      level: 'success',
      message: 'Activity log copied to clipboard',
      timestamp: new Date().toISOString()
    });
  } catch (e) {
    appendActivityLine({
      level: 'error',
      message: `Copy failed: ${String(e)}`,
      timestamp: new Date().toISOString()
    });
  }
});

clearActivityBtn.addEventListener('click', async () => {
  activityLogEl.innerHTML = '';
  activityLines = [];
  await chrome.storage.session.remove(LOG_SESSION_KEY);
  appendActivityLine({
    level: 'info',
    message: 'Activity log cleared',
    timestamp: new Date().toISOString()
  });
});

autoPauseCloseBtn.addEventListener('click', () => {
  closeAutoPauseModal();
});

autoPauseResumeBtn.addEventListener('click', () => {
  closeAutoPauseModal();
  setRunningState(true);
  const g = buildGuardrailPayload();
  // Send the current pause settings so "untick and resume" takes effect.
  chrome.runtime.sendMessage({
    type: 'RESUME_AUTO_PAUSE_PHASE2',
    pauseOnSettingsChange: g.pauseOnSettingsChange,
    anomalyAutoPauseEnabled: g.anomalyAutoPauseEnabled,
    anomalyMinSample: g.anomalyMinSample,
    anomalyErrorRatePct: g.anomalyErrorRatePct,
    anomalyConsecutiveTeamNotFound: g.anomalyConsecutiveTeamNotFound,
    anomalyReceiverErrorsInWindow: g.anomalyReceiverErrorsInWindow,
    anomalyWindowSize: g.anomalyWindowSize
  });
});

/* ─── messages from background ────────────────────────────────────────── */

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'LOG_ENTRY' && msg.entry) {
    appendActivityLine(msg.entry);
  }
  if (msg.type === 'RUN_ENTRY' && msg.entry) {
    runEntries.push(msg.entry);
    recomputeAnalytics();
  }
  if (msg.type === 'AUTO_PAUSED_PHASE2') {
    setRunningState(false);
    openAutoPauseModal(msg.reason || '');
    playPauseSound();
    appendActivityLine({
      level: 'warn',
      message: `Auto-paused — ${msg.reason || 'threshold reached'}`,
      timestamp: new Date().toISOString()
    });
  }
  if (msg.type === 'PROGRESS_UPDATE') {
    const { currentIndex, total, successCount, errorCount, lastEntry, pageIndex, pageTotal } = msg;
    downloadLogBtn.disabled = total === 0;
    downloadOutputBtn.disabled = true;
    if (lastEntry) {
      appendActivityLine({
        level:
          lastEntry.status === 'success' || lastEntry.status === 'already_set'
            ? 'success'
            : lastEntry.status === 'error'
              ? 'error'
              : 'warn',
        message: `Block ${lastEntry.block_label || 'unknown'} — ${lastEntry.status}`,
        details: `${lastEntry.page_url || ''} ${lastEntry.notes || ''}`.trim(),
        timestamp: lastEntry.timestamp || new Date().toISOString()
      });
    }
    const pagePart = pageTotal ? `Page ${pageIndex}/${pageTotal} — ` : '';
    appendActivityLine({
      level: 'info',
      message: `${pagePart}block ${currentIndex}/${total} (ok: ${successCount}, err: ${errorCount})`,
      timestamp: new Date().toISOString()
    });
  }
  if (msg.type === 'PAGE_SUMMARY_UPDATE' && msg.summary) {
    outputCsvRows.push(msg.summary);
    downloadSettingsBtn.disabled = false;
    if (msg.summary.page_url) scannedPageUrls.add(msg.summary.page_url);
    recomputeAnalytics();
    writeOutputCsvToFile();
  }
  if (msg.type === 'RUN_COMPLETE') {
    const { total, pageCount, successCount, errorCount } = msg;
    setRunningState(false);
    maybeUnlockOverride();
    downloadLogBtn.disabled = total === 0;
    downloadOutputBtn.disabled = pageCount === 0;
    downloadSettingsBtn.disabled = pageCount === 0;
    playDoneSound();
    const pagesPart = typeof pageCount === 'number' ? `${pageCount} page(s), ` : '';
    appendActivityLine({
      level: 'success',
      message: `Run complete. ${pagesPart}${total} row(s): ok ${successCount}, other ${errorCount}`,
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * Override Run all unlocks per site only after a 1-page override test that
 * really saved a page and found its settings and URL unchanged.
 */
function maybeUnlockOverride() {
  const run = currentRun;
  currentRun = null;
  if (!run || run.mode !== 'page_override' || run.kind !== 'test' || !run.origin) return;
  const clean =
    outputCsvRows.length > 0 &&
    outputCsvRows.every((r) => r.node_settings_status === 'unchanged') &&
    outputCsvRows.some((r) => r.page_team_status === 'success');
  if (!clean) {
    appendActivityLine({
      level: 'warn',
      message: 'Override Run all still locked for this site',
      details:
        'Needs a 1-page test that saved a page (page team "success") with settings and URL unchanged. ' +
        'Pick a page that does not have the team yet.',
      timestamp: new Date().toISOString()
    });
    return;
  }
  overrideVerifiedOrigins[run.origin] = new Date().toISOString();
  chrome.storage.local.set({ [OVERRIDE_VERIFIED_KEY]: overrideVerifiedOrigins }).catch(() => {});
  appendActivityLine({
    level: 'success',
    message: `Override Run all unlocked for ${run.origin}`,
    details: 'The test saved a page and its settings and URL did not change.',
    timestamp: new Date().toISOString()
  });
  refreshToolbar();
}

/* ─── page finder: pages missing a team (read-only) ───────────────────── */

const finderTeam = document.getElementById('finderTeam');
const finderLoadTeamsBtn = document.getElementById('finderLoadTeamsBtn');
const finderPublished = document.getElementById('finderPublished');
const finderPath = document.getElementById('finderPath');
const finderBatch = document.getElementById('finderBatch');
const finderRunBtn = document.getElementById('finderRunBtn');
const finderStatus = document.getElementById('finderStatus');
const finderResultRow = document.getElementById('finderResultRow');
const finderDownloadBtn = document.getElementById('finderDownloadBtn');
const finderLoadBtn = document.getElementById('finderLoadBtn');

/** Last result: { origin, team, rows: [{nid,title,url}], batches: [[row…]…] } */
let finderResult = null;
let finderBusy = false;

function sendToSiteTab(message) {
  const tabId = getSelectedTabId();
  if (tabId == null) return Promise.resolve({ ok: false, error: 'Pick the site tab in step 2 first.' });
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: `${chrome.runtime.lastError.message} — reload the site tab and try again.` });
        return;
      }
      resolve(res || { ok: false, error: 'No answer from the site tab.' });
    });
  });
}

function setFinderBusy(busy) {
  finderBusy = busy;
  finderLoadTeamsBtn.disabled = busy;
  finderRunBtn.disabled = busy || !finderTeam.value;
}

finderLoadTeamsBtn.addEventListener('click', async () => {
  setFinderBusy(true);
  finderStatus.textContent = 'Loading teams…';
  const res = await sendToSiteTab({ type: 'LIST_CONTENT_TEAMS' });
  setFinderBusy(false);
  if (!res.ok || !res.teams || !res.teams.length) {
    finderStatus.textContent = res.error || 'No teams found on this site’s content list.';
    return;
  }
  finderTeam.innerHTML = '<option value="">Choose a team</option>';
  for (const t of res.teams) {
    const o = document.createElement('option');
    o.value = t.value;
    o.textContent = t.text;
    finderTeam.appendChild(o);
  }
  finderStatus.textContent = `${res.teams.length} teams on ${res.origin}.`;
  fillExportTeams(res.teams);
});

finderTeam.addEventListener('change', () => setFinderBusy(finderBusy));

function batchRows(rows, size) {
  const out = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

function finderPathMatches(url, prefix) {
  const p = (prefix || '').trim();
  if (!p || p === '/') return true;
  const want = `/${p.replace(/^\/+|\/+$/g, '').toLowerCase()}`;
  try {
    const path = new URL(url).pathname.toLowerCase();
    return path === want || path.startsWith(`${want}/`);
  } catch (e) {
    return false;
  }
}

finderRunBtn.addEventListener('click', async () => {
  const teamValue = finderTeam.value;
  const team = finderTeam.selectedOptions[0] ? finderTeam.selectedOptions[0].textContent : '';
  if (!teamValue) return;
  setFinderBusy(true);
  finderResult = null;
  finderResultRow.hidden = true;
  finderStatus.textContent = 'Reading the content list…';
  const res = await sendToSiteTab({
    type: 'FIND_PAGES_MISSING_TEAM',
    teamValue,
    publishedOnly: finderPublished.checked
  });
  setFinderBusy(false);
  if (!res.ok) {
    finderStatus.textContent = `Couldn’t read the content list: ${res.error}`;
    return;
  }
  const rows = res.missing
    .filter((r) => finderPathMatches(r.url, finderPath.value))
    .sort((a, b) => a.url.localeCompare(b.url));
  const size = Math.max(1, parseInt(finderBatch.value, 10) || 50);
  finderResult = { origin: res.origin, team, rows, batches: batchRows(rows, size) };
  const pathNote = finderPath.value.trim() && finderPath.value.trim() !== '/' ? ` under ${finderPath.value.trim()}` : '';
  finderStatus.textContent =
    `${rows.length} page(s)${pathNote} missing “${team}” — ${res.total} basic pages, ${res.withTeam} already have it.` +
    (rows.length ? ` ${finderResult.batches.length} batch(es) of up to ${size}.` : '');
  finderResultRow.hidden = !rows.length;
  appendActivityLine({
    level: 'info',
    message: `Page finder: ${rows.length} page(s) missing ${team}`,
    details: `${res.origin} — ${res.total} pages, ${res.withTeam} with the team`,
    timestamp: new Date().toISOString()
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'FINDER_PROGRESS' && finderBusy) {
    finderStatus.textContent = `Reading ${msg.label}: list page ${msg.listPage}, ${msg.found} found…`;
  }
});

const csvQuote = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;

function finderFileStem() {
  const host = new URL(finderResult.origin).hostname.split('.')[0];
  const team = finderResult.team.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  return `${host}_${team}`;
}

function downloadText(filename, text) {
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
  chrome.downloads.download({ url, filename, saveAs: false }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
}

/** Node edit URL rows: the run goes straight to each page's edit form. */
function finderBatchCsv(batch) {
  return ['page_url,team_name', ...batch.map((r) => `${csvQuote(`${finderResult.origin}/node/${r.nid}/edit`)},${csvQuote(finderResult.team)}`)].join('\r\n');
}

finderDownloadBtn.addEventListener('click', () => {
  if (!finderResult || !finderResult.rows.length) return;
  const stem = finderFileStem();
  finderResult.batches.forEach((b, i) => {
    downloadText(`${stem}_batch_${String(i + 1).padStart(2, '0')}.csv`, finderBatchCsv(b));
  });
  const report = [
    'node_id,title,public_url,edit_url,team',
    ...finderResult.rows.map((r) =>
      [r.nid, r.title, r.url, `${finderResult.origin}/node/${r.nid}/edit`, finderResult.team].map(csvQuote).join(',')
    )
  ].join('\r\n');
  downloadText(`${stem}_missing_list.csv`, report);
  finderStatus.textContent += ` Downloaded ${finderResult.batches.length} batch file(s) + ${stem}_missing_list.csv.`;
});

finderLoadBtn.addEventListener('click', () => {
  if (!finderResult || !finderResult.batches.length) return;
  const rows = finderResult.batches[0].map((r) => ({
    page_url: `${finderResult.origin}/node/${r.nid}/edit`,
    page_teams: finderResult.team
  }));
  renderTargetsTable(rows);
  syncTargetsFromTable();
  fileSummaryEl.textContent = `Page finder — batch 1 of ${finderResult.batches.length}`;
  targetsStatus.textContent = `Loaded ${rows.length} page(s). Save to keep them.`;
});

/* ─── export pages + save their edit-form HTML (read-only) ───────────── */

const exportTeam = document.getElementById('exportTeam');
const exportLoadTeamsBtn = document.getElementById('exportLoadTeamsBtn');
const exportPublished = document.getElementById('exportPublished');
const exportPath = document.getElementById('exportPath');
const exportRunBtn = document.getElementById('exportRunBtn');
const exportStatus = document.getElementById('exportStatus');
const exportResultRow = document.getElementById('exportResultRow');
const exportCsvBtn = document.getElementById('exportCsvBtn');
const exportHtmlBtn = document.getElementById('exportHtmlBtn');
const exportStopBtn = document.getElementById('exportStopBtn');

const HTML_FETCH_CONCURRENCY = 3;

/** { origin, team, header: [...], rows: [{cells, nid, title, alias, editUrl}] } */
let exportResult = null;
let exportBusy = false;
let exportStopRequested = false;

function fillExportTeams(teams) {
  const keep = exportTeam.value;
  exportTeam.innerHTML = '<option value="">Any team</option>';
  for (const t of teams) {
    const o = document.createElement('option');
    o.value = t.value;
    o.textContent = t.text;
    exportTeam.appendChild(o);
  }
  exportTeam.value = keep;
}

function setExportBusy(busy) {
  exportBusy = busy;
  exportLoadTeamsBtn.disabled = busy;
  exportRunBtn.disabled = busy;
  exportCsvBtn.disabled = busy;
  exportHtmlBtn.disabled = busy;
  exportStopBtn.hidden = !busy || exportResultRow.hidden;
}

exportLoadTeamsBtn.addEventListener('click', async () => {
  setExportBusy(true);
  exportStatus.textContent = 'Loading teams…';
  const res = await sendToSiteTab({ type: 'LIST_CONTENT_TEAMS' });
  setExportBusy(false);
  if (!res.ok || !res.teams || !res.teams.length) {
    exportStatus.textContent = res.error || 'No teams found on this site’s content list.';
    return;
  }
  fillExportTeams(res.teams);
  exportStatus.textContent = `${res.teams.length} teams on ${res.origin}.`;
});

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
function parseCsvRecords(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

function exportColumn(header, ...names) {
  const lower = header.map((h) => h.trim().toLowerCase());
  for (const n of names) {
    const i = lower.indexOf(n);
    if (i !== -1) return i;
  }
  return -1;
}

exportRunBtn.addEventListener('click', async () => {
  const teamValue = exportTeam.value;
  const team = teamValue && exportTeam.selectedOptions[0] ? exportTeam.selectedOptions[0].textContent : '';
  setExportBusy(true);
  exportResult = null;
  exportResultRow.hidden = true;
  exportStatus.textContent = 'Exporting the content list…';
  const res = await sendToSiteTab({ type: 'EXPORT_CONTENT_CSV', teamValue, publishedOnly: exportPublished.checked });
  setExportBusy(false);
  if (!res.ok) {
    exportStatus.textContent = `Couldn’t export: ${res.error}`;
    return;
  }
  const records = parseCsvRecords(res.csv);
  const header = records.shift() || [];
  const nidCol = exportColumn(header, 'node id', 'nid', 'id');
  if (nidCol === -1) {
    exportStatus.textContent = `The export has no “Node ID” column (columns: ${header.join(', ')}).`;
    return;
  }
  const titleCol = exportColumn(header, 'title');
  const aliasCol = exportColumn(header, 'page alias', 'alias', 'url', 'path');
  // The export applies the Teams filter but not Content type / Published, so filter here.
  const typeCol = exportColumn(header, 'content type', 'type');
  const statusCol = exportColumn(header, 'status');
  const seen = new Set();
  const rows = [];
  let otherType = 0;
  let unpublished = 0;
  for (const cells of records) {
    const nid = String(cells[nidCol] || '').trim();
    if (!/^\d+$/.test(nid) || seen.has(nid)) continue;
    if (typeCol !== -1 && String(cells[typeCol]).trim().toLowerCase() !== 'basic page') {
      otherType += 1;
      continue;
    }
    if (exportPublished.checked && statusCol !== -1 && String(cells[statusCol]).trim().toLowerCase() !== 'published') {
      unpublished += 1;
      continue;
    }
    seen.add(nid);
    const alias = aliasCol === -1 ? '' : String(cells[aliasCol] || '').trim();
    if (aliasCol !== -1 && !finderPathMatches(alias || `${res.origin}/node/${nid}`, exportPath.value)) continue;
    rows.push({
      cells,
      nid,
      title: titleCol === -1 ? '' : cells[titleCol],
      alias,
      editUrl: `${res.origin}/node/${nid}/edit`
    });
  }
  exportResult = { origin: res.origin, team, header, rows };
  const pathNote = exportPath.value.trim() && exportPath.value.trim() !== '/' ? ` under ${exportPath.value.trim()}` : '';
  const skipped = [otherType && `${otherType} not basic pages`, unpublished && `${unpublished} unpublished`].filter(Boolean);
  exportStatus.textContent =
    `${rows.length} page(s)${pathNote}${team ? ` with ${team}` : ''} in the export` +
    (skipped.length ? ` (left out: ${skipped.join(', ')}).` : '.');
  exportResultRow.hidden = !rows.length;
  appendActivityLine({
    level: 'info',
    message: `Page export: ${rows.length} page(s)${team ? ` with ${team}` : ''}${pathNote}`,
    timestamp: new Date().toISOString()
  });
});

function exportFileStem() {
  const host = new URL(exportResult.origin).hostname.split('.')[0];
  const team = exportResult.team ? `_${exportResult.team.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}` : '';
  return `${host}${team}_pages_${new Date().toISOString().slice(0, 10)}`;
}

exportCsvBtn.addEventListener('click', () => {
  if (!exportResult) return;
  const lines = [
    [...exportResult.header, 'Edit URL'].map(csvQuote).join(','),
    ...exportResult.rows.map((r) => [...r.cells, r.editUrl].map(csvQuote).join(','))
  ];
  downloadText(`${exportFileStem()}.csv`, lines.join('\r\n'));
  exportStatus.textContent = `Downloaded ${exportFileStem()}.csv (${exportResult.rows.length} rows).`;
});

/* Minimal zip writer (deflate via CompressionStream) — no library needed. */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

class ZipBuilder {
  constructor() {
    this.parts = [];
    this.central = [];
    this.offset = 0;
  }

  async add(name, text) {
    const data = new TextEncoder().encode(text);
    const nameBytes = new TextEncoder().encode(name);
    const packed = await deflateRaw(data);
    const crc = crc32(data);
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 8, true); // deflate
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, packed.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    this.parts.push(local.buffer, nameBytes, packed);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 8, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, packed.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, this.offset, true);
    this.central.push(cen.buffer, nameBytes);
    this.offset += 30 + nameBytes.length + packed.length;
    this.count = (this.count || 0) + 1;
  }

  blob() {
    const cenSize = this.central.reduce((n, p) => n + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count || 0, true);
    end.setUint16(10, this.count || 0, true);
    end.setUint32(12, cenSize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, end.buffer], { type: 'application/zip' });
  }
}

exportStopBtn.addEventListener('click', () => {
  exportStopRequested = true;
  exportStopBtn.disabled = true;
  exportStatus.textContent += ' Stopping…';
});

exportHtmlBtn.addEventListener('click', async () => {
  if (!exportResult || !exportResult.rows.length) return;
  const rows = exportResult.rows;
  const zip = new ZipBuilder();
  const index = [];
  let done = 0;
  let failed = 0;
  let next = 0;
  exportStopRequested = false;
  exportStopBtn.disabled = false;
  setExportBusy(true);
  exportStatus.textContent = `Saving HTML: 0 / ${rows.length}…`;

  async function worker() {
    while (!exportStopRequested && next < rows.length) {
      const r = rows[next];
      next += 1;
      const path = `/node/${r.nid}/edit`;
      const res = await sendToSiteTab({ type: 'FETCH_EDIT_HTML', path });
      // A redirect (e.g. to the login page) means we did not get the edit form.
      const good = res.ok && res.finalPath === path;
      const file = good ? `node-${r.nid}-edit.html` : '';
      if (good) await zip.add(file, res.html);
      else failed += 1;
      index.push({
        r,
        file,
        status: res.status || 0,
        note: good ? '' : res.error || (res.finalPath && res.finalPath !== path ? `redirected to ${res.finalPath}` : `HTTP ${res.status}`)
      });
      done += 1;
      exportStatus.textContent = `Saving HTML: ${done} / ${rows.length}${failed ? ` (${failed} failed)` : ''}…`;
    }
  }
  await Promise.all(Array.from({ length: Math.min(HTML_FETCH_CONCURRENCY, rows.length) }, worker));

  index.sort((a, b) => Number(a.r.nid) - Number(b.r.nid));
  await zip.add(
    'index.csv',
    '﻿' +
      [
        'node_id,title,public_url,edit_url,file,http_status,note',
        ...index.map((x) => [x.r.nid, x.r.title, x.r.alias, x.r.editUrl, x.file, x.status, x.note].map(csvQuote).join(','))
      ].join('\r\n')
  );
  const name = `${exportFileStem()}_html${exportStopRequested ? '_partial' : ''}.zip`;
  const url = URL.createObjectURL(zip.blob());
  chrome.downloads.download({ url, filename: name, saveAs: false }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  setExportBusy(false);
  exportStatus.textContent =
    `${exportStopRequested ? 'Stopped. ' : ''}Saved ${done - failed} page(s) to ${name}` +
    (failed ? ` — ${failed} failed (see index.csv).` : '.');
  appendActivityLine({
    level: failed ? 'warn' : 'info',
    message: `Page HTML: saved ${done - failed} of ${rows.length}${failed ? `, ${failed} failed` : ''} → ${name}`,
    timestamp: new Date().toISOString()
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'EXPORT_PROGRESS' && exportBusy) {
    exportStatus.textContent = `Exporting the content list… ${Math.round(msg.percentage)}%`;
  }
});

/* ─── init ────────────────────────────────────────────────────────────── */

/** The last run's results are saved: keep its downloads available after a reload. */
async function enableDownloadsFromLastRun() {
  try {
    const key = 'outputPageSummariesV1';
    const { [key]: saved } = await chrome.storage.local.get(key);
    if (Array.isArray(saved) && saved.length) {
      downloadSettingsBtn.disabled = false;
      downloadOutputBtn.disabled = false;
    }
  } catch {
    /* ignore */
  }
}

(async function init() {
  await loadActivityLogFromSession();
  await migrateToRunModes();
  await loadRunOptionsFromStorage();
  await refreshTabList();
  renderTargetsTable([]);
  syncTargetsFromTable();
  await enableDownloadsFromLastRun();
  appendActivityLine({
    level: 'info',
    message: 'Dashboard ready',
    timestamp: new Date().toISOString()
  });
  refreshToolbar();
})();
