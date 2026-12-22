// «Traer de Propio» en el Portal V2: elige el rango en el calendario del portal, toca Apply, recorre
// las páginas de «All jobs history» y al final repone las fechas que había. Solo toca el calendario y
// las páginas (nunca Accept, Reject ni el estado). Si la persona toca el portal, no se importa nada.
import { v2HistoryRows, readV2Row, isV2Call, centralDay } from './v2-history-reader.js';
import { usDayNumber } from '../../js/propio-history-range.js';

// El calendario sale en el idioma del navegador.
const MONTHS = ['enero,febrero,marzo,abril,mayo,junio,julio,agosto,septiembre,octubre,noviembre,diciembre',
  'january,february,march,april,may,june,july,august,september,october,november,december'].map(list => list.split(','));
const text = element => String(element?.textContent || '').replace(/\s+/g, ' ').trim();
const fail = reason => { throw Object.assign(new Error(reason), { reason }); };
// El temporizador se arma desde un mensaje para que Chrome no lo cuente como cadena (en segundo plano las frena a 1 por minuto).
const wait = ms => new Promise(resolve => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); setTimeout(resolve, ms); };
  channel.port2.postMessage(0);
});

function monthNumber(label) {
  const words = String(label || '').toLowerCase(), year = Number(words.match(/\b\d{4}\b/)?.[0]);
  const month = MONTHS.map(list => list.findIndex(name => words.includes(name))).find(index => index >= 0);
  return year && month !== undefined ? year * 12 + month : null;
}

// Un día local (MM/DD/YYYY) a la hora dada, en milisegundos.
function localTime(value, hour, minute) {
  const [month, day, year] = value.split('/').map(Number);
  return new Date(year, month - 1, day, hour, minute).getTime();
}

export async function collectV2Range({ document, location, from, to, now = () => Date.now(), pause = wait }) {
  let interrupted = false, previous = [];
  const touch = event => { if (event.isTrusted) interrupted = true; };
  const find = (selector, root = document) => root?.querySelectorAll(selector)[0] || null;
  const all = (selector, root = document) => [...(root?.querySelectorAll(selector) || [])];
  const field = () => find('[data-slot="datepicker-wrapper"] input');
  const toggle = () => find('[data-slot="datepicker-wrapper"] button');
  const popover = () => find('[data-slot="datepicker-popover"]');
  const calendarNow = () => find('[role="application"]', popover());
  const open = () => toggle()?.getAttribute('aria-expanded') === 'true';
  const shown = () => String(field()?.value || '').match(/\d{2}\/\d{2}\/\d{4}/g) || [];
  const shows = (start, end) => shown()[0] === start && shown()[1] === end;
  const usable = button => !!button && !button.disabled && button.getAttribute('disabled') === null &&
    button.getAttribute('aria-disabled') !== 'true';
  const press = (button, reason) => { if (!usable(button)) fail(reason); button.click(); };
  const pager = label => find(`[data-slot="pagination"] button[aria-label="${label}"]`);

  async function until(ready, reason, ms = 15000) {
    const deadline = now() + ms;
    for (;;) {
      if (interrupted) fail('user-interrupted');
      const value = ready();
      if (value) return value;
      if (now() >= deadline) fail(reason);
      await pause(100);
    }
  }

  async function dayCell(day) {
    const [month, date, year] = day.split('/').map(Number), wanted = year * 12 + month - 1;
    for (let step = 0; step < 240; step++) {
      const calendar = await until(calendarNow, 'dates-not-applied');
      const at = monthNumber(calendar.getAttribute('aria-label'));
      if (at === null) fail('no-date-fields');
      if (at === wanted) return all('td [role="button"]', calendar).find(cell => cell.getAttribute('data-outside-month') === null && text(cell) === String(date));
      press(find(`button[slot="${at > wanted ? 'previous' : 'next'}"]`, calendar), 'dates-not-applied');
      await until(() => monthNumber(calendarNow()?.getAttribute('aria-label')) !== at, 'dates-not-applied');
    }
    fail('dates-not-applied');
  }

  async function setRange(start, end) {
    if (shows(start, end)) return;
    if (!field() || !toggle()) fail('no-date-fields');
    if (!open()) toggle().click();
    for (const day of [start, end]) {
      press(await dayCell(day), 'dates-not-applied');
      await pause(150);
    }
    press(await until(() => all('button', popover()).find(button => text(button) === 'Apply'), 'dates-not-applied'), 'dates-not-applied');
    await until(() => !open() && shows(start, end), 'dates-not-applied');
  }

  // La tabla, sus resultados y la página actual; null mientras carga.
  function look() {
    const rows = v2HistoryRows(document);
    if (!rows || find('[data-slot="table-root"] [aria-busy="true"]') || find('[data-slot="table-root"] [role="progressbar"]')) return null;
    let total = null;
    for (const span of all('[data-slot="table-root"] span')) {
      const match = text(span).match(/^([\d,]+) results?$/i);
      if (match) total = Number(match[1].replace(/,/g, ''));
    }
    if (total === null && !rows.length && /no data available/i.test(text(find('table[aria-label="Data table"]')))) total = 0;
    const current = text(find('[data-slot="pagination"] button[aria-current="page"]'));
    return { total, page: Number(current) || 1, rows };
  }

  // Espera a que la tabla cumpla lo pedido y deje de cambiar.
  async function settle(valid, quiet, reason) {
    let key = '', since = 0;
    return until(() => {
      const found = look(), next = found && valid(found) ? JSON.stringify(found) : '';
      if (!next || next !== key) { key = next; since = now(); return null; }
      return now() - since >= quiet(next) ? found : null;
    }, reason, 45000);
  }

  try {
    for (const kind of ['pointerdown', 'keydown']) document.addEventListener?.(kind, touch, true);
    if (!/^\/portal\/?$/i.test(location.pathname) || !v2HistoryRows(document)) return { ok: false, reason: 'no-history' };
    // El portal usa hora central: con horario de verano, el final de un día local cae en el siguiente.
    const today = centralDay(now());
    const start = centralDay(localTime(from, 0, 0));
    let end = centralDay(localTime(to, 23, 59));
    if (usDayNumber(end) > usDayNumber(today)) end = today;
    if (usDayNumber(start) > usDayNumber(end)) return { ok: false, reason: 'future-range' };
    const inRange = found => found.total !== null && (found.total ? found.rows.length > 0 : !found.rows.length) &&
      found.rows.every(row => usDayNumber(row[1]) >= usDayNumber(start) && usDayNumber(row[1]) <= usDayNumber(end));
    previous = shown();
    const changing = !shows(start, end), before = JSON.stringify(look());
    await setRange(start, end);
    // Si la tabla sigue idéntica tras cambiar las fechas, se espera más: puede estar cargando todavía.
    let found = await settle(inRange, key => changing && key === before ? 8000 : 2000, 'dates-not-applied');
    while (usable(pager('Previous page'))) {
      const at = found.page;
      pager('Previous page').click();
      found = await settle(next => inRange(next) && next.page === at - 1, () => 1000, 'scan-failed');
    }
    const total = found.total, rows = [...found.rows];
    while (usable(pager('Next page'))) {
      const at = found.page, seen = JSON.stringify(found.rows);
      pager('Next page').click();
      found = await settle(next => inRange(next) && next.total === total && next.page === at + 1 && JSON.stringify(next.rows) !== seen, () => 1000, 'scan-failed');
      rows.push(...found.rows);
    }
    // Todas o ninguna: si no cuadra con «N results», no se importa.
    if (rows.length !== total) fail('scan-failed');
    const records = []; let invalid = 0;
    for (const row of rows.filter(isV2Call)) {
      const record = readV2Row(row, now());
      if (!record) invalid++;
      else if (usDayNumber(record.callDate) >= usDayNumber(from) && usDayNumber(record.callDate) <= usDayNumber(to)) records.push(record);
    }
    return { ok: true, records, invalid, total, shown: [start, end] };
  } catch (error) {
    return { ok: false, reason: interrupted ? 'user-interrupted' : error?.reason || 'scan-failed' };
  } finally {
    if (!interrupted) {
      try {
        if (open()) toggle().click();
        if (previous.length === 2) await setRange(previous[0], previous[1]);
        if (usable(pager('Page 1'))) pager('Page 1').click();
      } catch { /* El portal se queda con las fechas que tenga. */ }
    }
    for (const kind of ['pointerdown', 'keydown']) document.removeEventListener?.(kind, touch, true);
  }
}
