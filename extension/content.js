(function () {
  const DEFAULT_EDIT_LINK_SELECTOR = 'a.edit-this-block';
  const EDIT_LINK_HREF = '/admin/content/block/';
  const TEAM_CHECKBOX_SELECTORS = [
    '#edit-teams-teams input[type="checkbox"]',
    '#edit-teams input[type="checkbox"]',
    'input[name^="teams[teams]"]'
  ];
  const SAVE_SELECTORS = [
    'input[type="submit"][value="Save"]',
    'input#edit-submit',
    'button#edit-submit',
    'button[data-drupal-selector="edit-submit"]',
    'input[data-drupal-selector="edit-submit"]',
    'button[value="Save"]',
    '.form-actions input[type="submit"]',
    '.form-actions button[type="submit"]',
    'input[type="submit"]'
  ];

  const IFRAME_SELECTORS = [
    'iframe.lbim-dialog-iframe',
    'iframe[src*="/admin/content/block/"]',
    'iframe[src*="admin/content"]',
    '.ui-dialog-content iframe',
    '.ui-dialog iframe',
    '[role="dialog"] iframe'
  ];

  function isBlockEditHref(href) {
    if (!href) return false;
    const h = href.split('#')[0];
    if (h.indexOf(EDIT_LINK_HREF) !== -1) return true;
    if (h.indexOf('content/block') !== -1 && /\/block\/\d+/i.test(h)) return true;
    if (h.indexOf('/block/') !== -1 && h.toLowerCase().indexOf('edit') !== -1) return true;
    if (h.indexOf('layout_builder') !== -1 && /block/i.test(h)) return true;
    return false;
  }

  function isEditThisBlockAnchor(a) {
    if (!a || a.tagName !== 'A') return false;
    if (/\bedit-this-block\b/.test(a.getAttribute('class') || '')) return true;
    const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
    return /\bedit\s+this\s+block\b/i.test(t);
  }

  function decodeHtmlEntities(str) {
    if (!str) return '';
    const ta = document.createElement('textarea');
    ta.innerHTML = str;
    return ta.value;
  }

  function closeBlockModal() {
    try {
      const topDoc = window.top && window.top.document;
      if (topDoc) {
        const closeBtn =
          topDoc.querySelector('.ui-dialog .ui-dialog-titlebar-close') ||
          topDoc.querySelector('button[title="Close"].ui-dialog-titlebar-close');
        if (closeBtn) closeBtn.click();
      }
    } catch (e) {}
  }

  function findElement(doc, selectors) {
    for (const sel of selectors) {
      const el = doc.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Save often lives in the jQuery UI dialog chrome (top document) while the
   * form and Teams checkboxes live inside a nested iframe.
   */
  function findSaveButton(formDoc) {
    const inDoc = findElement(formDoc, SAVE_SELECTORS);
    if (inDoc) return inDoc;

    function pickSaveFromRoot(root) {
      if (!root) return null;
      try {
        const dialogs = root.querySelectorAll('.ui-dialog, [role="dialog"]');
        for (let d = 0; d < dialogs.length; d += 1) {
          const dialog = dialogs[d];
          const btn = findElement(dialog, SAVE_SELECTORS);
          if (btn) return btn;
          const nodes = dialog.querySelectorAll('button, input[type="submit"], input[type="button"]');
          for (let i = 0; i < nodes.length; i += 1) {
            const el = nodes[i];
            const label = (el.getAttribute('value') || el.textContent || '').trim();
            if (/^save$/i.test(label)) return el;
          }
        }
      } catch (e) {}
      return null;
    }

    try {
      const topDoc = window.top && window.top.document;
      const fromTop = pickSaveFromRoot(topDoc);
      if (fromTop) return fromTop;
    } catch (e) {}

    try {
      if (document && document !== formDoc) {
        return pickSaveFromRoot(document);
      }
    } catch (e) {}

    return null;
  }

  function ensureCheckboxChecked(cb) {
    if (!cb || cb.checked) return;
    cb.focus();
    cb.click();
    if (cb.checked) return;
    cb.checked = true;
    try {
      cb.dispatchEvent(new Event('input', { bubbles: true }));
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {}
  }

  function collectEditLinks(doc) {
    const seen = new Set();
    const out = [];

    function addAnchor(a) {
      if (!a || a.tagName !== 'A') return;
      const href = a.getAttribute('href') || '';
      if (!isBlockEditHref(href) && !isEditThisBlockAnchor(a)) return;
      if (seen.has(a)) return;
      seen.add(a);
      out.push(a);
    }

    const linkSelectors = [
      DEFAULT_EDIT_LINK_SELECTOR,
      'a.use-ajax[href*="content/block"]',
      'a[href*="' + EDIT_LINK_HREF + '"]',
      'a[href*="block/"][href*="edit"]',
      'a.use-ajax[href*="layout_builder"]',
      '.block-editing a',
      '.layout-builder a[href*="block"]'
    ];
    for (const sel of linkSelectors) {
      try {
        doc.querySelectorAll(sel).forEach(addAnchor);
      } catch (e) {}
    }

    out.sort((a, b) => {
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return out;
  }

  function getTeamCheckboxes(doc) {
    for (const sel of TEAM_CHECKBOX_SELECTORS) {
      const list = doc.querySelectorAll(sel);
      if (list.length > 0) return Array.from(list);
    }
    return [];
  }

  function collectIframeElements() {
    const seen = new Set();
    const out = [];
    for (const sel of IFRAME_SELECTORS) {
      try {
        document.querySelectorAll(sel).forEach((el) => {
          if (el && el.tagName === 'IFRAME' && !seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        });
      } catch (e) {}
    }
    return out;
  }

  /** Document (possibly nested iframe) that contains team checkboxes. */
  function findDocWithTeamCheckboxes(root, depth) {
    if (!root || depth > 6) return null;
    try {
      if (getTeamCheckboxes(root).length > 0) return root;
    } catch (e) {
      return null;
    }
    try {
      const frames = root.querySelectorAll('iframe');
      for (let i = 0; i < frames.length; i += 1) {
        const id = frames[i].contentDocument;
        if (!id) continue;
        const found = findDocWithTeamCheckboxes(id, depth + 1);
        if (found) return found;
      }
    } catch (e) {}
    return null;
  }

  function waitForTeamsFormDoc() {
    return new Promise((resolve) => {
      const deadline = Date.now() + 22000;
      function run() {
        for (const iframe of collectIframeElements()) {
          const idoc = iframe.contentDocument;
          if (idoc) {
            const found = findDocWithTeamCheckboxes(idoc, 0);
            if (found) {
              resolve(found);
              return;
            }
          }
        }
        const top = findDocWithTeamCheckboxes(document, 0);
        if (top) {
          resolve(top);
          return;
        }
        if (Date.now() > deadline) {
          resolve(null);
          return;
        }
        setTimeout(run, 150);
      }
      run();
    });
  }

  function labelTextForCheckbox(doc, cb) {
    let labelText = '';
    if (cb.id) {
      const lab = doc.querySelector(`label[for="${cb.id}"]`);
      if (lab) labelText = (lab.textContent || '').trim();
    }
    if (!labelText && cb.closest('.form-item')) {
      const lab = cb.closest('.form-item').querySelector('.form-item__label, label');
      if (lab) labelText = (lab.textContent || '').trim();
    }
    if (!labelText && cb.closest('label')) {
      labelText = (cb.closest('label').textContent || '').trim();
    }
    return decodeHtmlEntities(labelText).replace(/\s+/g, ' ').trim();
  }

  function findCheckboxForTeamName(doc, allCbs, teamName) {
    const tn = decodeHtmlEntities(teamName).replace(/\s+/g, ' ').trim();
    if (!tn) return null;
    const labelled = allCbs
      .map((cb) => ({ cb, label: labelTextForCheckbox(doc, cb) }))
      .filter((x) => x.label);
    // Exact label first, so "ARTS - 1" never picks "ARTS - 14" when both exist.
    const exact = labelled.find((x) => x.label === tn);
    if (exact) return exact.cb;
    const prefix = labelled.find((x) => x.label.startsWith(tn));
    if (prefix) return prefix.cb;
    const contains = labelled.find((x) => x.label.indexOf(tn) !== -1);
    return contains ? contains.cb : null;
  }

  const FOREIGN_LINK_CONTAINERS =
    '#toolbar-administration, #toolbar-bar, .toolbar-menu, .toolbar-tray, .toolbar-bar, .shortcuts, [data-toolbar-tray]';

  function isOutsidePageChrome(a) {
    try {
      return !!a.closest(FOREIGN_LINK_CONTAINERS);
    } catch (e) {
      return false;
    }
  }

  /**
   * URL of this node's edit form, read from the local-tasks ("View / Edit /
   * Delete / Layout") tabs. Prefer the canonical /node/<id>/edit route; fall
   * back to any "Edit" tab that ends in /edit.
   */
  function getPageEditUrl(doc) {
    const origin = window.location.origin;
    const toAbsolute = (h) => (h.indexOf('http') === 0 ? h : `${origin}${h}`);

    const anchors = new Set();
    const scopeSelectors = [
      'nav.tabs a',
      '.tabs a',
      'ul.tabs a',
      '.local-tasks a',
      '.block-local-tasks-block a',
      '[data-drupal-link-system-path]'
    ];
    for (const sel of scopeSelectors) {
      try {
        doc.querySelectorAll(sel).forEach((a) => {
          if (a && a.tagName === 'A') anchors.add(a);
        });
      } catch (e) {}
    }
    try {
      doc.querySelectorAll('a').forEach((a) => {
        const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (/^edit$/i.test(t)) anchors.add(a);
      });
    } catch (e) {}

    let fallback = '';
    for (const a of anchors) {
      // The admin toolbar lists *other* nodes ("recent edits", shortcuts) —
      // never treat those as this page's Edit tab.
      if (isOutsidePageChrome(a)) continue;
      const href = a.getAttribute('href') || '';
      if (!href) continue;
      const h = href.split('#')[0].split('?')[0];
      if (/\/node\/\d+\/edit$/i.test(h)) return toAbsolute(h);
      const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (
        !fallback &&
        /^edit$/i.test(text) &&
        /\/edit$/i.test(h) &&
        !/content\/block|layout_builder|\/delete$/i.test(h)
      ) {
        fallback = toAbsolute(h);
      }
    }
    return fallback;
  }

  /**
   * Team checkboxes on a node edit form. The Teams widget usually matches the
   * block-form selectors, but themes/field machine names vary, so fall back to
   * name/id/label heuristics and finally a fieldset whose heading is "Teams".
   */
  function getPageTeamCheckboxes(doc) {
    const primary = getTeamCheckboxes(doc);
    if (primary.length) return primary;

    const fallbackSelectors = [
      'input[name^="teams["][type="checkbox"]',
      'input[name*="teams"][type="checkbox"]',
      '[id*="teams" i] input[type="checkbox"]',
      '[class*="teams" i] input[type="checkbox"]'
    ];
    for (const sel of fallbackSelectors) {
      try {
        const found = Array.from(doc.querySelectorAll(sel));
        if (found.length) return found;
      } catch (e) {}
    }

    try {
      const groups = doc.querySelectorAll('details, fieldset');
      for (const g of groups) {
        const heading = g.querySelector('summary, legend');
        const t = ((heading && heading.textContent) || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (t === 'teams' || t.startsWith('teams')) {
          const found = Array.from(g.querySelectorAll('input[type="checkbox"]'));
          if (found.length) return found;
        }
      }
    } catch (e) {}

    return [];
  }

  /** Open any collapsed <details> ancestors so the checkbox is interactable. */
  function openContainingDetails(el) {
    try {
      let node = el;
      while (node) {
        if (node.tagName === 'DETAILS' && !node.open) node.open = true;
        node = node.parentElement;
      }
    } catch (e) {}
  }

  const MENU_ENABLED_SELECTORS = [
    '#edit-menu-enabled',
    'input[name="menu[enabled]"]',
    'input[data-drupal-selector="edit-menu-enabled"]'
  ];
  const PATHAUTO_SELECTORS = [
    '#edit-path-0-pathauto',
    'input[name="path[0][pathauto]"]',
    'input[name="path[pathauto]"]',
    'input[data-drupal-selector="edit-path-0-pathauto"]'
  ];

  function findCheckedBySelectors(doc, selectors) {
    for (const sel of selectors) {
      try {
        const el = doc.querySelector(sel);
        if (el && el.type === 'checkbox') return { found: true, checked: !!el.checked };
      } catch (e) {}
    }
    return { found: false, checked: false };
  }

  /**
   * Saving a node makes Drupal re-assert its menu link and (with Pathauto)
   * regenerate its URL alias. Detect those settings so the run can skip the
   * page instead of triggering a rebuild as a side effect of setting Teams.
   */
  function getPageSaveRisks(doc) {
    const risks = [];
    const menu = findCheckedBySelectors(doc, MENU_ENABLED_SELECTORS);
    if (menu.checked) risks.push('menu link enabled');
    const pathauto = findCheckedBySelectors(doc, PATHAUTO_SELECTORS);
    if (pathauto.checked) risks.push('automatic URL alias enabled');
    return risks;
  }

  /** Current URL alias value, recorded so a caller can spot unexpected changes. */
  function getCurrentAlias(doc) {
    const selectors = [
      '#edit-path-0-alias',
      'input[name="path[0][alias]"]',
      'input[name="path[alias]"]'
    ];
    for (const sel of selectors) {
      try {
        const el = doc.querySelector(sel);
        if (el) return (el.value || '').trim();
      } catch (e) {}
    }
    return '';
  }

  /* ── Read-only snapshot of the node edit form (title, menu, URL alias) ── */

  function normText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  /** Form control whose <label> text matches `re` (fallback for unknown field names). */
  function findControlByLabel(root, re) {
    const doc = root.ownerDocument || root;
    try {
      for (const label of root.querySelectorAll('label')) {
        if (!re.test(normText(label.textContent))) continue;
        const forId = label.getAttribute('for');
        if (forId) {
          const el = doc.getElementById(forId);
          if (el) return el;
        }
        const inner = label.querySelector('input, select, textarea');
        if (inner) return inner;
        const wrap = label.closest('.form-item, .js-form-item');
        const sib = wrap && wrap.querySelector('input, select, textarea');
        if (sib) return sib;
      }
    } catch (e) {}
    return null;
  }

  function findControl(doc, selectors, labelRe) {
    for (const sel of selectors) {
      try {
        const el = doc.querySelector(sel);
        if (el) return el;
      } catch (e) {}
    }
    return labelRe ? findControlByLabel(doc, labelRe) : null;
  }

  /** Value as a comparable string; null = field not on this form. */
  function controlValue(el) {
    if (!el) return null;
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? 'on' : 'off';
    if (el.tagName === 'SELECT') {
      const opt = el.options[el.selectedIndex];
      if (!opt) return '';
      // Parent options are indented with dashes ("-- About"); keep the value too
      // so two same-named parents can be told apart.
      const text = normText(opt.textContent).replace(/^-+\s*/, '');
      return `${text} [${el.value}]`;
    }
    return normText(el.value);
  }

  const NODE_SETTING_FIELDS = [
    {
      key: 'title',
      selectors: ['#edit-title-0-value', 'input[name="title[0][value]"]'],
      label: /^title\b/i
    },
    {
      key: 'provide_menu_link',
      selectors: MENU_ENABLED_SELECTORS,
      label: /^provide a menu link$/i
    },
    {
      key: 'menu_link_title',
      selectors: ['#edit-menu-title', 'input[name="menu[title]"]'],
      label: /^menu link title$/i
    },
    {
      key: 'parent_link',
      selectors: ['#edit-menu-menu-parent', 'select[name="menu[menu_parent]"]'],
      label: /^parent link$/i
    },
    {
      key: 'weight',
      selectors: ['#edit-menu-weight', 'input[name="menu[weight]"]', 'select[name="menu[weight]"]'],
      label: /^weight$/i,
      // A bare "Weight" label also exists elsewhere on node forms; only trust
      // a label match inside the menu settings group.
      labelScope: '#edit-menu, [data-drupal-selector="edit-menu"], .menu-link-form'
    },
    {
      key: 'enable_in_menu',
      selectors: [
        'input[name="menu[menu_enabled]"]',
        'input[name="menu[link_enabled]"]',
        'input[name="menu[visible]"]'
      ],
      label: /^enable in menu$/i
    },
    {
      key: 'auto_url_alias',
      selectors: PATHAUTO_SELECTORS,
      label: /^generate automatic url alias$/i
    },
    {
      key: 'url_alias',
      selectors: ['#edit-path-0-alias', 'input[name="path[0][alias]"]', 'input[name="path[alias]"]'],
      label: /^url alias$/i
    }
  ];

  function readNodeSettings(doc) {
    const settings = {};
    for (const f of NODE_SETTING_FIELDS) {
      let el = findControl(doc, f.selectors, null);
      if (!el && f.label) {
        let root = doc;
        if (f.labelScope) {
          try {
            root = doc.querySelector(f.labelScope);
          } catch (e) {
            root = null;
          }
        }
        if (root) el = findControlByLabel(root, f.label);
      }
      settings[f.key] = controlValue(el);
    }
    return settings;
  }

  /**
   * The page's real URL: where Drupal sends /node/<id>. The alias field can
   * hold only the last segment, so it can't show a duplicated parent path.
   * no-store: a cached redirect would hide a change. null = could not read it.
   */
  async function readPublicUrl() {
    const m = window.location.pathname.match(/^\/node\/(\d+)\/edit\/?$/);
    if (!m) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(`/node/${m[1]}`, {
        credentials: 'include',
        cache: 'no-store',
        signal: ctrl.signal
      });
      const u = new URL(res.url);
      if (!res.ok || u.origin !== window.location.origin) return null;
      // Still on /node/<id>: with no alias, that IS the page's address. With an
      // alias it means the site didn't redirect, so we can't tell.
      if (/^\/node\/\d+\/?$/.test(u.pathname)) {
        return getCurrentAlias(document) ? null : `${u.origin}/node/${m[1]}`;
      }
      return u.origin + u.pathname;
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /* ─── page finder: read the admin content list (read-only) ───────────── */

  const CONTENT_LIST_PATH = '/admin/content';
  const MAX_LIST_PAGES = 400; // 50 rows each: plenty, and stops a runaway loop

  async function fetchDoc(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const res = await fetch(url, { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
      if (res.status === 401 || res.status === 403) {
        throw new Error('Access denied — log in to this site in the tab, then try again.');
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const html = await res.text();
      return new DOMParser().parseFromString(html, 'text/html');
    } finally {
      clearTimeout(timer);
    }
  }

  function readTeamOptions(doc) {
    const sel = doc.querySelector('select[name="teams"]');
    if (!sel) return [];
    return [...sel.options]
      .filter((o) => o.value && o.value !== 'All' && o.value !== '0' && !/^-\s*any\s*-$/i.test(normText(o.textContent)))
      .map((o) => ({ value: o.value, text: normText(o.textContent) }));
  }

  /** Rows of one admin/content page: node id, title, public (alias) URL. */
  function readContentRows(doc) {
    const out = [];
    const table = [...doc.querySelectorAll('table')].find((t) => t.querySelector('tbody tr td'));
    if (!table) return out;
    for (const tr of table.querySelectorAll('tbody tr')) {
      const edit = tr.querySelector('a[href*="/node/"][href*="/edit"]');
      const m = edit && edit.getAttribute('href').match(/\/node\/(\d+)\/edit/);
      if (!m) continue;
      const titleLink = [...tr.querySelectorAll('a[href]')].find(
        (a) => !/\/(edit|delete)(\?|$)/.test(a.getAttribute('href')) && normText(a.textContent)
      );
      const href = titleLink ? new URL(titleLink.getAttribute('href'), window.location.origin) : null;
      out.push({
        nid: m[1],
        title: titleLink ? normText(titleLink.textContent) : '',
        url: href ? href.origin + href.pathname : `${window.location.origin}/node/${m[1]}`
      });
    }
    return out;
  }

  /** Every basic page matching the filters, following the pager to the end. */
  async function listContentPages({ teams, status, label }) {
    const items = new Map();
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      // Leave out filters we don't set: the "any" value differs by site ("All" or "0").
      const q = new URLSearchParams({ type: 'page' });
      if (status && status !== 'All') q.set('status', status);
      if (teams) q.set('teams', teams);
      q.set('page', String(page));
      const doc = await fetchDoc(`${CONTENT_LIST_PATH}?${q}`);
      if (page === 0 && !doc.querySelector('select[name="teams"]')) {
        throw new Error('This site\'s content list has no Teams filter (or you are not logged in).');
      }
      const rows = readContentRows(doc);
      for (const r of rows) items.set(r.nid, r);
      chrome.runtime
        .sendMessage({ type: 'FINDER_PROGRESS', label, listPage: page + 1, found: items.size })
        .catch(() => {});
      const next = doc.querySelector('.pager__item--next a, li.pager-next a, a[rel="next"]');
      if (!rows.length || !next) break;
    }
    return [...items.values()];
  }

  /* ─── page export: the site's own content CSV export (read-only) ──────── */

  const EXPORT_MAX_STEPS = 2000;

  /**
   * Runs the content list's CSV export (views_data_export batch) with these filters
   * and returns the CSV text. Same as clicking the CSV button under the list.
   */
  async function exportContentCsv({ teams, status }) {
    const q = new URLSearchParams({ type: 'page' });
    if (status && status !== 'All') q.set('status', status);
    if (teams) q.set('teams', teams);
    const listDoc = await fetchDoc(`${CONTENT_LIST_PATH}?${q}`);
    const link = [...listDoc.querySelectorAll('a[href]')].find((a) => {
      const href = a.getAttribute('href') || '';
      return /content-export/.test(href) || (/_format=csv/.test(href) && /csv/i.test(a.textContent + a.className));
    });
    if (!link) throw new Error('No CSV export button on this site’s content list.');
    const exportUrl = new URL(link.getAttribute('href'), window.location.origin).href;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    let start;
    try {
      start = await fetch(exportUrl, { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (start.status === 401 || start.status === 403) {
      throw new Error('Access denied — log in to this site in the tab, then try again.');
    }
    if (!start.ok) throw new Error(`HTTP ${start.status} starting the export`);
    if (/text\/csv/.test(start.headers.get('content-type') || '')) return start.text();

    const batchId = new URL(start.url).searchParams.get('id');
    if (!batchId) throw new Error('The export did not start a batch job.');
    for (let step = 0; step < EXPORT_MAX_STEPS; step += 1) {
      const res = await fetch(`/batch?id=${encodeURIComponent(batchId)}&op=do`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: ''
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} while exporting`);
      const j = await res.json();
      if (j.status === false) throw new Error(`The export failed: ${normText(j.data || j.message || '')}`);
      const pct = Number(j.percentage) || 0;
      chrome.runtime.sendMessage({ type: 'EXPORT_PROGRESS', percentage: pct }).catch(() => {});
      if (pct >= 100) break;
    }
    const done = await fetchDoc(`/batch?id=${encodeURIComponent(batchId)}&op=finished`);
    const fileLink = [...done.querySelectorAll('a[href]')].find((a) => /\.csv(\?|$)/i.test(a.getAttribute('href')));
    if (!fileLink) throw new Error('The export finished but no CSV file link was found.');
    const file = await fetch(new URL(fileLink.getAttribute('href'), window.location.origin).href, {
      credentials: 'include',
      cache: 'no-store'
    });
    if (!file.ok) throw new Error(`HTTP ${file.status} downloading the export`);
    return file.text();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'EXPORT_CONTENT_CSV') {
      (async () => {
        try {
          const csv = await exportContentCsv({ teams: msg.teamValue, status: msg.publishedOnly ? '1' : 'All' });
          sendResponse({ ok: true, origin: window.location.origin, csv });
        } catch (e) {
          sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
        }
      })();
      return true;
    }

    // Read-only: GET one node edit form on this site and return its HTML.
    if (msg.type === 'FETCH_EDIT_HTML') {
      (async () => {
        const path = String(msg.path || '');
        if (!/^\/node\/\d+\/edit$/.test(path)) {
          sendResponse({ ok: false, error: 'Not a node edit path' });
          return;
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        try {
          const res = await fetch(path, { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
          const html = await res.text();
          sendResponse({ ok: res.ok, status: res.status, finalPath: new URL(res.url).pathname, html });
        } catch (e) {
          sendResponse({ ok: false, status: 0, error: e && e.name === 'AbortError' ? 'Timed out after 60s' : String(e) });
        } finally {
          clearTimeout(timer);
        }
      })();
      return true;
    }

    if (msg.type === 'LIST_CONTENT_TEAMS') {
      (async () => {
        try {
          const doc = await fetchDoc(`${CONTENT_LIST_PATH}?type=page`);
          sendResponse({ ok: true, origin: window.location.origin, teams: readTeamOptions(doc) });
        } catch (e) {
          sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
        }
      })();
      return true;
    }

    if (msg.type === 'FIND_PAGES_MISSING_TEAM') {
      (async () => {
        try {
          const status = msg.publishedOnly ? '1' : 'All';
          const all = await listContentPages({ status, label: 'all pages' });
          const withTeam = await listContentPages({ status, teams: msg.teamValue, label: 'pages with the team' });
          const allIds = new Set(all.map((r) => r.nid));
          if (withTeam.some((r) => !allIds.has(r.nid))) {
            throw new Error(
              `The full page list (${all.length}) is missing pages that have the team (${withTeam.length}). ` +
                'The content list filters may work differently on this site — nothing was downloaded.'
            );
          }
          const has = new Set(withTeam.map((r) => r.nid));
          sendResponse({
            ok: true,
            origin: window.location.origin,
            total: all.length,
            withTeam: withTeam.length,
            missing: all.filter((r) => !has.has(r.nid))
          });
        } catch (e) {
          sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
        }
      })();
      return true;
    }

    if (msg.type === 'CAPTURE_NODE_SETTINGS') {
      (async () => {
        try {
          const settings = readNodeSettings(document);
          const cbs = getPageTeamCheckboxes(document);
          // Team checkboxes not found → leave both null ("(not on form)").
          if (cbs.length) {
            settings.teams = cbs
              .filter((cb) => cb.checked)
              .map((cb) => labelTextForCheckbox(document, cb))
              .filter(Boolean)
              .sort()
              .join('; ');
            if (msg.teamName) {
              const target = findCheckboxForTeamName(document, cbs, msg.teamName);
              settings.has_target_team = !target ? 'team not found' : target.checked ? 'yes' : 'no';
            }
          }
          const isEditForm =
            /\/edit\/?$/.test(window.location.pathname) && settings.title !== null;
          if (isEditForm) settings.public_url = await readPublicUrl();
          sendResponse({
            ok: isEditForm,
            settings,
            url: window.location.href,
            notes: isEditForm ? '' : 'not a node edit form (signed out, no access, or redirected)'
          });
        } catch (e) {
          sendResponse({ ok: false, settings: null, notes: String(e) });
        }
      })();
      return true;
    }

    if (msg.type === 'ASSIGN_TEAM') {
      (async () => {
        let result = { status: 'error', notes: 'assign handler did not finish' };
        try {
          const teamName = msg.teamName;
          const blockIndex = typeof msg.blockIndex === 'number' ? msg.blockIndex : 0;
          if (!teamName) {
            result = { status: 'error', notes: 'missing teamName' };
          } else {
            const links = collectEditLinks(document);
            if (!links.length || !links[blockIndex]) {
              result = {
                status: 'error',
                notes: `edit link not found for blockIndex ${blockIndex}`
              };
            } else {
              links[blockIndex].click();
              const doc = await waitForTeamsFormDoc();
              if (!doc) {
                result = { status: 'error', notes: 'team checkboxes not found (modal/iframe)' };
              } else {
                const allCbs = getTeamCheckboxes(doc);
                if (!allCbs.length) {
                  result = { status: 'error', notes: 'no team checkboxes found' };
                } else {
                  const targetCb = findCheckboxForTeamName(doc, allCbs, teamName);
                  if (!targetCb) {
                    result = {
                      status: 'team_option_not_found',
                      notes: `checkbox for "${teamName}" not found`
                    };
                  } else if (targetCb.checked) {
                    result = { status: 'already_set', notes: 'target team already selected' };
                  } else {
                    ensureCheckboxChecked(targetCb);
                    if (!targetCb.checked) {
                      result = { status: 'error', notes: 'could not check team checkbox' };
                    } else {
                      await sleep(400);
                      const saveBtn = findSaveButton(doc);
                      if (!saveBtn) {
                        result = {
                          status: 'error',
                          notes: 'Save button not found (form or dialog title bar)'
                        };
                      } else {
                        saveBtn.click();
                        const postSave =
                          typeof msg.postSaveWaitMs === 'number' && msg.postSaveWaitMs >= 0
                            ? msg.postSaveWaitMs
                            : 1200;
                        await sleep(postSave);
                        result = { status: 'success', notes: '' };
                      }
                    }
                  }
                }
              }
            }
          }
        } catch (e) {
          result = { status: 'error', notes: String(e) };
        }
        try {
          sendResponse(result);
        } catch (e) {}
        closeBlockModal();
      })();
      return true;
    }

    if (msg.type === 'ASSIGN_PAGE_TEAM') {
      (async () => {
        let responded = false;
        function respond(r) {
          if (responded) return;
          responded = true;
          try {
            sendResponse(r);
          } catch (e) {}
        }
        try {
          const teamName = msg.teamName;
          if (!teamName) {
            respond({ status: 'error', notes: 'missing teamName' });
            return;
          }
          const allCbs = getPageTeamCheckboxes(document);
          if (!allCbs.length) {
            respond({ status: 'error', notes: 'no team checkboxes on page edit form' });
            return;
          }
          const targetCb = findCheckboxForTeamName(document, allCbs, teamName);
          if (!targetCb) {
            respond({
              status: 'team_option_not_found',
              notes: `checkbox for "${teamName}" not found`
            });
            return;
          }
          if (targetCb.checked) {
            respond({ status: 'already_set', notes: 'page team already selected' });
            return;
          }

          // Saving would be a real write — refuse if Drupal would rebuild the
          // menu link or URL alias as a side effect.
          if (msg.skipMenuRiskPages !== false) {
            const risks = getPageSaveRisks(document);
            if (risks.length) {
              respond({
                status: 'skipped_menu_risk',
                notes: `not saved — ${risks.join(' + ')}; saving would let Drupal rebuild it`,
                alias: getCurrentAlias(document)
              });
              return;
            }
          }
          openContainingDetails(targetCb);
          ensureCheckboxChecked(targetCb);
          if (!targetCb.checked) {
            respond({ status: 'error', notes: 'could not check page team checkbox' });
            return;
          }
          await sleep(300);
          const saveBtn = findSaveButton(document);
          if (!saveBtn) {
            respond({ status: 'error', notes: 'Save button not found on page edit form' });
            return;
          }
          // Respond BEFORE clicking Save: saving the node navigates the tab away
          // and would close the message port before a later response could send.
          respond({ status: 'success', notes: '' });
          saveBtn.click();
        } catch (e) {
          respond({ status: 'error', notes: String(e) });
        }
      })();
      return true;
    }

    if (msg.type === 'SCAN_BLOCKS') {
      try {
        const blocks = [];
        const linkEls = collectEditLinks(document);
        const origin = window.location.origin;

        for (const a of linkEls) {
          const href = a.getAttribute('href') || '';
          if (!isBlockEditHref(href) && !isEditThisBlockAnchor(a)) continue;
          const label = a.getAttribute('title') || a.textContent.trim() || 'Block';
          let path = href.split('#')[0];
          if (!path || path === '#' || path.toLowerCase().indexOf('javascript:') === 0) {
            try {
              path = (a.href && a.href.split('#')[0]) || '';
            } catch (e) {
              path = '';
            }
          }
          const editUrl =
            path && path.indexOf('http') === 0
              ? path.split('?')[0]
              : path
                ? `${origin}${path.split('?')[0]}`
                : label;
          blocks.push({ label, editUrl, hasTeam: false });
        }
        sendResponse({
          blocks,
          pageTitle: document.title || '',
          pageEditUrl: getPageEditUrl(document)
        });
      } catch (e) {
        sendResponse({ blocks: [], pageTitle: document.title || '', pageEditUrl: '' });
      }
    }
  });
})();
