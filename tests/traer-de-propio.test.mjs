import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBridgeWorker } from '../extension/propio-bridge/bridge-worker.js';
import { PORTAL_ORIGIN } from '../js/propio-bridge-rules.js';
import { isoDayToUs, validateFetchRange, splitRecordsByRange, portalDayForms, portalFieldShows, portalTypingForms } from '../js/propio-history-range.js';
import { callsFetchMessage, fillCallsFetchToday, initCallsFetch } from '../js/calls-fetch.js';
import { setLanguage } from '../js/i18n.js';

setLanguage('es');

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const row = (customerId, callDate, callStart = '10:00 AM') => ({ customerId, callDate, callStart, durationMin: 5, billable: 'Yes', dropped: 'No', pay: '$0.60' });

test('traer de Propio: el rango acepta una fecha o un rango y rechaza fechas malas o futuras, sin tope de días', () => {
  assert.equal(isoDayToUs('2026-12-05'), '12/05/2026');
  assert.equal(isoDayToUs('2026-02-30'), null);
  assert.equal(isoDayToUs(''), null);
  assert.deepEqual(validateFetchRange('12/05/2026', '12/05/2026', '12/10/2026'), { ok: true, start: validateFetchRange('12/05/2026', '12/05/2026', '12/10/2026').start, end: validateFetchRange('12/05/2026', '12/05/2026', '12/10/2026').end });
  assert.equal(validateFetchRange('12/05/2026', '12/07/2026', '12/10/2026').ok, true);
  assert.equal(validateFetchRange('12/07/2026', '12/05/2026', '12/10/2026').reason, 'invalid-range');
  assert.equal(validateFetchRange('13/05/2026', '12/07/2026', '12/10/2026').reason, 'invalid-range');
  assert.equal(validateFetchRange('12/11/2026', '12/12/2026', '12/10/2026').reason, 'future-range');
  assert.equal(validateFetchRange('11/01/2026', '12/02/2026', '12/10/2026').ok, true);
  assert.equal(validateFetchRange('12/05/2025', '12/05/2026', '12/10/2026').ok, true);
  assert.equal(validateFetchRange('01/01/2020', '12/05/2026', '12/10/2026').ok, true);
});

test('traer de Propio: solo se quedan las llamadas de las fechas elegidas y las demás se cuentan', () => {
  const rows = [row('1', '12/04/2026'), row('2', '12/05/2026'), row('3', '12/07/2026'), row('4', '12/08/2026')];
  const { inside, outside } = splitRecordsByRange(rows, '12/05/2026', '12/07/2026');
  assert.deepEqual(inside.map(item => item.customerId), ['2', '3']);
  assert.equal(outside, 2);
  assert.deepEqual(splitRecordsByRange(rows, '12/09/2026', '12/09/2026'), { inside: [], outside: 4 });
  assert.ok(portalDayForms('12/05/2026').includes('12/5/2026'));
  assert.ok(portalDayForms('12/05/2026').includes('December 5, 2026'));
  assert.equal(portalFieldShows({ value: ' 12/5/2026 ' }, '12/05/2026'), true);
  assert.equal(portalFieldShows({ value: '12/6/2026' }, '12/05/2026'), false);
  assert.equal(portalTypingForms('11/05/2026', 'December 5, 2026')[0], 'November 5, 2026');
  assert.equal(portalTypingForms('11/05/2026', '12/5/2026')[0], '11/5/2026');
  assert.equal(portalTypingForms('11/05/2026', '12/05/2026')[0], '11/05/2026');
  assert.equal(portalTypingForms('11/05/2026', '2026-12-05')[0], '2026-11-05');
  assert.equal(portalTypingForms('11/05/2026', '')[0], 'November 5, 2026');
  assert.deepEqual([...portalTypingForms('11/05/2026', 'December 5, 2026')].sort(), ['11/05/2026', '11/5/2026', '2026-11-05', 'November 5, 2026']);
  assert.deepEqual(portalTypingForms('mañana', 'December 5, 2026'), []);
});

function workerFixture({ tabs = [{ id: 7, active: true }], answers = {}, scope = 'a'.repeat(64), portalTabs = {} } = {}) {
  const data = { 'bridge-v1': { schema: 1, accountScope: scope, mode: 'auto', tabs: portalTabs } }, sent = [];
  const api = { runtime: { id: 'extension-id', getURL: name => `chrome-extension://extension-id/${name}` },
    storage: { local: { async get(key) { return { [key]: structuredClone(data[key]) }; }, async set(update) { Object.assign(data, structuredClone(update)); } } },
    tabs: { async query() { return tabs; }, async sendMessage(id, packet) { sent.push({ id, packet }); const answer = answers[id]; if (answer instanceof Error) throw answer; return answer ?? null; }, async create() {}, async reload() {} } };
  const worker = createBridgeWorker(api, { now: () => Date.parse('2026-12-10T18:00:00.000Z') });
  const control = { id: 'extension-id', url: 'chrome-extension://extension-id/panel.html?popup=1' };
  return { sent, send: (packet, sender = control) => worker.message(packet, sender) };
}
const ask = { kind: 'fetch-propio-history', from: '12/05/2026', to: '12/07/2026' };

test('traer de Propio: el worker pide el rango al portal, revalida las filas y devuelve solo las de las fechas elegidas', async () => {
  const f = workerFixture({ answers: { 7: { ok: true, total: 5, invalid: 1, shown: ['December 5, 2026', 'x'.repeat(80), 'sobra'], records: [row('1', '12/04/2026'), row('2', '12/05/2026'), row('3', '12/06/2026'), { customerId: 'x' }] } } });
  const result = await f.send(ask);
  assert.equal(result.ok, true);
  assert.deepEqual(result.shown, ['December 5, 2026', 'x'.repeat(40)]);
  assert.deepEqual((await workerFixture({ answers: { 7: { ok: true, total: 0, invalid: 0, shown: 'no es lista', records: [] } } }).send(ask)).shown, []);
  assert.deepEqual(result.records.map(item => item.customerId), ['2', '3']);
  assert.equal(result.outside, 1);
  assert.equal(result.invalid, 2);
  assert.deepEqual(f.sent, [{ id: 7, packet: { kind: 'collect-history', from: '12/05/2026', to: '12/07/2026' } }]);
});

test('traer de Propio: solo la ventana de la extensión puede pedirlo y las fechas se validan antes de tocar el portal', async () => {
  const f = workerFixture({ answers: { 7: { ok: true, total: 0, invalid: 0, records: [] } } });
  assert.equal(await f.send(ask, { id: 'extension-id', url: 'https://propio-shift-tracker.vercel.app/' }), null);
  assert.equal(await f.send(ask, { id: 'extension-id', url: PORTAL_ORIGIN + '/history', tab: { id: 7 }, frameId: 0 }), null);
  assert.equal(await f.send(ask, { id: 'otra-extension', url: 'chrome-extension://extension-id/panel.html' }), null);
  for (const [from, to, reason] of [['12/07/2026', '12/05/2026', 'invalid-range'], ['2026-12-05', '12/07/2026', 'invalid-range'], ['12/11/2026', '12/12/2026', 'future-range']]) {
    assert.deepEqual(await f.send({ kind: 'fetch-propio-history', from, to }), { ok: false, reason });
  }
  assert.deepEqual(f.sent, []);
  const yearly = workerFixture({ answers: { 7: { ok: true, total: 6000, invalid: 0, records: Array.from({ length: 6000 }, (_, i) => row(String(100000 + i), '12/05/2026', '10:00 AM')) } } });
  const long = await yearly.send({ kind: 'fetch-propio-history', from: '01/01/2025', to: '12/05/2026' });
  assert.equal(long.ok, true);
  assert.equal(long.records.length, 6000);
  assert.equal(yearly.sent.length, 1);
});

test('traer de Propio: el worker avisa el motivo si no hay cuenta, hay una llamada en curso, no hay portal o no hay historial abierto', async () => {
  assert.deepEqual(await workerFixture({ scope: '' }).send(ask), { ok: false, reason: 'account-needed' });
  const live = workerFixture({ portalTabs: { 7: { active: true, documentId: 'd', session: 'authenticated', seenAt: '2026-12-10T17:59:59.000Z' } } });
  assert.deepEqual(await live.send(ask), { ok: false, reason: 'active-portal-call' });
  assert.deepEqual(live.sent, []);
  assert.deepEqual(await workerFixture({ tabs: [] }).send(ask), { ok: false, reason: 'no-portal' });
  assert.deepEqual(await workerFixture({ answers: { 7: { ok: false, reason: 'no-history' } } }).send(ask), { ok: false, reason: 'no-history' });
  assert.deepEqual(await workerFixture({ answers: { 7: new Error('sin script') } }).send(ask), { ok: false, reason: 'no-history' });
  assert.deepEqual(await workerFixture({ answers: { 7: { ok: false, reason: 'dates-not-applied' } } }).send(ask), { ok: false, reason: 'dates-not-applied' });
});

test('traer de Propio: con varias pestañas de Propio prueba la activa primero y sigue con la siguiente si no tiene historial', async () => {
  const f = workerFixture({ tabs: [{ id: 3 }, { id: 9, active: true }], answers: { 9: { ok: false, reason: 'no-history' }, 3: { ok: true, total: 1, invalid: 0, records: [row('8', '12/06/2026')] } } });
  const result = await f.send(ask);
  assert.deepEqual(f.sent.map(item => item.id), [9, 3]);
  assert.deepEqual(result.records.map(item => item.customerId), ['8']);
});

function fakePage({ pasted = '', send }) {
  const nodes = {};
  const make = (id, extra = {}) => (nodes[id] = { id, hidden: id === 'callsFetchBox', value: '', disabled: false, textContent: '', listeners: {}, addEventListener(kind, fn) { this.listeners[kind] = fn; }, click() { this.clicks = (this.clicks || 0) + 1; return this.listeners.click?.(); }, ...extra });
  ['callsFetchBox', 'callsFetchFromInput', 'callsFetchToInput', 'callsFetchBtn', 'callsFetchStatus', 'callInput', 'importBtn'].forEach(id => make(id));
  nodes.callInput.value = pasted;
  return { nodes, doc: { getElementById: id => nodes[id] || null }, chrome: { runtime: { sendMessage: send } }, loc: { protocol: 'chrome-extension:' } };
}

test('traer de Propio: el botón solo aparece dentro de la extensión y manda el rango a importar con el mismo importador de Pegar', async () => {
  const web = fakePage({ send() {} });
  assert.equal(initCallsFetch(web.doc, web.chrome, { protocol: 'https:' }), null);
  assert.equal(web.nodes.callsFetchBox.hidden, true);
  const calls = [];
  const page = fakePage({ send: async packet => { calls.push(packet); return { ok: true, outside: 1, records: [row('42', '12/05/2026', '9:05 AM')] }; } });
  assert.ok(initCallsFetch(page.doc, page.chrome, page.loc));
  assert.equal(page.nodes.callsFetchBox.hidden, false);
  page.nodes.callsFetchFromInput.value = '2026-12-05'; page.nodes.callsFetchToInput.value = '';
  await page.nodes.callsFetchBtn.click();
  assert.deepEqual(calls, [{ kind: 'fetch-propio-history', from: '12/05/2026', to: '12/05/2026' }]);
  assert.equal(page.nodes.callInput.value, '42\t12/05/2026\t9:05 AM\t5\tYes\tNo\t$0.60');
  assert.equal(page.nodes.importBtn.clicks, 1);
  assert.match(page.nodes.callsFetchStatus.textContent, /1 llamada/);
  assert.equal(page.nodes.callsFetchBtn.disabled, false);
  fillCallsFetchToday(web.doc, new Date(2026, 11, 6, 23, 59));
  assert.equal(web.nodes.callsFetchToInput.value, '');
  page.nodes.callsFetchFromInput.value = '2026-11-01'; page.nodes.callsFetchToInput.value = '2026-11-30';
  fillCallsFetchToday(page.doc, new Date(2026, 11, 6, 23, 59));
  assert.equal(page.nodes.callsFetchToInput.value, '2026-12-06');
  assert.equal(page.nodes.callsFetchFromInput.value, '2026-11-01');
  fillCallsFetchToday(page.doc, new Date(2027, 0, 2, 0, 5));
  assert.equal(page.nodes.callsFetchToInput.value, '2027-01-02');
});

test('traer de Propio: sin fechas, con texto pegado o con un fallo no se importa nada y se explica el motivo', async () => {
  let asked = 0;
  const page = fakePage({ pasted: '4576\n06/29/2026', send: async () => { asked++; return { ok: false, reason: 'dates-not-applied' }; } });
  initCallsFetch(page.doc, page.chrome, page.loc);
  await page.nodes.callsFetchBtn.click();
  assert.match(page.nodes.callsFetchStatus.textContent, /Elegí una fecha/);
  page.nodes.callsFetchFromInput.value = '2026-12-05';
  await page.nodes.callsFetchBtn.click();
  assert.match(page.nodes.callsFetchStatus.textContent, /Primero importá o limpiá/);
  assert.equal(asked, 0);
  assert.equal(page.nodes.callInput.value, '4576\n06/29/2026');
  page.nodes.callInput.value = '';
  await page.nodes.callsFetchBtn.click();
  assert.equal(asked, 1);
  assert.equal(page.nodes.callsFetchStatus.textContent, callsFetchMessage('dates-not-applied'));
  assert.equal(page.nodes.importBtn.clicks || 0, 0);
  const empty = fakePage({ send: async () => ({ ok: true, outside: 3, total: 40, shown: ['November 5, 2026', 'December 5, 2026'], records: [] }) });
  initCallsFetch(empty.doc, empty.chrome, empty.loc);
  empty.nodes.callsFetchFromInput.value = '2026-12-05';
  await empty.nodes.callsFetchBtn.click();
  assert.equal(empty.nodes.callsFetchStatus.textContent, 'No vi llamadas de esas fechas. Propio mostraba 40 fila(s) con «November 5, 2026» → «December 5, 2026». Revisá que Propio muestre esas fechas y probá otra vez.');
  assert.equal(empty.nodes.callInput.value, '');
  const bare = fakePage({ send: async () => ({ ok: true, records: [] }) });
  initCallsFetch(bare.doc, bare.chrome, bare.loc);
  bare.nodes.callsFetchFromInput.value = '2026-12-05';
  await bare.nodes.callsFetchBtn.click();
  assert.match(bare.nodes.callsFetchStatus.textContent, /mostraba 0 fila\(s\) con «—» → «—»/);
  setLanguage('en');
  await empty.nodes.callsFetchBtn.click();
  assert.equal(empty.nodes.callsFetchStatus.textContent, 'I didn\'t see calls for those dates. Propio showed 40 row(s) with “November 5, 2026” → “December 5, 2026”. Check that Propio shows those dates and try again.');
  setLanguage('es');
  const broken = fakePage({ send: async () => { throw new Error('boom'); } });
  initCallsFetch(broken.doc, broken.chrome, broken.loc);
  broken.nodes.callsFetchFromInput.value = '2026-12-05';
  await broken.nodes.callsFetchBtn.click();
  assert.equal(broken.nodes.callsFetchStatus.textContent, callsFetchMessage('otro'));
});

test('traer de Propio: el cuadro Pegar Llamadas trae la franja, el lector del portal ignora sus propios eventos y el import de fondo no se filtra', () => {
  const html = read('app.html'), css = read('css/app-shell.css'), observer = read('extension/propio-bridge/history-observer.js'), content = read('extension/propio-bridge/portal-content.js'), app = read('js/app-main.js');
  for (const id of ['callsFetchBox', 'callsFetchFromInput', 'callsFetchToInput', 'callsFetchBtn', 'callsFetchStatus']) assert.equal(html.split(`id="${id}"`).length, 2, id);
  assert.ok(html.indexOf('id="callsFetchBox"') > html.indexOf('id="clearCallsBtn"') && html.indexOf('id="callsFetchBox"') < html.indexOf('id="importSkippedSummary"'));
  assert.ok(css.includes('/* traer de propio */') && css.includes('.calls-fetch[hidden]'));
  assert.ok(observer.includes('if (!internal && running &&'));
  assert.ok(observer.includes('collectRange'));
  assert.ok(observer.includes('portalTypingForms(from, fields[0].value)') && !observer.includes('shortDay'));
  assert.ok(observer.includes('(found.range.total ? found.range.end - found.range.start + 1 : 0)'));
  assert.ok(observer.includes('for (let i = 0; i < 8 && scope; i++, scope = scope.parentElement)') && observer.includes('async function pressApply()'));
  assert.ok(observer.includes('if (typing && !touched && now2 - started > CHANGE_WAIT_MS) return \'dates-not-applied\';') && observer.includes('showing && (!typing || touched)'));
  assert.ok(observer.includes('total: initial.range.total, shown }'));
  assert.ok(content.includes("message?.kind === 'collect-history'"));
  assert.ok(app.includes('initCallsFetch(document, globalThis.chrome, globalThis.location);'));
  assert.ok(app.includes("importHistory: records => withSilentCallFeedback(() => importCalls(portalRecordsText(records)))"));
});
