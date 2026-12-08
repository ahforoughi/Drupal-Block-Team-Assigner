let pages = [];
let inputFileName = '';
let logEntries = [];
let pageSummaries = [];
let running = false;
let cancelRequested = false;
let runTabId = null;
let renderWaitMs = 1200;
/**
 * What a run does — exactly one job per run:
 *  blocks        assign teams to the page's blocks (never opens the page Edit form)
 *  capture       read the page settings only (read-only)
 *  page_safe     set the page's own team; skip pages with a menu link / auto alias
 *  page_override set the page's own team on every page; pause at the first problem
 */
const RUN_MODES = ['blocks', 'capture', 'page_safe', 'page_override'];
let runMode = 'blocks';

function modeFlags(mode) {
  const m = RUN_MODES.includes(mode) ? mode : 'blocks';
  return {
    assignBlocks: m === 'blocks',
    capture: m !== 'blocks',
    captureOnly: m === 'capture',
    assignPage: m === 'page_safe' || m === 'page_override',
    skipRisky: m !== 'page_override',
    pauseOnProblem: m === 'page_override'
  };
}

const RUN_MODE_LABELS = {
  blocks: 'Block assignment',
  capture: 'Page setting capture (read-only)',
  page_safe: 'Page assignment (safe)',
  page_override: 'Page assignment (override)'
};

const ASSIGN_ALARM = 'assign_continue';
const ASSIGN_BATCH_SIZE = 3;
/** Pause between batches so the service worker can yield (MV3). */
const ASSIGN_ALARM_DELAY_MIN = 4 / 60;

const STORAGE_KEYS = {
  runCancel: 'runCancelV1',
  runActive: 'runActiveV1',
  phase2Chunk: 'phase2ChunkV1',
  autoPausePhase2: 'autoPausePhase2V1',
  outputPageSummaries: 'outputPageSummariesV1'
};

let guardrails = {
  allowedOrigin: 'https://arts.ucalgary.ca',
  pathPrefix: '',
  maxPages: 0,
  maxAssignments: 0,
  assignGapMs: 800,
  postSaveWaitMs: 1200,
  /** Never save a node whose menu link / auto URL alias would be rebuilt. */
  skipMenuRiskPages: true,
  /** Override mode: pause after a page whose settings changed / can't be verified. */
  pauseOnSettingsChange: true,
  anomalyAutoPauseEnabled: true,
  anomalyMinSample: 10,
  anomalyErrorRatePct: 15,
  anomalyConsecutiveTeamNotFound: 3,
  anomalyReceiverErrorsInWindow: 2,
  anomalyWindowSize: 10
};

/** Count as "ok" for progress (block already had the team). */
function isAssignmentOk(status) {
  return status === 'success' || status === 'already_set';
}

/** Deliberately not attempted — a guardrail declined it, not a failure. */
function isAssignmentSkipped(status) {
  if (status === 'skipped_wrong_node' || status === 'skipped_no_snapshot') return true;
  return status === 'skipped_menu_risk';
}

function emitAssignResultLog(status, notes) {
  if (isAssignmentOk(status)) {
    emitLog('success', `Assign result: ${status}`, notes || '');
  } else if (status === 'error') {
    emitLog('error', `Assign result: ${status}`, notes || '');
  } else {
    emitLog('warn', `Assign result: ${status}`, notes || '');
  }
}

function emitLog(level, message, details) {
  const entry = {
    level: level || 'info',
    message: message || '',
    details: details || '',
    timestamp: new Date().toISOString()
  };
  chrome.runtime.sendMessage({ type: 'LOG_ENTRY', entry }).catch(() => {});
}

function emitPageSummary(summary) {
  chrome.runtime.sendMessage({ type: 'PAGE_SUMMARY_UPDATE', summary }).catch(() => {});
  // Persist after every page so exports work mid-run and survive a
  // service-worker restart.
  chrome.storage.local
    .set({ [STORAGE_KEYS.outputPageSummaries]: pageSummaries })
    .catch(() => {});
}

/** This run's page summaries: in-memory copy, or the persisted one if the worker restarted. */
async function getSummariesForExport() {
  let stored = [];
  try {
    const got = await chrome.storage.local.get(STORAGE_KEYS.outputPageSummaries);
    const v = got && got[STORAGE_KEYS.outputPageSummaries];
    if (Array.isArray(v)) stored = v;
  } catch {
    /* ignore */
  }
  return stored.length > pageSummaries.length ? stored : pageSummaries;
}

function csvCell(v) {
  return `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
}

function downloadCsv(filename, header, rows) {
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  const url = `data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFF' + lines.join('\n'))}`;
  chrome.downloads.download({ url, filename, saveAs: true });
}

/** Store a run-log row and stream it to the dashboard for live analytics. */
function recordEntry(entry) {
  logEntries.push(entry);
  chrome.runtime.sendMessage({ type: 'RUN_ENTRY', entry }).catch(() => {});
}

function normalizePathPrefix(prefix) {
  const p = (prefix || '').trim();
  if (!p) return '';
  return p.startsWith('/') ? p : `/${p}`;
}

/**
 * Allowed URL: https only, origin match, optional path prefix on pathname.
 */
function isPageUrlAllowed(urlStr, allowedOrigin, pathPrefix) {
  if (!urlStr || typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (trimmed.toLowerCase().indexOf('javascript:') === 0) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return false;
    const want = new URL(allowedOrigin);
    if (u.origin !== want.origin) return false;
    const prefix = normalizePathPrefix(pathPrefix);
    if (prefix && !u.pathname.startsWith(prefix)) return false;
    return true;
  } catch {
    return false;
  }
}

async function setRunCancelled() {
  await chrome.storage.local.set({ [STORAGE_KEYS.runCancel]: true });
}

async function isRunCancelledStorage() {
  const v = await chrome.storage.local.get(STORAGE_KEYS.runCancel);
  return !!v[STORAGE_KEYS.runCancel];
}

async function clearRunCancelled() {
  await chrome.storage.local.remove(STORAGE_KEYS.runCancel);
}

function mergeGuardrailsFromMsg(msg) {
  if (msg.allowedOrigin && typeof msg.allowedOrigin === 'string') {
    try {
      const o = new URL(msg.allowedOrigin.trim());
      guardrails.allowedOrigin = `${o.protocol}//${o.host}`;
    } catch {
      /* keep previous */
    }
  }
  if (typeof msg.pathPrefix === 'string') guardrails.pathPrefix = msg.pathPrefix;
  if (typeof msg.maxPages === 'number' && msg.maxPages >= 0) guardrails.maxPages = msg.maxPages;
  if (typeof msg.maxAssignments === 'number' && msg.maxAssignments >= 0) {
    guardrails.maxAssignments = msg.maxAssignments;
  }
  if (typeof msg.assignGapMs === 'number' && msg.assignGapMs >= 0) {
    guardrails.assignGapMs = msg.assignGapMs;
  }
  if (typeof msg.postSaveWaitMs === 'number' && msg.postSaveWaitMs >= 0) {
    guardrails.postSaveWaitMs = msg.postSaveWaitMs;
  }
  if (typeof msg.anomalyAutoPauseEnabled === 'boolean') {
    guardrails.anomalyAutoPauseEnabled = msg.anomalyAutoPauseEnabled;
  }
  if (typeof msg.pauseOnSettingsChange === 'boolean') {
    guardrails.pauseOnSettingsChange = msg.pauseOnSettingsChange;
  }
  if (typeof msg.anomalyMinSample === 'number' && msg.anomalyMinSample >= 0) {
    guardrails.anomalyMinSample = msg.anomalyMinSample;
  }
  if (typeof msg.anomalyErrorRatePct === 'number' && msg.anomalyErrorRatePct >= 0) {
    guardrails.anomalyErrorRatePct = msg.anomalyErrorRatePct;
  }
  if (
    typeof msg.anomalyConsecutiveTeamNotFound === 'number' &&
    msg.anomalyConsecutiveTeamNotFound >= 0
  ) {
    guardrails.anomalyConsecutiveTeamNotFound = msg.anomalyConsecutiveTeamNotFound;
  }
  if (
    typeof msg.anomalyReceiverErrorsInWindow === 'number' &&
    msg.anomalyReceiverErrorsInWindow >= 0
  ) {
    guardrails.anomalyReceiverErrorsInWindow = msg.anomalyReceiverErrorsInWindow;
  }
  if (typeof msg.anomalyWindowSize === 'number' && msg.anomalyWindowSize > 0) {
    guardrails.anomalyWindowSize = msg.anomalyWindowSize;
  }
}

function isReceiverErrorStatus(status, notes) {
  if (status !== 'error') return false;
  const n = (notes || '').toLowerCase();
  return n.indexOf('no receiver for assign_team') !== -1;
}

function createAnomalyState() {
  return {
    total: 0,
    errors: 0,
    consecutiveTeamOptionNotFound: 0,
    receiverWindow: []
  };
}

function updateAnomalyState(state, status, notes) {
  const next = state || createAnomalyState();
  // A guardrail skip is an intended outcome — keep it out of the error rate.
  if (isAssignmentSkipped(status)) return next;
  next.total += 1;
  if (!isAssignmentOk(status)) next.errors += 1;
  if (status === 'team_option_not_found') {
    next.consecutiveTeamOptionNotFound += 1;
  } else {
    next.consecutiveTeamOptionNotFound = 0;
  }
  const recv = isReceiverErrorStatus(status, notes) ? 1 : 0;
  next.receiverWindow.push(recv);
  while (next.receiverWindow.length > guardrails.anomalyWindowSize) {
    next.receiverWindow.shift();
  }
  return next;
}

function getAnomalyPauseReason(state) {
  if (!guardrails.anomalyAutoPauseEnabled) return null;
  const minSample = Math.max(0, guardrails.anomalyMinSample);
  if (state.total >= minSample && state.total > 0) {
    const errorRate = (state.errors / state.total) * 100;
    if (errorRate >= guardrails.anomalyErrorRatePct) {
      return `error rate ${errorRate.toFixed(1)}% >= ${guardrails.anomalyErrorRatePct}%`;
    }
  }
  if (
    guardrails.anomalyConsecutiveTeamNotFound > 0 &&
    state.consecutiveTeamOptionNotFound >= guardrails.anomalyConsecutiveTeamNotFound
  ) {
    return `team_option_not_found repeated ${state.consecutiveTeamOptionNotFound} times in a row`;
  }
  if (guardrails.anomalyReceiverErrorsInWindow > 0) {
    const recvCount = state.receiverWindow.reduce((a, b) => a + b, 0);
    if (recvCount >= guardrails.anomalyReceiverErrorsInWindow) {
      return `receiver errors ${recvCount} in last ${state.receiverWindow.length} assignments`;
    }
  }
  return null;
}

chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('dashboard.html');
  const tabs = await chrome.tabs.query({ url: url + '*' });
  if (tabs.length > 0) {
    const t = tabs[0];
    await chrome.tabs.update(t.id, { active: true });
    if (t.windowId != null) {
      await chrome.windows.update(t.windowId, { focused: true });
    }
  } else {
    await chrome.tabs.create({ url });
  }
});

/* ─── message router ──────────────────────────────────────────────── */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SET_BLOCKS') {
    pages = msg.blocks || [];
    inputFileName = msg.inputFileName || '';
    if (msg.targetTabId != null && msg.targetTabId !== '') {
      const tid =
        typeof msg.targetTabId === 'number' ? msg.targetTabId : parseInt(msg.targetTabId, 10);
      runTabId = Number.isFinite(tid) ? tid : null;
    } else {
      runTabId = null;
    }
    if (typeof msg.renderWaitMs === 'number') renderWaitMs = msg.renderWaitMs;
    if (RUN_MODES.includes(msg.runMode)) runMode = msg.runMode;
    mergeGuardrailsFromMsg(msg);
    logEntries = [];
    pageSummaries = [];
    chrome.storage.local.remove(STORAGE_KEYS.outputPageSummaries).catch(() => {});
  }

  if (msg.type === 'START_RUN') {
    if (running || !pages.length) return;
    (async () => {
      try {
        const chunk = await chrome.storage.local.get(STORAGE_KEYS.phase2Chunk);
        if (chunk[STORAGE_KEYS.phase2Chunk]) {
          emitLog(
            'error',
            'Run blocked',
            'A run is in progress. Wait for it to finish or use Stop, then retry.'
          );
          return;
        }
        running = true;
        cancelRequested = false;
        await clearRunCancelled();
        await chrome.storage.local.set({ [STORAGE_KEYS.runActive]: true });
        if (msg.targetTabId != null && msg.targetTabId !== '') {
          const tid =
            typeof msg.targetTabId === 'number' ? msg.targetTabId : parseInt(msg.targetTabId, 10);
          if (Number.isFinite(tid)) runTabId = tid;
        }
        if (typeof msg.renderWaitMs === 'number') renderWaitMs = msg.renderWaitMs;
        if (RUN_MODES.includes(msg.runMode)) runMode = msg.runMode;
        mergeGuardrailsFromMsg(msg);
        const pageLimit = msg.mode === 'test' ? msg.limit || 1 : pages.length;
        const testFirstBlockOnly = msg.mode === 'test';

        const outcome = await runPages(pageLimit, testFirstBlockOnly);
        if (outcome.mode !== 'scheduled') {
          await sendRunComplete(pageLimit);
        }
      } catch (e) {
        emitLog('error', 'Run failed', String(e));
        const chunkNow = await chrome.storage.local.get(STORAGE_KEYS.phase2Chunk);
        if (!chunkNow[STORAGE_KEYS.phase2Chunk]) {
          await sendRunComplete(
            Math.min(msg.mode === 'test' ? msg.limit || 1 : pages.length, pages.length)
          );
        }
      } finally {
        const stillChunked = await chrome.storage.local.get(STORAGE_KEYS.phase2Chunk);
        if (stillChunked[STORAGE_KEYS.phase2Chunk]) {
          /* Still running via alarms — keep running true */
        } else {
          running = false;
          await chrome.storage.local.remove(STORAGE_KEYS.runActive);
        }
      }
    })();
    return;
  }

  if (msg.type === 'RESUME_AUTO_PAUSE_PHASE2') {
    (async () => {
      const { [STORAGE_KEYS.autoPausePhase2]: paused } = await chrome.storage.local.get(
        STORAGE_KEYS.autoPausePhase2
      );
      if (!paused) {
        emitLog('warn', 'Resume auto-pause', 'No paused run found.');
        return;
      }
      if (running) {
        emitLog('warn', 'Resume auto-pause', 'A run is already active.');
        return;
      }
      running = true;
      cancelRequested = false;
      await clearRunCancelled();
      await chrome.storage.local.set({ [STORAGE_KEYS.runActive]: true });
      await chrome.storage.local.remove(STORAGE_KEYS.autoPausePhase2);
      const resumedChunk = paused.phase2Chunk;
      resumedChunk.anomalyState = createAnomalyState();
      // Pick up pause settings changed while paused (e.g. "never pause").
      if (resumedChunk.pauseSettings) Object.assign(guardrails, resumedChunk.pauseSettings);
      mergeGuardrailsFromMsg(msg);
      resumedChunk.pauseSettings = pauseSettingsSnapshot();
      await chrome.storage.local.set({ [STORAGE_KEYS.phase2Chunk]: resumedChunk });
      emitLog('warn', 'Run resumed after auto-pause (anomaly counters reset)', paused.reason || '');
      await runNextChunk();
    })().catch((e) => {
      emitLog('error', 'Resume auto-pause failed', String(e));
      running = false;
      chrome.storage.local.remove(STORAGE_KEYS.runActive).catch(() => {});
    });
    return;
  }

  if (msg.type === 'DOWNLOAD_LOG') {
    downloadLogCsv();
  }

  if (msg.type === 'DOWNLOAD_NODE_SETTINGS') {
    downloadNodeSettingsCsv();
  }

  if (msg.type === 'DOWNLOAD_OUTPUT_LOG') {
    downloadOutputCsv();
  }

  if (msg.type === 'STOP_RUN') {
    cancelRequested = true;
    setRunCancelled();
    running = false;
    chrome.storage.local
      .remove([STORAGE_KEYS.phase2Chunk, STORAGE_KEYS.runActive, STORAGE_KEYS.autoPausePhase2])
      .catch(() => {});
    chrome.alarms.clear(ASSIGN_ALARM).catch(() => {});
    emitLog('warn', 'Run stopped', 'State cleared — you can start a new run.');
  }
});

/* ─── run lifecycle helpers ───────────────────────────────────────── */

/** "N page(s) processed" plus what this mode actually did (blocks vs page teams). */
function runCompleteDetails(pageCount, blockAssignments, flags) {
  if (flags.assignBlocks) return `${pageCount} page(s) processed, ${blockAssignments} block assignment(s).`;
  if (!flags.assignPage) return `${pageCount} page(s) captured.`;
  const count = (st) => pageSummaries.filter((p) => p.page_team_status === st).length;
  return `${pageCount} page(s) processed: ${count('success')} saved with the team, ${count('already_set')} already had it, ${
    pageSummaries.length - count('success') - count('already_set')
  } skipped or failed.`;
}

const PAUSE_SETTING_KEYS = [
  'pauseOnSettingsChange',
  'anomalyAutoPauseEnabled',
  'anomalyMinSample',
  'anomalyErrorRatePct',
  'anomalyConsecutiveTeamNotFound',
  'anomalyReceiverErrorsInWindow',
  'anomalyWindowSize'
];

function pauseSettingsSnapshot() {
  const out = {};
  for (const k of PAUSE_SETTING_KEYS) out[k] = guardrails[k];
  return out;
}

async function sendRunComplete(pageLimit) {
  // `pages` lives in memory and is empty if Chrome restarted the service worker
  // mid-run, so also count the persisted page summaries.
  const summaries = await getSummariesForExport();
  const pageCount = Math.max(Math.min(pageLimit || 0, pages.length), summaries.length);
  const successCount = logEntries.filter((l) => isAssignmentOk(l.status)).length;
  const errorCount = logEntries.filter((l) => !isAssignmentOk(l.status)).length;
  chrome.runtime
    .sendMessage({
      type: 'RUN_COMPLETE',
      total: logEntries.length,
      pageCount,
      successCount,
      errorCount
    })
    .catch(() => {});
}

async function finishRun(pageLimitForMeta) {
  running = false;
  await chrome.storage.local.remove(STORAGE_KEYS.runActive);
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.outputPageSummaries]: pageSummaries });
  } catch {
    /* ignore */
  }
  await sendRunComplete(pageLimitForMeta || pages.length);
}

/* ─── page-by-page orchestration ──────────────────────────────────── */

function buildPageBlocks(blocks, testFirstBlockOnly) {
  const items = [];
  const slice = testFirstBlockOnly ? blocks.slice(0, 1) : blocks;
  for (let bi = 0; bi < slice.length; bi += 1) {
    const block = slice[bi];
    if (block.hasTeam) continue;
    items.push({ blockIndex: bi, block });
  }
  return items;
}

async function runPages(pageLimit, testFirstBlockOnly) {
  const tabId = runTabId;

  if (!tabId) {
    emitLog('error', 'No target tab selected', 'Choose a tab in the dashboard (Target tab) before running.');
    return { mode: 'complete' };
  }

  let pageCount = Math.min(pageLimit, pages.length);
  const maxP = guardrails.maxPages;
  if (maxP > 0 && pageCount > maxP) {
    emitLog('warn', 'Page cap applied', `Processing ${maxP} of ${pageCount} page(s) from input.`);
    pageCount = maxP;
  }

  const slice = pages.slice(0, pageCount);
  const validPages = [];
  for (const page of slice) {
    if (isPageUrlAllowed(page.page_url, guardrails.allowedOrigin, guardrails.pathPrefix)) {
      validPages.push(page);
    } else {
      const notes = `URL not allowed (origin/path guardrails): ${guardrails.allowedOrigin}${normalizePathPrefix(guardrails.pathPrefix) || ''}`;
      emitLog('warn', 'Skipped invalid URL', page.page_url);
      recordEntry({
        page_url: page.page_url,
        block_label: '',
        block_edit_url: '',
        team_name: '',
        status: 'skipped_invalid_url',
        notes,
        timestamp: new Date().toISOString()
      });
    }
  }

  if (!validPages.length) {
    emitLog('error', 'No allowed pages to scan', 'Fix CSV URLs or guardrail settings.');
    return { mode: 'complete' };
  }

  emitLog(
    'info',
    'Run started',
    `${RUN_MODE_LABELS[runMode] || runMode} — ${validPages.length} page(s)${
      testFirstBlockOnly && runMode === 'blocks' ? ', first block per page only' : ''
    }, tab ${tabId}`
  );

  pageSummaries = [];
  await chrome.storage.local.remove(STORAGE_KEYS.outputPageSummaries).catch(() => {});

  const state = {
    validPages,
    pi: 0,
    pageScanned: false,
    currentBlocks: [],
    bi: 0,
    testFirstBlockOnly,
    tabId,
    renderWaitMs,
    runMode,
    assignGapMs: guardrails.assignGapMs,
    postSaveWaitMs: guardrails.postSaveWaitMs,
    anomalyState: createAnomalyState(),
    pageSummaries: [],
    pageLimit,
    totalAssigned: 0,
    maxAssignments: guardrails.maxAssignments,
    maxAssignmentsReached: false,
    // Pause settings travel with the run: `guardrails` resets to defaults if
    // Chrome restarts the service worker mid-run.
    pauseSettings: pauseSettingsSnapshot()
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.phase2Chunk]: state });
  await runNextChunk();
  return { mode: 'scheduled' };
}

/**
 * Main processing loop.  Processes pages one at a time:
 *   scan → assign blocks (in batches) → re-scan for "after" count → next page.
 * Yields to a chrome.alarm between assignment batches for MV3 resilience.
 */
async function runNextChunk() {
  const { [STORAGE_KEYS.phase2Chunk]: raw } = await chrome.storage.local.get(
    STORAGE_KEYS.phase2Chunk
  );
  if (!raw || !raw.validPages || !raw.validPages.length) return;

  if ((await isRunCancelledStorage()) || cancelRequested) {
    pageSummaries = Array.isArray(raw.pageSummaries) ? raw.pageSummaries : [];
    await chrome.storage.local.remove(STORAGE_KEYS.phase2Chunk);
    try { await chrome.alarms.clear(ASSIGN_ALARM); } catch { /* ignore */ }
    emitLog('warn', 'Run stopped', 'Run cancelled.');
    await finishRun(raw.pageLimit);
    return;
  }

  let {
    validPages,
    pi,
    pageScanned,
    currentBlocks,
    bi,
    testFirstBlockOnly,
    tabId,
    renderWaitMs: rw,
    runMode: chunkMode,
    assignGapMs,
    postSaveWaitMs,
    anomalyState,
    pageSummaries: rawPS,
    pageLimit,
    totalAssigned,
    maxAssignments,
    maxAssignmentsReached
  } = raw;
  pageSummaries = Array.isArray(rawPS) ? rawPS : [];
  if (raw.pauseSettings) Object.assign(guardrails, raw.pauseSettings);
  // A chunk saved before run modes existed has no runMode: treat it as blocks.
  const flags = modeFlags(chunkMode);
  const captureEnabled = flags.capture;

  /** Override mode: pause after a page whose settings changed or can't be verified. */
  async function pauseIfPageProblem(summary) {
    if (!flags.pauseOnProblem || !summary) return false;
    const st = summary.node_settings_status;
    const saved = summary.page_team_status === 'success';
    // Any change is a problem. "Couldn't verify" only matters if we saved.
    const problem =
      st === 'changed' || (saved && (st === 'public_url_unknown' || st === 'capture_failed'));
    if (!problem) return false;
    if (!guardrails.pauseOnSettingsChange) {
      // The user chose to keep going; the page is still flagged in the reports.
      emitLog(
        'warn',
        `Page settings ${st} (not pausing)`,
        `${summary.page_url}${summary.node_changes ? ` — ${summary.node_changes}` : ''}`
      );
      return false;
    }
    const reason = `Override paused after ${summary.page_url}: page settings ${st}${
      summary.node_changes ? ` (${summary.node_changes})` : ''
    }. Review it before resuming.`;
    const pausedChunk = {
      ...raw,
      pi: pi + 1,
      pageScanned: false,
      currentBlocks: [],
      bi: 0,
      pageSummaries,
      totalAssigned,
      anomalyState,
      maxAssignmentsReached
    };
    await chrome.storage.local.set({
      [STORAGE_KEYS.autoPausePhase2]: { reason, phase2Chunk: pausedChunk }
    });
    await chrome.storage.local.remove(STORAGE_KEYS.phase2Chunk);
    try { await chrome.alarms.clear(ASSIGN_ALARM); } catch { /* ignore */ }
    running = false;
    await chrome.storage.local.remove(STORAGE_KEYS.runActive);
    emitLog('error', 'Auto-paused', reason);
    chrome.runtime.sendMessage({ type: 'AUTO_PAUSED_PHASE2', reason }).catch(() => {});
    return true;
  }

  /* ── outer loop: iterate pages ──────────────────────────────────── */
  while (pi < validPages.length && !maxAssignmentsReached) {
    if ((await isRunCancelledStorage()) || cancelRequested) break;

    const page = validPages[pi];

    /* ── SCAN current page if needed ──────────────────────────────── */
    if (!pageScanned) {
      try {
        // Page modes + a node URL in the CSV: go straight to the edit form.
        // Skips a page load, and redirects / changed aliases don't matter.
        const directEditUrl = flags.assignBlocks ? '' : editUrlForNode(page.page_url);
        let blocks = [];
        let pageTitle = '';
        let pageEditUrl = directEditUrl;
        if (directEditUrl) {
          emitLog('info', `Page ${pi + 1}/${validPages.length}: node URL — straight to edit form`, directEditUrl);
        } else {
          emitLog('info', `Page ${pi + 1}/${validPages.length}: navigate`, page.page_url);
          await navigateTab(tabId, viewUrlFor(page.page_url));
          if (rw > 0) await sleep(rw);

          const scanResult = await sendScanBlocks(tabId);
          blocks = (scanResult && scanResult.blocks) || [];
          if (scanResult && scanResult.error) {
            emitLog('warn', 'Scan warning', scanResult.error);
          }
          pageTitle =
            scanResult && typeof scanResult.pageTitle === 'string' ? scanResult.pageTitle : '';
          pageEditUrl =
            scanResult && typeof scanResult.pageEditUrl === 'string' ? scanResult.pageEditUrl : '';
        }
        const pageTeam = getTeamForPage(page) || '';

        pageSummaries.push({
          page_title: pageTitle,
          page_url: page.page_url,
          page_team: pageTeam,
          blocks_no_team_before: blocks.length,
          blocks_no_team_after: null,
          page_team_status: '',
          page_edit_url: pageEditUrl
        });

        currentBlocks = flags.assignBlocks ? buildPageBlocks(blocks, testFirstBlockOnly) : [];
        bi = 0;
        pageScanned = true;

        if (captureEnabled) {
          const scanSummary = pageSummaries[pageSummaries.length - 1];
          const navigated = await captureNodeSettingsBefore(tabId, page, scanSummary, rw);
          if (!scanSummary.page_title && scanSummary.title_before && scanSummary.title_before !== NOT_ON_FORM) {
            scanSummary.page_title = scanSummary.title_before;
          }
          if (navigated && currentBlocks.length) {
            // Block edit links live on the page view — go back before assigning.
            await navigateTab(tabId, viewUrlFor(page.page_url));
            if (rw > 0) await sleep(rw);
          }
        }

        emitLog(
          'info',
          `Page ${pi + 1}/${validPages.length}: scanned`,
          flags.assignBlocks
            ? `${blocks.length} block(s), ${currentBlocks.length} to assign`
            : directEditUrl
              ? 'page view skipped (node URL)'
              : `${blocks.length} block(s) — not touched in this mode`
        );

        if (!currentBlocks.length) {
          const skipSummary = pageSummaries[pageSummaries.length - 1];
          skipSummary.blocks_no_team_after = blocks.length;
          await maybeAssignPageTeam({
            enabled: flags.assignPage,
          skipRisky: flags.skipRisky,
            tabId,
            page,
            summary: skipSummary,
            teamName: pageTeam,
            postSaveWaitMs,
            renderWaitMs: rw
          });
          if (flags.captureOnly) markCaptured(skipSummary);
          else if (captureEnabled) await captureNodeSettingsAfter(tabId, page, skipSummary, rw);
          emitPageSummary(skipSummary);
          if (await pauseIfPageProblem(skipSummary)) return;
          pi++;
          pageScanned = false;
          currentBlocks = [];
          bi = 0;
          continue;
        }
      } catch (err) {
        emitLog('error', `Page ${pi + 1}: scan failed`, String(err));
        const pageTeam = getTeamForPage(page) || '';
        const failSummary = {
          page_title: '',
          page_url: page.page_url,
          page_team: pageTeam,
          blocks_no_team_before: 0,
          blocks_no_team_after: 0
        };
        pageSummaries.push(failSummary);
        emitPageSummary(failSummary);
        pi++;
        pageScanned = false;
        currentBlocks = [];
        bi = 0;
        continue;
      }
    }

    /* ── ASSIGN batch on current page ─────────────────────────────── */
    const end = Math.min(bi + ASSIGN_BATCH_SIZE, currentBlocks.length);

    for (; bi < end; bi++) {
      if ((await isRunCancelledStorage()) || cancelRequested) break;

      if (maxAssignments > 0 && totalAssigned >= maxAssignments) {
        emitLog(
          'warn',
          'Assignment cap reached',
          `Stopped after ${totalAssigned} assignment(s) (max: ${maxAssignments}).`
        );
        maxAssignmentsReached = true;
        break;
      }

      const { blockIndex, block } = currentBlocks[bi];

      try {
        if (totalAssigned > 0) await sleep(assignGapMs);

        const teamName = getTeamForPage(page);
        let status = 'no_rule_match';
        let notes = '';

        if (!teamName) {
          notes = 'no matching team for page';
        } else if (!block.editUrl) {
          status = 'error';
          notes = 'missing editUrl for block';
        } else {
          try {
            emitLog(
              'info',
              `Page ${pi + 1}: assign (${bi + 1}/${currentBlocks.length})`,
              `${teamName} — ${block.label || ''} [index ${blockIndex}]`
            );
            const result = await sendAssignTeam(tabId, teamName, blockIndex, postSaveWaitMs);
            status = result.status;
            notes = result.notes || '';
            emitAssignResultLog(status, notes);
          } catch (err) {
            status = 'error';
            notes = String(err);
            emitLog('error', 'Assign threw', notes);
          }
        }

        totalAssigned++;

        recordEntry({
          page_url: page.page_url,
          block_label: block.label || '',
          block_edit_url: block.editUrl || '',
          team_name: teamName || '',
          status,
          notes,
          timestamp: new Date().toISOString()
        });

        chrome.runtime
          .sendMessage({
            type: 'PROGRESS_UPDATE',
            currentIndex: bi + 1,
            total: currentBlocks.length,
            pageIndex: pi + 1,
            pageTotal: validPages.length,
            successCount: logEntries.filter((l) => isAssignmentOk(l.status)).length,
            errorCount: logEntries.filter((l) => !isAssignmentOk(l.status)).length,
            lastEntry: logEntries[logEntries.length - 1]
          })
          .catch(() => {});

        anomalyState = updateAnomalyState(anomalyState, status, notes);
        const pauseReason = getAnomalyPauseReason(anomalyState);
        if (pauseReason) {
          const pausedChunk = {
            ...raw,
            pi,
            pageScanned,
            currentBlocks,
            bi: bi + 1,
            pageSummaries,
            totalAssigned,
            anomalyState,
            maxAssignmentsReached
          };
          await chrome.storage.local.set({
            [STORAGE_KEYS.autoPausePhase2]: { reason: pauseReason, phase2Chunk: pausedChunk }
          });
          await chrome.storage.local.remove(STORAGE_KEYS.phase2Chunk);
          try { await chrome.alarms.clear(ASSIGN_ALARM); } catch { /* ignore */ }
          running = false;
          await chrome.storage.local.remove(STORAGE_KEYS.runActive);
          emitLog('warn', 'Auto-paused', pauseReason);
          chrome.runtime
            .sendMessage({ type: 'AUTO_PAUSED_PHASE2', reason: pauseReason })
            .catch(() => {});
          return;
        }
      } catch (err) {
        const errMsg = String(err);
        emitLog('error', 'Assign: error', errMsg);
        totalAssigned++;
        recordEntry({
          page_url: page.page_url,
          block_label: block.label || '',
          block_edit_url: block.editUrl || '',
          team_name: '',
          status: 'error',
          notes: errMsg,
          timestamp: new Date().toISOString()
        });
        chrome.runtime
          .sendMessage({
            type: 'PROGRESS_UPDATE',
            currentIndex: bi + 1,
            total: currentBlocks.length,
            pageIndex: pi + 1,
            pageTotal: validPages.length,
            successCount: logEntries.filter((l) => isAssignmentOk(l.status)).length,
            errorCount: logEntries.filter((l) => !isAssignmentOk(l.status)).length,
            lastEntry: logEntries[logEntries.length - 1]
          })
          .catch(() => {});

        anomalyState = updateAnomalyState(anomalyState, 'error', errMsg);
        const pauseReason = getAnomalyPauseReason(anomalyState);
        if (pauseReason) {
          const pausedChunk = {
            ...raw,
            pi,
            pageScanned,
            currentBlocks,
            bi: bi + 1,
            pageSummaries,
            totalAssigned,
            anomalyState,
            maxAssignmentsReached
          };
          await chrome.storage.local.set({
            [STORAGE_KEYS.autoPausePhase2]: { reason: pauseReason, phase2Chunk: pausedChunk }
          });
          await chrome.storage.local.remove(STORAGE_KEYS.phase2Chunk);
          try { await chrome.alarms.clear(ASSIGN_ALARM); } catch { /* ignore */ }
          running = false;
          await chrome.storage.local.remove(STORAGE_KEYS.runActive);
          emitLog('warn', 'Auto-paused', pauseReason);
          chrome.runtime
            .sendMessage({ type: 'AUTO_PAUSED_PHASE2', reason: pauseReason })
            .catch(() => {});
          return;
        }
      }
    }

    /* ── page done? ───────────────────────────────────────────────── */
    if (bi >= currentBlocks.length || maxAssignmentsReached) {
      const summaryIdx = pageSummaries.findIndex((s) => s.page_url === page.page_url);
      if (summaryIdx !== -1) {
        const pageEntries = logEntries.filter((e) => e.page_url === page.page_url);
        const assignedCount = pageEntries.filter(
          (e) => e.status === 'success' || e.status === 'already_set'
        ).length;
        const before = pageSummaries[summaryIdx].blocks_no_team_before || 0;
        pageSummaries[summaryIdx].blocks_no_team_after = Math.max(0, before - assignedCount);
      }

      const doneSummary = pageSummaries.find((s) => s.page_url === page.page_url);
      if (!maxAssignmentsReached) {
        await maybeAssignPageTeam({
          enabled: flags.assignPage,
          skipRisky: flags.skipRisky,
          tabId,
          page,
          summary: doneSummary,
          teamName: getTeamForPage(page),
          postSaveWaitMs,
          renderWaitMs: rw
        });
      }
      if (captureEnabled && doneSummary) {
        if (flags.captureOnly) markCaptured(doneSummary);
        else await captureNodeSettingsAfter(tabId, page, doneSummary, rw);
      }
      if (doneSummary) emitPageSummary(doneSummary);
      if (await pauseIfPageProblem(doneSummary)) return;

      pi++;
      pageScanned = false;
      currentBlocks = [];
      bi = 0;
      continue;
    }

    /* ── more blocks on this page — YIELD via alarm ───────────────── */
    await chrome.storage.local.set({
      [STORAGE_KEYS.phase2Chunk]: {
        ...raw,
        pi,
        pageScanned,
        currentBlocks,
        bi,
        pageSummaries,
        totalAssigned,
        anomalyState,
        maxAssignmentsReached
      }
    });
    try { await chrome.alarms.clear(ASSIGN_ALARM); } catch { /* ignore */ }
    chrome.alarms.create(ASSIGN_ALARM, { delayInMinutes: ASSIGN_ALARM_DELAY_MIN });
    return;
  }

  /* ── all pages processed (or cancelled / capped) ────────────────── */
  await chrome.storage.local.remove(STORAGE_KEYS.phase2Chunk);
  try { await chrome.alarms.clear(ASSIGN_ALARM); } catch { /* ignore */ }
  emitLog(
    'info',
    'Run complete',
    runCompleteDetails(validPages.length, totalAssigned, flags)
  );
  await finishRun(pageLimit);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ASSIGN_ALARM) {
    runNextChunk().catch((e) => emitLog('error', 'Chunk processing failed', String(e)));
  }
});

/* ─── utilities ───────────────────────────────────────────────────── */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One team per page, taken straight from the CSV (already cleaned/trimmed). */
function getTeamForPage(page) {
  const t = page && page.page_teams != null ? String(page.page_teams).trim() : '';
  return t || null;
}

/** Longest we wait for a page to finish loading before moving on (never hang). */
const PAGE_LOAD_TIMEOUT_MS = 60000;

/**
 * Navigate and wait for the load to finish. The listener is attached before
 * navigating so a fast load can't be missed. Resolves true if loaded, false if
 * it gave up after the timeout.
 */
async function navigateTab(tabId, url, timeoutMs = PAGE_LOAD_TIMEOUT_MS) {
  const loaded = waitForTabComplete(tabId, timeoutMs);
  await chrome.tabs.update(tabId, { url });
  const ok = await loaded;
  if (!ok) emitLog('warn', `Page did not finish loading in ${Math.round(timeoutMs / 1000)}s — continuing`, url);
  return ok;
}

/** Resolves true on the tab's next "complete", false after timeoutMs. */
function waitForTabComplete(tabId, timeoutMs = PAGE_LOAD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    function finish(loaded) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        chrome.tabs.onUpdated.removeListener(listener);
      } catch (e) {
        /* ignore */
      }
      resolve(loaded);
    }
    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === 'complete') finish(true);
    }

    chrome.tabs.onUpdated.addListener(listener);
    const ms = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : PAGE_LOAD_TIMEOUT_MS;
    timer = setTimeout(() => finish(false), ms);
  });
}

function isTransientReceiverError(msg) {
  const s = msg || '';
  return (
    s.indexOf('Receiving end does not exist') !== -1 ||
    s.indexOf('Could not establish connection') !== -1 ||
    s.indexOf('message port closed') !== -1 ||
    s.indexOf('message channel closed') !== -1
  );
}

/** Longest we wait for the content script to answer one message (incl. retries). */
const MESSAGE_TIMEOUT_MS = 120000;

function sendTabMessageWithRetry(tabId, message, maxAttempts, delayMs) {
  const attempts = typeof maxAttempts === 'number' ? maxAttempts : 25;
  const delay = typeof delayMs === 'number' ? delayMs : 200;
  return new Promise((resolve) => {
    let attempt = 0;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      resolve(r);
    };
    // Safety net: a content script that never answers must not stall the run.
    const guard = setTimeout(
      () => finish({ ok: false, error: `no answer to ${message.type} in ${MESSAGE_TIMEOUT_MS / 1000}s`, response: null }),
      MESSAGE_TIMEOUT_MS
    );
    function trySend() {
      if (done) return;
      try {
        chrome.tabs.sendMessage(tabId, message, (response) => {
          if (chrome.runtime.lastError) {
            const errMsg = chrome.runtime.lastError.message || String(chrome.runtime.lastError);
            if (attempt < attempts && isTransientReceiverError(errMsg)) {
              attempt += 1;
              setTimeout(trySend, delay);
              return;
            }
            finish({ ok: false, error: errMsg, response: null });
            return;
          }
          finish({ ok: true, error: null, response });
        });
      } catch (e) {
        finish({ ok: false, error: String(e), response: null });
      }
    }
    trySend();
  });
}

async function sendAssignTeam(tabId, teamName, blockIndex, postSaveWaitMs) {
  const { ok, error, response } = await sendTabMessageWithRetry(
    tabId,
    {
      type: 'ASSIGN_TEAM',
      teamName,
      blockIndex,
      postSaveWaitMs: typeof postSaveWaitMs === 'number' ? postSaveWaitMs : guardrails.postSaveWaitMs
    },
    25,
    200
  );
  if (!ok) {
    return {
      status: 'error',
      notes: `no receiver for ASSIGN_TEAM: ${error}`
    };
  }
  return response || { status: 'error', notes: 'no response from content script' };
}

async function sendAssignPageTeam(tabId, teamName, postSaveWaitMs, skipRisky) {
  const { ok, error, response } = await sendTabMessageWithRetry(
    tabId,
    {
      type: 'ASSIGN_PAGE_TEAM',
      teamName,
      // Only an explicit false (override mode) lets risky pages be saved.
      skipMenuRiskPages: skipRisky !== false,
      postSaveWaitMs: typeof postSaveWaitMs === 'number' ? postSaveWaitMs : guardrails.postSaveWaitMs
    },
    25,
    200
  );
  if (!ok) {
    return {
      status: 'error',
      notes: `no receiver for ASSIGN_PAGE_TEAM: ${error}`
    };
  }
  return response || { status: 'error', notes: 'no response from content script' };
}

/**
 * Navigate the tab to the node edit form and set the same team on the page
 * itself. The content script clicks Save (which navigates away), so we wait for
 * the resulting redirect to land before returning.
 */
async function assignPageTeam(tabId, editUrl, teamName, postSaveWaitMs, renderWaitMs, skipRisky) {
  await navigateTab(tabId, editUrl);
  if (renderWaitMs > 0) await sleep(renderWaitMs);
  // Listen before Save is clicked so a fast redirect can't be missed.
  const saved = waitForTabComplete(tabId);
  const res = await sendAssignPageTeam(tabId, teamName, postSaveWaitMs, skipRisky);
  if (res && res.status === 'success') {
    await saved;
    if (typeof postSaveWaitMs === 'number' && postSaveWaitMs > 0) await sleep(postSaveWaitMs);
  }
  return res || { status: 'error', notes: 'no response from content script' };
}

function logPageTeamEntry(page, editUrl, teamName, status, notes) {
  recordEntry({
    page_url: page.page_url,
    block_label: '(page team)',
    block_edit_url: editUrl || '',
    team_name: teamName || '',
    status,
    notes: notes || '',
    timestamp: new Date().toISOString()
  });
}

/**
 * Set the page/node's own team to match its blocks, when enabled. Records the
 * outcome on the page summary (page_team_status) and in the run log. No-op if
 * disabled, already handled, or no team/edit-form URL is available.
 */
async function maybeAssignPageTeam(opts) {
  const { enabled, skipRisky, tabId, page, summary, teamName, postSaveWaitMs, renderWaitMs } = opts;
  if (!enabled || !summary) return;
  if (summary.page_team_status) return;

  if (!teamName) {
    summary.page_team_status = 'no_rule_match';
    return;
  }

  const editUrl = summary.page_edit_url || '';
  if (summary.node_identity_mismatch) {
    summary.page_team_status = 'skipped_wrong_node';
    const why = `edit form belongs to ${summary.node_identity_mismatch}, not this page's URL (wrong node, or URL already changed) — not saved`;
    emitLog('warn', 'Page team skipped', why);
    logPageTeamEntry(page, editUrl, teamName, 'skipped_wrong_node', why);
    return;
  }
  if (editUrl && !summary.node_settings_captured) {
    // Never save a page whose "before" could not be recorded — the change
    // would be unverifiable.
    summary.page_team_status = 'skipped_no_snapshot';
    const why = 'page settings could not be read before saving — not saved';
    emitLog('warn', 'Page team skipped', why);
    logPageTeamEntry(page, editUrl, teamName, 'skipped_no_snapshot', why);
    return;
  }
  if (!editUrl) {
    summary.page_team_status = 'no_edit_url';
    emitLog('warn', 'Page team skipped', `No edit form link found on ${page.page_url}`);
    logPageTeamEntry(page, editUrl, teamName, 'no_edit_url', 'edit tab link not found on page');
    return;
  }

  let status = 'error';
  let notes = '';
  try {
    emitLog('info', 'Page team: assign', `${teamName} — ${editUrl}`);
    const res = await assignPageTeam(
      tabId,
      editUrl,
      teamName,
      postSaveWaitMs,
      renderWaitMs,
      skipRisky
    );
    status = res.status;
    notes = res.notes || '';
    emitAssignResultLog(status, notes);
  } catch (err) {
    status = 'error';
    notes = String(err);
    emitLog('error', 'Page team: error', notes);
  }

  summary.page_team_status = status;
  logPageTeamEntry(page, editUrl, teamName, status, notes);
}

/* ─── node settings snapshot (before / after) ─────────────────────── */

const NODE_SETTING_LABELS = {
  title: 'Title',
  provide_menu_link: 'Provide a menu link',
  menu_link_title: 'Menu link title',
  parent_link: 'Parent link',
  weight: 'Weight',
  enable_in_menu: 'Enable in menu',
  auto_url_alias: 'Generate automatic URL alias',
  url_alias: 'URL alias',
  public_url: 'Public URL',
  teams: 'Teams',
  has_target_team: 'Has target team'
};
const NODE_SETTING_KEYS = Object.keys(NODE_SETTING_LABELS);
const NOT_ON_FORM = '(not on form)';
const OUTPUT_NODE_SETTING_COLUMNS = [
  'node_settings_status',
  'node_changes',
  ...NODE_SETTING_KEYS.flatMap((k) => [`${k}_before`, `${k}_after`])
];

async function readNodeSettingsFromEditForm(tabId, editUrl, rw, teamName) {
  await navigateTab(tabId, editUrl);
  if (rw > 0) await sleep(rw);
  const { ok, error, response } = await sendTabMessageWithRetry(
    tabId,
    { type: 'CAPTURE_NODE_SETTINGS', teamName: teamName || '' },
    25,
    200
  );
  if (!ok) return { ok: false, notes: `no receiver for CAPTURE_NODE_SETTINGS: ${error}` };
  return response || { ok: false, notes: 'no response from content script' };
}

function settingValue(settings, key) {
  const v = settings ? settings[key] : null;
  return v === null || v === undefined ? NOT_ON_FORM : String(v);
}

/** Node id from a /node/N, /node/N/ or /node/N/edit URL; null for any other URL. */
function nodeIdFromUrl(u) {
  try {
    const m = new URL(u).pathname.match(/^\/node\/(\d+)(?:\/edit)?\/?$/);
    return m ? m[1] : null;
  } catch (e) {
    return null;
  }
}

/** /node/N/edit in the CSV: the view page is /node/N (blocks live there). */
function viewUrlFor(pageUrl) {
  const nid = nodeIdFromUrl(pageUrl);
  if (!nid) return pageUrl;
  return `${new URL(pageUrl).origin}/node/${nid}`;
}

function editUrlForNode(pageUrl) {
  const nid = nodeIdFromUrl(pageUrl);
  return nid ? `${new URL(pageUrl).origin}/node/${nid}/edit` : '';
}

function normalizePath(p) {
  return String(p || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
}

/** Alias on the edit form should equal (or end) the page's own path; if not, it's another node. */
function aliasMismatch(alias, pageUrl) {
  if (!alias || alias === NOT_ON_FORM) return false;
  let path = '';
  try {
    path = new URL(pageUrl).pathname;
  } catch (e) {
    return false;
  }
  const a = normalizePath(alias);
  const pagePath = normalizePath(decodeURIComponent(path));
  // Some sites store only the last segment ("contacts") and build the rest of
  // the URL from the menu parents, so a suffix match is a match.
  return !(pagePath === a || pagePath.endsWith(`/${a}`));
}

function publicUrlMismatch(publicUrl, pageUrl) {
  try {
    const path = (u) => normalizePath(decodeURIComponent(new URL(u).pathname));
    return path(publicUrl) !== path(pageUrl);
  } catch (e) {
    return false;
  }
}

/** 'no' | 'YES' | 'unknown' (public URL unreadable on either side) | 'pending'. */
const splitTeams = (v) => (v && v !== NOT_ON_FORM ? v.split('; ').filter(Boolean) : []);

/**
 * 'no' | 'YES' | 'expected' (the team we just saved) | 'unknown' | 'pending'.
 * `summary` lets a successful page-team save count as expected, not a change.
 */
function settingChange(key, before, after, summary) {
  if (after === undefined) return 'pending';
  if (key === 'public_url' && (before === NOT_ON_FORM || after === NOT_ON_FORM)) return 'unknown';
  if (before === after) return 'no';
  const saved = summary && summary.page_team_status === 'success';
  if (saved && key === 'has_target_team' && before === 'no' && after === 'yes') return 'expected';
  if (saved && key === 'teams' && summary.has_target_team_after === 'yes') {
    // Expected only if exactly one team was added and nothing was removed.
    const b = splitTeams(before);
    const a = splitTeams(after);
    const added = a.filter((t) => !b.includes(t));
    if (b.every((t) => a.includes(t)) && added.length === 1) return 'expected';
  }
  return 'YES';
}

function logNodeSettingsEntry(page, editUrl, status, notes) {
  recordEntry({
    page_url: page.page_url,
    block_label: '(page settings)',
    block_edit_url: editUrl || '',
    team_name: '',
    status,
    notes: notes || '',
    timestamp: new Date().toISOString()
  });
}

/**
 * Snapshot the node edit form before anything on the page is touched.
 * Returns true when the tab was navigated away from the page view.
 */
async function captureNodeSettingsBefore(tabId, page, summary, rw) {
  if (!summary) return false;
  const editUrl = summary.page_edit_url || '';
  if (!editUrl) {
    summary.node_settings_status = 'no_edit_url';
    return false;
  }
  try {
    const res = await readNodeSettingsFromEditForm(tabId, editUrl, rw, summary.page_team);
    if (!res.ok || !res.settings) {
      summary.node_settings_status = 'capture_failed';
      logNodeSettingsEntry(page, editUrl, 'node_capture_failed', `before: ${res.notes || 'unknown'}`);
      return true;
    }
    for (const k of NODE_SETTING_KEYS) summary[`${k}_before`] = settingValue(res.settings, k);
    summary.node_settings_captured = true;

    const alias = summary.url_alias_before;
    const publicUrl = summary.public_url_before;
    const pageNid = nodeIdFromUrl(page.page_url);
    const editNid = nodeIdFromUrl(editUrl);
    // Public URL is /node/N: the page has no alias, so it can't be compared
    // with an aliased CSV URL; check the alias instead (as before).
    const knowsUrl = publicUrl !== NOT_ON_FORM && !(nodeIdFromUrl(publicUrl) && !pageNid);
    let mismatch;
    let found;
    if (pageNid) {
      // CSV row is a node URL: the node id is the identity.
      mismatch = pageNid !== editNid;
      found = `/node/${editNid}`;
    } else {
      mismatch = knowsUrl ? publicUrlMismatch(publicUrl, page.page_url) : aliasMismatch(alias, page.page_url);
      found = knowsUrl ? publicUrl : `/${normalizePath(alias)}`;
    }
    if (mismatch) {
      summary.node_identity_mismatch = `${found} (${summary.title_before})`;
      emitLog(
        'warn',
        'URL does not match this page',
        `${page.page_url} → ${editUrl} belongs to ${found}`
      );
    }
    emitLog(
      'info',
      'Page settings: before',
      NODE_SETTING_KEYS.map((k) => `${NODE_SETTING_LABELS[k]}: ${summary[`${k}_before`]}`).join(' | ')
    );
  } catch (e) {
    summary.node_settings_status = 'capture_failed';
    logNodeSettingsEntry(page, editUrl, 'node_capture_failed', `before: ${String(e)}`);
  }
  return true;
}

/** Capture mode: the "before" snapshot is the result; there is no "after". */
function markCaptured(summary) {
  if (summary && summary.node_settings_captured) summary.node_settings_status = 'captured';
}

/** Snapshot again after the page is done and record every field that changed. */
async function captureNodeSettingsAfter(tabId, page, summary, rw) {
  if (!summary || !summary.node_settings_captured) return;
  const editUrl = summary.page_edit_url || '';
  try {
    const res = await readNodeSettingsFromEditForm(tabId, editUrl, rw, summary.page_team);
    if (!res.ok || !res.settings) {
      summary.node_settings_status = 'capture_failed';
      logNodeSettingsEntry(page, editUrl, 'node_capture_failed', `after: ${res.notes || 'unknown'}`);
      return;
    }
    // Fill every "after" first: judging Teams needs has_target_team_after.
    for (const k of NODE_SETTING_KEYS) summary[`${k}_after`] = settingValue(res.settings, k);
    const changes = [];
    for (const k of NODE_SETTING_KEYS) {
      const before = summary[`${k}_before`];
      const after = summary[`${k}_after`];
      if (settingChange(k, before, after, summary) === 'YES') {
        changes.push(`${NODE_SETTING_LABELS[k]}: "${before}" → "${after}"`);
      }
    }
    summary.node_changes = changes.join('; ');
    if (changes.length) {
      summary.node_settings_status = 'changed';
      emitLog('error', 'Page settings CHANGED', `${page.page_url} — ${summary.node_changes}`);
      logNodeSettingsEntry(page, editUrl, 'node_settings_changed', summary.node_changes);
    } else if (
      settingChange('public_url', summary.public_url_before, summary.public_url_after) === 'unknown'
    ) {
      summary.node_settings_status = 'public_url_unknown';
      logNodeSettingsEntry(
        page,
        editUrl,
        'public_url_unknown',
        `fields unchanged, but public URL could not be compared: ${summary.public_url_before} → ${summary.public_url_after}`
      );
    } else {
      summary.node_settings_status = 'unchanged';
      emitLog('success', 'Page settings unchanged', page.page_url);
    }
  } catch (e) {
    summary.node_settings_status = 'capture_failed';
    logNodeSettingsEntry(page, editUrl, 'node_capture_failed', `after: ${String(e)}`);
  }
}

async function sendScanBlocks(tabId) {
  const { ok, error, response } = await sendTabMessageWithRetry(
    tabId,
    { type: 'SCAN_BLOCKS' },
    25,
    200
  );
  if (!ok) {
    return {
      blocks: [],
      error: `no receiver for SCAN_BLOCKS: ${error}`
    };
  }
  return response || { blocks: [] };
}

/* ─── CSV downloads ───────────────────────────────────────────────── */

/**
 * page_settings.csv — one row per page per field, so reviewers can filter
 * `changed = YES`. Pages without a snapshot get one row explaining why.
 */
async function downloadNodeSettingsCsv() {
  const summaries = await getSummariesForExport();
  if (!summaries.length) return;
  const header = [
    'page_url',
    'page_title',
    'page_edit_url',
    'page_settings_status',
    'page_team_status',
    'target_team',
    'field',
    'before',
    'after',
    'changed'
  ];
  const rows = [];
  for (const s of summaries) {
    const base = [
      s.page_url,
      s.title_before || s.page_title,
      s.page_edit_url,
      s.node_settings_status || (s.node_settings_captured ? 'in_progress' : 'not_captured'),
      s.page_team_status,
      s.page_team
    ];
    if (!s.node_settings_captured) {
      rows.push([...base, '', '', '', '']);
      continue;
    }
    for (const k of NODE_SETTING_KEYS) {
      const before = s[`${k}_before`];
      const after = s[`${k}_after`];
      const changed = s.node_settings_status === 'captured' ? '' : settingChange(k, before, after, s);
      rows.push([...base, NODE_SETTING_LABELS[k], before, after === undefined ? '' : after, changed]);
    }
  }
  downloadCsv('page_settings.csv', header, rows);
}

function downloadLogCsv() {
  if (!logEntries.length) return;

  const header = [
    'page_url',
    'block_label',
    'block_edit_url',
    'team_name',
    'status',
    'notes',
    'timestamp'
  ];
  const lines = [header.join(',')];

  for (const row of logEntries) {
    const line = header
      .map((key) => {
        const raw = String(row[key] || '');
        const escaped = raw.replace(/"/g, '""');
        return `"${escaped}"`;
      })
      .join(',');
    lines.push(line);
  }

  const url = `data:text/csv;charset=utf-8,${encodeURIComponent(lines.join('\n'))}`;
  chrome.downloads.download({ url, filename: 'run_log.csv', saveAs: true });
}

async function downloadOutputCsv() {
  const summaries = await getSummariesForExport();

  if (!summaries || !summaries.length) return;

  const header = [
    'page_title',
    'page_url',
    'page_team',
    'blocks_no_team_before',
    'blocks_no_team_after',
    'page_team_status',
    ...OUTPUT_NODE_SETTING_COLUMNS
  ];

  const lines = [header.join(',')];

  for (const row of summaries) {
    const line = header
      .map((key) => {
        const raw = row && row[key] != null ? row[key] : '';
        const escaped = String(raw).replace(/"/g, '""');
        return `"${escaped}"`;
      })
      .join(',');
    lines.push(line);
  }

  const url = `data:text/csv;charset=utf-8,${encodeURIComponent(lines.join('\n'))}`;
  chrome.downloads.download({ url, filename: 'output.csv', saveAs: true });
}
