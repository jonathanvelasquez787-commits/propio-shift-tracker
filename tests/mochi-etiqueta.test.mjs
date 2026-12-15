import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isMochiCall, preserveCallRecords } from '../js/call-records.js';
import { parseMochiCsv } from '../js/mochi-csv.js';
import { renderCallTable } from '../js/call-table-view.js';
import { openCallRecords } from '../js/call-records-view.js';

const iso = (min, sec = 0) => new Date(Date.UTC(2026, 10, 28, 14, min, sec)).toISOString();
const base = (over) => ({ id: 'x', source: 'import', callDate: '11/28/2026', callStart: '8:00 AM', startISO: iso(0), endISO: iso(7), durationMin: 7, pay: '0.84', billable: 'Yes', dropped: 'No', ...over });
const mochiNew = preserveCallRecords(base({ id: 'm1', customerId: '', importOrigin: 'mochi' }), null, iso(30));
const mochiOld = preserveCallRecords(base({ id: 'm0', customerId: '' }), null, iso(30));
const propio = preserveCallRecords(base({ id: 'p1', customerId: 'C-48977' }), null, iso(30));

const ui = (strings, ...values) => strings.reduce((s, part, i) => s + part + (values[i] ?? ''), '');

function renderList(calls) {
  const original = globalThis.document, wrap = { innerHTML: '' };
  globalThis.document = { getElementById: id => id === 'callTableWrap' ? wrap : null };
  try {
    renderCallTable({ ui, translateText: x => x, translateMarkup: x => x, getActiveDayKey: () => '11/28/2026', formatCallDayLabel: x => x,
      callsForDay: () => calls, dayActionRows: () => [], tableFilterMode: 'all', state: {}, higherRateBonusForCall: () => null,
      higherRateTierBadgeHtml: () => '', iconHtml: () => '', escapeHtml: String, parseMoney: Number, money: x => '$' + Number(x).toFixed(2),
      financeConvertedNote: () => '', timeLabelFromDate: () => '', formatMinutes: x => String(x) });
  } finally { globalThis.document = original; }
  return wrap.innerHTML;
}

function renderDetail(call) {
  const original = globalThis.document, content = { innerHTML: '', querySelectorAll: () => [] }, subtitle = { textContent: '' };
  globalThis.document = { getElementById: id => id === 'callRecordsContent' ? content : subtitle };
  try {
    openCallRecords({ data: () => ({ calls: [call], state: {}, settings: {} }), ui, translateText: x => x, escapeHtml: String, money: x => '$' + Number(x).toFixed(2),
      financeConvertedInline: () => '', displayLocale: () => 'en-US', formatDuration: ms => String(ms), openModal() {} }, call.id);
  } finally { globalThis.document = original; }
  return content.innerHTML;
}

test('una llamada del CSV de Mochi se reconoce, también las que se importaron con la 3.9.1 sin marca', () => {
  assert.equal(isMochiCall(mochiNew), true);
  assert.equal(isMochiCall(mochiOld), true, 'las de 3.9.1 no traen importOrigin: se reconocen por no tener Customer ID');
  assert.equal(isMochiCall(propio), false);
  assert.equal(isMochiCall(base({ customerId: 'C-1', importOrigin: undefined })), false);
  assert.equal(isMochiCall({ id: 'l', source: 'live', customerId: 'Manual' }), false);
  assert.equal(isMochiCall({ id: 'm', source: 'manual', customerId: 'Manual' }), false);
  assert.equal(isMochiCall(null), false);
  assert.equal(isMochiCall(base({ customerId: 'C-9' })), false, 'una oficial de Propio que reemplaza a una de Mochi ya no es de Mochi');
});

test('el CSV de Mochi deja cada fila marcada como importada de Mochi', () => {
  const csv = 'Project ID;Service Date;Start Time;Quantity;Earnings;Adjustment;Service Line;Surge;Billable;Dropped\n;11/28/2026;9:23 AM;7;$0.84;;;No;Yes;No\n';
  const toDate = (d, t) => new Date(`${d} ${t}`);
  const parsed = parseMochiCsv(csv, { toDateFromInputs: toDate, callDedupeKey: r => r.startISO, makeLocalId: () => 'id', maxDurationMin: 600 });
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].importOrigin, 'mochi');
  assert.equal(parsed.rows[0].customerId, '');
});

test('la lista muestra «Importado de Mochi» y «Registro de Mochi» sin el # vacío; las de Propio no cambian', () => {
  for (const call of [mochiNew, mochiOld]) {
    const html = renderList([call]);
    assert.match(html, /Importado de Mochi/);
    assert.match(html, /Registro de Mochi/);
    assert.ok(!html.includes('record-id'), 'sin # vacío');
    assert.ok(!html.includes('Oficial · importado') && !html.includes('Registro de Propio'));
  }
  const html = renderList([propio]);
  assert.match(html, /<span class="record-id">#C-48977<\/span>/);
  assert.match(html, /Oficial · importado/);
  assert.match(html, /Registro de Propio/);
  assert.ok(!html.includes('Mochi'));
});

test('el detalle dice «Registro informado por Mochi» y la tarjeta se llama Mochi; en Propio sigue igual', () => {
  const html = renderDetail(mochiNew);
  assert.match(html, /Registro informado por Mochi/);
  assert.match(html, /<strong>Mochi<\/strong>/);
  assert.ok(!html.includes('Registro informado por Propio') && !html.includes('<strong>Propio</strong>'));
  const same = renderDetail(propio);
  assert.match(same, /Registro informado por Propio/);
  assert.match(same, /<strong>Propio<\/strong>/);
});

test('el título de «Detalle de llamada» pierde el # vacío solo en las de Mochi', () => {
  const source = readFileSync(new URL('../js/calls.js', import.meta.url), 'utf8');
  assert.match(source, /isMochiCall\(call\) && !String\(call\.customerId \|\| ''\)\.trim\(\) \? translateText\('Detalle de llamada'\) : ui`Detalle de llamada · #\$\{call\.customerId\}`/);
});
