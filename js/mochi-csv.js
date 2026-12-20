// Lee el CSV que exporta Mochi, o el de esta app, y lo deja como filas listas para importCalls.
// No toca la app: lo que necesita de ella llega en `deps`.

const REQUIRED = [
  ['date', 'Service Date'],
  ['time', 'Start Time'],
  ['minutes', 'Quantity'],
  ['pay', 'Earnings'],
  ['billable', 'Billable'],
  ['dropped', 'Dropped'],
];

// Excel guarda en Windows (cp1252) y Mochi en UTF-8: se prueba UTF-8 estricto y, si no cuadra, cp1252.
export function decodeCsvBytes(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function detectDelimiter(line) {
  const count = char => line.split(char).length - 1;
  const best = [';', '\t', ','].map(char => [char, count(char)]).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

// CSV con comillas: una celda entre comillas puede traer el separador, comillas dobles ("") o saltos de línea.
// Cada SLICE líneas cede el control con [parte, hecho, total]: quien la maneja puede pintar la barra y dejar respirar la pantalla.
const SLICE = 4096;
function* splitCsv(text, delimiter, lines) {
  const rows = [];
  let cells = [], cell = '', quoted = false, line = 1, rowLine = 1, touched = false;
  const endRow = () => {
    cells.push(cell);
    if (touched || cells.some(value => value.trim())) rows.push({ cells, line: rowLine });
    cells = []; cell = ''; touched = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else { if (char === '\n') line++; cell += char; }
      continue;
    }
    if (char === '"' && !cell.trim()) { quoted = true; touched = true; cell = ''; continue; }
    if (char === delimiter) { cells.push(cell); cell = ''; touched = true; continue; }
    if (char === '\r') continue;
    if (char === '\n') { endRow(); line++; rowLine = line; if (line % SLICE === 0) yield [0, line, lines]; continue; }
    cell += char;
  }
  if (cell || cells.length) endRow();
  return rows;
}

const pad2 = value => String(value).padStart(2, '0');

// Mochi trae la fecha como MM/DD/YYYY o MM-DD-YYYY (mes primero en las dos). También se acepta AAAA-MM-DD.
function normalizeDate(raw) {
  const text = String(raw ?? '').trim();
  const monthFirst = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (monthFirst) return `${pad2(monthFirst[1])}/${pad2(monthFirst[2])}/${monthFirst[3]}`;
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return iso ? `${iso[2]}/${iso[3]}/${iso[1]}` : null;
}

// «4:54 p. m.» (con espacio duro), «4:54 PM» o 24 h («16:54») -> «4:54 PM».
function normalizeTime(raw) {
  const text = String(raw ?? '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
  const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s?(?:([ap])\.?\s?m\.?)?$/i);
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]), meridiem = match[3]?.toLowerCase();
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return null;
  const pm = meridiem ? meridiem === 'p' : hour >= 12;
  return `${hour % 12 || 12}:${match[2]} ${pm ? 'PM' : 'AM'}`;
}

// «$0,60» (coma decimal) y «1.234,56» pasan a punto decimal; «$1,234.56» queda como está.
function normalizePay(raw) {
  const text = String(raw ?? '').trim();
  if (/^\$?\s*\d{1,3}(\.\d{3})+,\d{1,2}$/.test(text)) return text.replace(/\./g, '').replace(',', '.');
  if (/^\$?\s*\d+,\d{1,2}$/.test(text)) return text.replace(',', '.');
  return text;
}

// CSV de «Exportar contabilidad» de esta app (español o inglés): se lee la tabla «Detalle de llamadas».
const OWN = [
  ['date', ['fecha', 'date']], ['customer', ['customer id']], ['time', ['inicio', 'home', 'start']],
  ['minutes', ['duración (min)', 'duration (min)']], ['billable', ['billable']], ['dropped', ['dropped']],
  ['pay', ['pago base ($)', 'base pay ($)']], ['bonus', ['higher rate ($)']],
];
const OWN_TIERS = [['bronze', .01], ['silver', .02], ['gold', .03]];

// El bono viaja congelado: la ventana Higher Rate que lo pagó puede no existir donde se importa.
// Con un nivel que no se reconoce, la app conserva el monto exacto del archivo.
function ownBonus(amount, minutes) {
  const tier = OWN_TIERS.find(([, rate]) => (rate * minutes).toFixed(2) === amount.toFixed(2));
  return { tier: tier ? tier[0] : 'Higher Rate', amount, windowId: '' };
}

function* parseOwnCsv(table, deps) {
  const { toDateFromInputs, callDedupeKey, makeLocalId, maxDurationMin } = deps;
  let columns = null;
  const header = table.findIndex(({ cells }) => {
    const names = cells.map(name => name.trim().toLowerCase());
    const found = OWN.map(([key, labels]) => [key, names.findIndex(name => labels.includes(name))]);
    if (found.some(([, index]) => index < 0)) return false;
    columns = Object.fromEntries(found);
    return true;
  });
  if (header < 0) return null;
  const rows = [], diagnostics = [], seen = new Set();
  rows.diagnostics = diagnostics;
  let at = 0;
  for (const { cells, line } of table.slice(header + 1)) {
    if (++at % SLICE === 0) yield [1, at, table.length];
    const cell = key => String(cells[columns[key]] ?? '').trim();
    const customerId = cell('customer');
    const callDate = normalizeDate(cell('date')), callStart = normalizeTime(cell('time'));
    const billable = cell('billable'), dropped = cell('dropped');
    const durationMin = cell('minutes') === '' ? NaN : Number(cell('minutes').replace(',', '.'));
    const pay = normalizePay(cell('pay')), amount = Number(pay.replace(/[$,\s]/g, ''));
    const bonus = Number(normalizePay(cell('bonus')).replace(/[$,\s]/g, ''));
    const start = callDate && callStart ? toDateFromInputs(callDate, callStart) : null;
    const reason = !start ? 'date-time'
      : !Number.isFinite(durationMin) || durationMin < 0 || durationMin > maxDurationMin ? 'duration'
      : !Number.isFinite(amount) || amount < 0 || amount > 1e9 || !Number.isFinite(bonus) || bonus < 0 || bonus > 1e9 ? 'pay'
      : !/^(yes|no)$/i.test(billable) || !/^(yes|no)$/i.test(dropped) ? 'flags' : null;
    if (reason) { diagnostics.push({ customerId, callDate: callDate || cell('date'), callStart: callStart || cell('time'), line, reason }); continue; }
    const row = { id: makeLocalId(), customerId, callDate, callStart, durationMin, billable, dropped, pay,
      startISO: start.toISOString(), endISO: new Date(start.getTime() + durationMin * 60000).toISOString(),
      countsAsProductive: billable.toLowerCase() === 'yes' && dropped.toLowerCase() === 'no' };
    // Una llamada que salió sin Customer ID es de Mochi: se sigue mostrando como tal.
    if (!customerId) row.importOrigin = 'mochi';
    if (bonus > 0) row.frozenHigherRateBonus = ownBonus(bonus, durationMin);
    const key = callDedupeKey(row);
    if (seen.has(key)) { diagnostics.push({ ...row, line, reason: 'duplicate-input' }); continue; }
    seen.add(key); rows.push(row);
  }
  return { rows, diagnostics, missing: [] };
}

// Lee el CSV por trozos: es un generador que cede [parte, hecho, total] y devuelve { rows, diagnostics, missing }.
function* parseMochiCsvSteps(text, deps) {
  const { toDateFromInputs, callDedupeKey, makeLocalId, maxDurationMin } = deps;
  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/);
  const firstLine = lines.find(line => line.trim()) || '';
  const table = yield* splitCsv(raw, detectDelimiter(firstLine), lines.length);
  const own = yield* parseOwnCsv(table, deps);
  if (own) return own;
  const rows = [], diagnostics = [], seen = new Set();
  rows.diagnostics = diagnostics;
  const headerRow = table[0];
  const columns = {};
  (headerRow?.cells || []).forEach((name, index) => {
    const key = REQUIRED.find(([, label]) => label.toLowerCase() === name.trim().toLowerCase());
    if (key && columns[key[0]] === undefined) columns[key[0]] = index;
  });
  const missing = REQUIRED.filter(([key]) => columns[key] === undefined).map(([, label]) => label);
  if (missing.length) return { rows, diagnostics, missing };

  let at = 0;
  for (const { cells, line } of table.slice(1)) {
    if (++at % SLICE === 0) yield [1, at, table.length];
    const cell = key => String(cells[columns[key]] ?? '').trim();
    const callDate = normalizeDate(cell('date')), callStart = normalizeTime(cell('time'));
    const billable = cell('billable'), dropped = cell('dropped');
    if (cells.length <= Math.max(...Object.values(columns))) { diagnostics.push({ line, reason: 'format', customerId: cells.join(' ').slice(0, 60) }); continue; }
    const durationMin = cell('minutes') === '' ? NaN : Number(cell('minutes').replace(',', '.'));
    const pay = normalizePay(cell('pay'));
    const amount = Number(pay.replace(/[$,\s]/g, ''));
    const start = callDate && callStart ? toDateFromInputs(callDate, callStart) : null;
    const reason = !start ? 'date-time'
      : !Number.isFinite(durationMin) || durationMin < 0 || durationMin > maxDurationMin ? 'duration'
      : !Number.isFinite(amount) || amount < 0 || amount > 1e9 ? 'pay'
      : !/^(yes|no)$/i.test(billable) || !/^(yes|no)$/i.test(dropped) ? 'flags' : null;
    if (reason) { diagnostics.push({ customerId: '', callDate: callDate || cell('date'), callStart: callStart || cell('time'), line, reason }); continue; }
    // Mochi no trae Customer ID: se guarda vacío para que nunca se confunda con una llamada oficial de Propio.
    const row = { id: makeLocalId(), customerId: '', importOrigin: 'mochi', callDate, callStart, durationMin, billable, dropped, pay,
      startISO: start.toISOString(), endISO: new Date(start.getTime() + durationMin * 60000).toISOString(),
      countsAsProductive: billable.toLowerCase() === 'yes' && dropped.toLowerCase() === 'no' };
    const key = callDedupeKey(row);
    if (seen.has(key)) { diagnostics.push({ ...row, line, reason: 'duplicate-input' }); continue; }
    seen.add(key); rows.push(row);
  }
  return { rows, diagnostics, missing: [] };
}

export { parseMochiCsvSteps };

// Igual que antes y de una sola vez (pruebas y quien no necesita barra).
export function parseMochiCsv(text, deps) {
  for (const step = parseMochiCsvSteps(text, deps);;) { const next = step.next(); if (next.done) return next.value; }
}
