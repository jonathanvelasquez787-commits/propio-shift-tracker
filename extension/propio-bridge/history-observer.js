import { readPortalHistory } from '../../js/propio-history.js';
import { readPortalRecords } from '../../js/propio-history-records.js';
import { readPortalPaginator, portalRangeContext, collectPortalPages } from '../../js/propio-history-pages.js';
import { portalFieldShows, portalTypingForms } from '../../js/propio-history-range.js';

const CHANGE_WAIT_MS = 6000;

export function createHistoryObserver({ document, documentId, send, now = () => Date.now() }) {
  const visible = element => !element.hidden && element.getClientRects().length > 0 && document.defaultView.getComputedStyle(element).visibility !== 'hidden';
  let enabled = false, stopped = false, candidate = '', candidateAt = 0, sent = '', running = null, scanned = '', lastScanAt = 0, internal = 0;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function snapshot(force = false) {
    const found = readPortalHistory(document, visible);
    if (!found) return null;
    const pager = readPortalPaginator(found.table, visible);
    const rows = enabled || force ? readPortalRecords(found.table, visible, now()) : { records: [], invalid: 0 };
    if (!rows) return null;
    return { ...found, ...rows, pager, range: pager?.range, context: portalRangeContext(document, found.table), hasFirst: Boolean(pager?.buttons.first) };
  }
  async function publish(found, coverage = 'page', records = found.records, count = found.summary.count, invalid = found.invalid) {
    for (let i = 0; i < Math.max(1, records.length); i += 100) {
      const result = await send({ kind: 'portal-history', documentId, count, invalid, coverage, records: records.slice(i, i + 100) });
      if (!result?.ok) return false;
    }
    return true;
  }
  function todayRange() {
    const day = new Date(now()), iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const us = `${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`;
    const long = day.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const fields = [...document.querySelectorAll('input.mat-datepicker-input, input[type="date"]')].filter(visible);
    return fields.length === 2 && fields.every(input => [iso, us, long, us.replace(/^(\d)\//, '0$1/').replace(/\/(\d)\//, '/0$1/')].includes(input.value.trim()));
  }
  async function walkPages(run) {
    const pages = new Map();
    const read = () => {
      const found = snapshot(run.force);
      if (found && !run.controller.signal.aborted && found.range) pages.set(found.range.start, found);
      return found;
    };
    await collectPortalPages({ read, signal: run.controller.signal, canRestore: () => !run.external,
      move: async action => {
        const before = snapshot(run.force), button = before?.pager?.buttons[action];
        if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') throw Error('Paginación no disponible');
        const expected = action === 'first' ? 1 : action === 'previous' ? Math.max(1, before.range.start - before.range.size) : before.range.start + before.range.size;
        let changedAt = 0;
        const observer = new document.defaultView.MutationObserver(() => { changedAt = now(); });
        observer.observe(before.table, { childList: true, subtree: true, characterData: true });
        try {
          button.click(); const deadline = now() + 15000;
          while (now() < deadline) {
            if (run.external) throw Error('Historial cambiado');
            const found = snapshot(run.force);
            if (!found || found.context !== run.context) throw Error('Historial cambiado');
            const loading = found.table.closest('[aria-busy="true"]') || [...found.table.parentElement.querySelectorAll('[role="progressbar"],mat-progress-bar,mat-progress-spinner')].some(visible);
            if (changedAt && now() - changedAt >= 250 && !loading && found.range?.start === expected && found.summary.count === found.range.end - found.range.start + 1) return found;
            await pause(80);
          }
          throw Error('Historial sin confirmar');
        } finally { observer.disconnect(); }
      } });
    const values = [...pages.values()];
    return { records: values.flatMap(page => page.records), invalid: values.reduce((sum, page) => sum + page.invalid, 0) };
  }
  async function scan(initial) {
    const key = `${initial.context}|${initial.range.total}`;
    if (running || document.documentElement.dataset.propioHistoryScan || !todayRange() || initial.range.total > 2000 || (scanned === key && now() - lastScanAt < 30000)) return;
    scanned = key; lastScanAt = now();
    const run = running = { controller: new AbortController(), context: initial.context, external: false };
    document.documentElement.dataset.propioHistoryScan = 'recovery';
    try {
      const all = await walkPages(run);
      if (all && !run.controller.signal.aborted && !run.external) {
        if (await publish(initial, 'range', all.records, initial.range.total, all.invalid)) { scanned = key; lastScanAt = now(); }
      }
    } catch { /* Keep the visible-page recovery; a partial scan never claims full coverage. */ }
    finally { if (document.documentElement.dataset.propioHistoryScan === 'recovery') delete document.documentElement.dataset.propioHistoryScan; running = null; }
  }
  function dateFields() { return [...document.querySelectorAll('input.mat-datepicker-input, input[type="date"]')].filter(visible); }
  function typeDay(input, text) {
    internal++;
    try {
      input.focus?.();
      const setter = Object.getOwnPropertyDescriptor(document.defaultView.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, text); else input.value = text;
      for (const kind of ['input', 'change', 'blur']) input.dispatchEvent(new document.defaultView.Event(kind, { bubbles: true }));
    } finally { internal--; }
  }
  const APPLY_LABEL = /^(search|buscar|apply|aplicar|filter|filtrar|go|ir|show|mostrar)$/i;
  function applyButton(fields) {
    let scope = fields[0].parentElement;
    for (let i = 0; i < 6 && scope && !scope.contains(fields[1]); i++) scope = scope.parentElement;
    for (let i = 0; i < 8 && scope; i++, scope = scope.parentElement) {
      const button = [...scope.querySelectorAll('button')].filter(visible).find(item => APPLY_LABEL.test(String(item.innerText ?? item.textContent).trim()));
      if (button) return button;
    }
    return null;
  }
  async function pressApply() {
    for (let attempt = 0; attempt < 6; attempt++) {
      const fields = dateFields(), button = fields.length === 2 ? applyButton(fields) : null;
      if (!button) return false;
      if (!button.disabled && button.getAttribute('aria-disabled') !== 'true') { internal++; try { button.click(); } finally { internal--; } return true; }
      await pause(250);
    }
    return false;
  }
  const rowsState = found => found ? JSON.stringify([found.range, found.signature, found.records]) : '';
  // Pone un rango en los campos de fecha de Propio y espera a que la tabla deje de cambiar.
  async function showRange(from, to, run) {
    const fields = dateFields();
    if (fields.length !== 2) return 'no-date-fields';
    const typing = !(portalFieldShows(fields[0], from) && portalFieldShows(fields[1], to));
    const before = rowsState(snapshot(true));
    let changedAt = now(), touched = false, watched = null;
    const observer = new document.defaultView.MutationObserver(() => { changedAt = now(); touched = true; });
    const watch = table => { if (table && table !== watched) { if (watched) touched = true; watched = table; observer.observe(table, { childList: true, subtree: true, characterData: true }); } };
    watch(readPortalHistory(document, visible)?.table);
    try {
      if (typing) {
        const forms = [portalTypingForms(from, fields[0].value), portalTypingForms(to, fields[1].value)];
        for (let attempt = 0; attempt < forms[0].length; attempt++) {
          const live = dateFields();
          if (live.length !== 2) break;
          typeDay(live[0], forms[0][attempt]); typeDay(live[1], forms[1][Math.min(attempt, forms[1].length - 1)]);
          await pause(250);
          const after = dateFields();
          if (after.length === 2 && portalFieldShows(after[0], from) && portalFieldShows(after[1], to)) break;
        }
        await pressApply();
      }
      const started = now(), deadline = started + 20000;
      while (now() < deadline) {
        if (run.external) return 'user-interrupted';
        const found = snapshot(true), now2 = now();
        if (found) { watch(found.table); if (rowsState(found) !== before) touched = true; }
        const loading = found && (found.table.closest('[aria-busy="true"]') || [...found.table.parentElement.querySelectorAll('[role="progressbar"],mat-progress-bar,mat-progress-spinner')].some(visible));
        if (loading) touched = true;
        const live = dateFields(), showing = live.length === 2 && portalFieldShows(live[0], from) && portalFieldShows(live[1], to);
        if (live.length === 2 && !showing && now2 - started > 4000) return 'dates-not-applied';
        if (typing && !touched && now2 - started > CHANGE_WAIT_MS) return 'dates-not-applied';
        if (now2 - started >= 1500 && now2 - changedAt >= 800 && found?.range && !loading && found.summary.count === (found.range.total ? found.range.end - found.range.start + 1 : 0) &&
            showing && (!typing || touched)) return 'ok';
        await pause(100);
      }
      return 'dates-not-applied';
    } finally { observer.disconnect(); }
  }
  async function collectRange({ from, to }) {
    if (stopped || running || document.documentElement.dataset.propioHistoryScan) return { ok: false, reason: 'portal-busy' };
    if (!readPortalHistory(document, visible)) return { ok: false, reason: 'no-history' };
    const run = running = { controller: new AbortController(), context: '', external: false, force: true };
    document.documentElement.dataset.propioHistoryScan = 'fetch';
    const before = dateFields().map(input => input.value);
    try {
      const result = await showRange(from, to, run);
      if (result !== 'ok') return { ok: false, reason: result };
      const shown = dateFields().map(input => String(input.value).trim());
      const initial = snapshot(true);
      if (!initial?.range) return { ok: false, reason: 'scan-failed' };
      if (initial.range.total > 2000) return { ok: false, reason: 'too-many' };
      run.context = initial.context;
      const all = await walkPages(run);
      if (run.external) return { ok: false, reason: 'user-interrupted' };
      return { ok: true, records: all.records, invalid: all.invalid, total: initial.range.total, shown };
    } catch { return { ok: false, reason: run.external ? 'user-interrupted' : 'scan-failed' }; }
    finally {
      if (!run.external) {
        try {
          const fields = dateFields();
          if (fields.length === 2 && before.length === 2) { fields.forEach((input, index) => { if (input.value !== before[index]) typeDay(input, before[index]); }); }
        } catch { /* The portal keeps the dates it was left with. */ }
      }
      if (document.documentElement.dataset.propioHistoryScan === 'fetch') delete document.documentElement.dataset.propioHistoryScan;
      running = null;
    }
  }
  function interrupt(event) {
    if (!internal && running && (event.type !== 'click' || event.isTrusted)) { running.external = true; running.controller.abort(); }
  }
  for (const kind of ['click', 'input', 'change']) document.addEventListener(kind, interrupt, true);
  async function sample(historyEnabled) {
    if (stopped) return;
    if (typeof historyEnabled === 'boolean' && enabled !== historyEnabled) {
      enabled = historyEnabled; candidate = ''; sent = ''; scanned = '';
      if (!enabled) running?.controller.abort();
    }
    if (running || document.documentElement.dataset.propioHistoryScan) return;
    const found = snapshot();
    if (!found) { candidate = ''; sent = ''; return; }
    const key = JSON.stringify([found.context, found.range, found.signature, found.records, found.invalid, enabled]);
    if (key !== candidate) { candidate = key; candidateAt = now(); return; }
    if (now() - candidateAt < 750) return;
    if (key !== sent && await publish(found)) sent = key;
    if (enabled && found.pager && found.range.total > found.summary.count) void scan(found);
  }
  function stop() { stopped = true; running?.controller.abort(); for (const kind of ['click', 'input', 'change']) document.removeEventListener(kind, interrupt, true); }
  return { sample, stop, collectRange };
}
