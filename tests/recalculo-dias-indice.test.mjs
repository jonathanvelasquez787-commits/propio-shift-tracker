import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parse } from 'acorn';
import { appMainSource } from './helpers/app-main-source.mjs';

// Importar un CSV grande recalcula cada día en trozos de 500 ms y abre un índice de lectura NUEVO por trozo.
// earliestCallEvidenceFrom respondía las primeras 12 consultas de cada índice con una pasada por TODAS las llamadas
// (pensado para el reloj de 1 s) y nunca llegaba a la búsqueda binaria. El importador ahora pide `bulk`: el índice de
// evidencia se arma desde la primera consulta. Cambia SOLO cómo se busca: el resultado debe ser idéntico.
const source = appMainSource();
const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
const app = new Map(tree.body.map(node => node.declaration || node).filter(node => node.type === 'FunctionDeclaration')
  .map(node => [node.id.name, source.slice(node.start, node.end)]));

const pad = value => String(value).padStart(2, '0');
const iso = (time, day = 15) => new Date(`2026-10-${pad(day)}T${time}:00`).toISOString();
const NAMES = ['dayEvents', 'readDayBuckets', 'callEvidenceFrom', 'callEvidenceIndex', 'firstIndexAtLeast', 'earliestCallEvidenceFrom',
  'readMemoStamp', 'copyRead', 'memoRead', 'workStartForConnection'];

function harness() {
  const clock = Date.parse(iso('08:30'));
  const dateKey = date => { const d = new Date(date); return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`; };
  const h = { Date: class extends Date { constructor(...args) { super(...(args.length ? args : [clock])); } },
    state: { shiftStartedAt: iso('07:42'), shiftEndedAt: null, activeCall: null, activePause: null, pauseHistory: [],
      events: [{ type: 'shift', title: 'Shift iniciado', meta: 'Propio', ts: iso('07:42') }] },
    settings: {}, calls: [], localStorageRevision: { isCurrent: () => true }, dateKey,
    getActiveDayKey: () => dateKey(clock), todayCallDateKey: date => dateKey(date ?? clock), callDateKeyFromValue: key => key,
    sameCallDay: (date, key) => dateKey(date) === key,
    callDateToDate: key => { const [m, d, y] = key.split('/').map(Number); return new Date(y, m - 1, d); },
    previousCalendarDay: date => new Date(new Date(date).getTime() - 86400000),
    getDayNote: () => null, dayConfigFor: () => ({ start: '08:00', end: '16:00', off: false }),
    formatHHMM: value => value, dateAtTime: (base, time) => new Date(new Date(base).getTime() + time.split(':').reduce((a, b) => a * 60 + Number(b), 0) * 60000),
    callsForDay: () => h.calls };
  vm.createContext(h);
  vm.runInContext(`${source.match(/^const EVIDENCE_INDEX_AFTER_QUERIES = \d+;/m)[0]}\n${NAMES.map(name => app.get(name)).join('\n')}`, h);
  return h;
}

// Llamadas de ocho días: antes, durante y después de la ventana planeada (08:00), y una abierta (sin hora de fin).
function sampleCalls({ open = true } = {}) {
  const rows = [];
  for (let day = 8; day <= 15; day++) {
    for (const [from, to] of [['07:20', '07:31'], ['07:40', '07:44'], ['07:52', '07:58'], ['08:10', '08:20'], ['09:00', '09:05']]) {
      rows.push({ customerId: `${day}-${from}`, callDate: `10/${pad(day)}/2026`, startISO: iso(from, day), endISO: iso(to, day), pay: '$0.60' });
    }
  }
  if (open) rows.push({ customerId: 'abierta', callDate: '10/15/2026', startISO: iso('07:55') });
  return rows;
}

// mode: 'none' = sin índice de lectura; 'simple' = índice sin bulk (reloj, Reportes); 'bulk' = índice del importador.
function startsFor(mode) {
  const h = harness(); h.calls.push(...sampleCalls());
  if (mode !== 'none') h.callsForDay.reportReadIndex = { source: h.calls, days: new Map(), bulk: mode === 'bulk' };
  const out = [];
  for (const end of ['08:30', '16:00']) for (let minute = 0; minute < 60; minute += 3) {
    out.push(h.workStartForConnection(new Date(iso(`07:${pad(minute)}`)), new Date(iso(end))).toISOString());
  }
  // Conexión sin ninguna llamada antes de que termine la sesión: el trabajo empieza a la hora del horario.
  out.push(h.workStartForConnection(new Date(iso('06:00')), new Date(iso('06:10'))).toISOString());
  return out;
}

test('bulk builds the evidence index from the first query without walking every call', () => {
  const run = bulk => {
    const h = harness(); h.calls.push(...sampleCalls({ open: false }));
    const index = h.callsForDay.reportReadIndex = { source: h.calls, days: new Map(), bulk };
    const original = h.callEvidenceFrom; let walked = 0;
    h.callEvidenceFrom = (...args) => { walked++; return original(...args); };
    h.workStartForConnection(new Date(iso('07:45')), new Date(iso('08:30')));
    return { walked, total: h.calls.length, built: Boolean(index.evidence) };
  };
  const bulk = run(true), simple = run(false);
  assert.equal(bulk.total, 40); assert.equal(bulk.walked, 0); assert.equal(bulk.built, true);
  // Sin bulk (reloj de 1 s, Reportes, Mi orden) se queda con la pasada simple en las primeras 12 consultas: no cambia.
  assert.equal(simple.walked, simple.total); assert.equal(simple.built, false);
});

test('bulk still reads open calls one by one and the active call', () => {
  const h = harness(); h.calls.push(...sampleCalls());
  h.callsForDay.reportReadIndex = { source: h.calls, days: new Map(), bulk: true };
  const original = h.callEvidenceFrom; let walked = 0;
  h.callEvidenceFrom = (...args) => { walked++; return original(...args); };
  h.workStartForConnection(new Date(iso('07:45')), new Date(iso('08:30')));
  assert.equal(walked, 1);
});

test('the work start is identical with no index, with the simple index and with the bulk index', () => {
  const plain = startsFor('none'), simple = startsFor('simple'), bulk = startsFor('bulk');
  assert.equal(plain.length, 41);
  assert.deepEqual(simple, plain); assert.deepEqual(bulk, plain);
  // La prueba discrimina: hay arranques adelantados por llamadas reales y otros que se quedan en el horario (08:00).
  assert.ok(new Set(plain).size > 3);
  assert.ok(plain.some(value => value === iso('08:00')));
  assert.ok(plain.some(value => value < iso('08:00')));
});

test('withReportCallReadIndex keeps the bulk flag only while the read lasts', () => {
  const h = { calls: [{ callDate: '10/15/2026' }, { callDate: '10/14/2026' }], callDateKeyFromValue: value => value, callsForDay: () => [] };
  vm.createContext(h); vm.runInContext(app.get('withReportCallReadIndex'), h);
  assert.equal(h.withReportCallReadIndex(() => h.callsForDay.reportReadIndex.bulk, true), true);
  assert.ok(!h.withReportCallReadIndex(() => h.callsForDay.reportReadIndex.bulk));
  assert.equal(h.withReportCallReadIndex(() => h.callsForDay.reportReadIndex.days.size, true), 2);
  assert.equal(h.callsForDay.reportReadIndex, undefined);
});

test('both day-by-day recalculation loops of the CSV importer ask for the bulk index', () => {
  const found = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === 'CallExpression' && node.callee?.name === 'withDayIndex') found.push(node);
    for (const key of Object.keys(node)) if (key !== 'type') walk(node[key]);
  };
  walk(tree);
  assert.equal(found.length, 2);
  for (const call of found) assert.ok(call.arguments[1]?.type === 'Literal' && call.arguments[1].value === true);
});
