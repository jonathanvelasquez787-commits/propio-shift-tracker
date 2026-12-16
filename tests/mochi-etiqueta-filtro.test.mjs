import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isMochiCall, preserveCallRecords } from '../js/call-records.js';
import { callRecordSource, matchesCallReview } from '../js/call-review-model.js';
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


const withTool = call => ({ ...call, records: { ...call.records, tool: { startISO: call.startISO, endISO: call.endISO, durationMs: 420000, pay: 0.84, detectedBy: 'tool' } } });
const chip = html => [...html.matchAll(/<div class="tbl-row-title">.*?<\/div>/gs)].map(m => (m[0].match(/class="call-origin-tag"[^>]*>([^<]*)</) || [])[1]);

test('la etiqueta verde de la lista dice Mochi en las de Mochi y Propio en las de Propio, también con medición de la tool', () => {
  assert.deepEqual(chip(renderList([mochiNew, mochiOld, propio])), ['Mochi', 'Mochi', 'Propio']);
  assert.deepEqual(chip(renderList([withTool(mochiNew), withTool(propio)])), ['Mochi + Tool', 'Propio + Tool']);
  const onlyTool = { id: 'live', source: 'live', customerId: 'Manual', callDate: '11/28/2026', callStart: '8:10 AM', startISO: iso(10), endISO: iso(17), durationMin: 7, pay: '0.84', billable: 'Yes', dropped: 'No' };
  assert.deepEqual(chip(renderList([onlyTool])), ['Tool']);
});

test('el filtro Estado separa las llamadas de Mochi de las oficiales de Propio y la lista sigue diciendo «Importado de Mochi»', () => {
  assert.equal(callRecordSource(mochiNew), 'mochi');
  assert.equal(callRecordSource(mochiOld), 'mochi');
  assert.equal(callRecordSource(propio), 'official');
  for (const [call, official, mochi] of [[mochiNew, false, true], [mochiOld, false, true], [propio, true, false]]) {
    assert.equal(matchesCallReview(call, '', 'official'), official);
    assert.equal(matchesCallReview(call, '', 'mochi'), mochi);
    assert.equal(matchesCallReview(call, '', 'all'), true);
  }
  const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<option value="official">Oficiales importadas</option><option value="mochi">Mochi</option>'));
  const list = renderList([mochiNew, propio]);
  assert.equal(list.split('Importado de Mochi').length - 1, 1);
  assert.equal(list.split('Oficial · importado').length - 1, 1);
});

test('la nota de pie del detalle dice «Mochi no expone…» en las de Mochi y «Propio no expone…» en las de Propio', () => {
  for (const call of [mochiNew, mochiOld]) {
    const html = renderDetail(call);
    assert.ok(html.includes('Mochi no expone aquí los segundos originales.') && !html.includes('Propio no expone'));
  }
  const html = renderDetail(propio);
  assert.ok(html.includes('Propio no expone aquí los segundos originales.') && !html.includes('Mochi no expone'));
});
