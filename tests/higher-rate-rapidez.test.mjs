import test from 'node:test';
import assert from 'node:assert/strict';
import { setAppCalls, setAppSettings } from '../js/app-context.js';
import { setLanguage } from '../js/i18n.js';
import { callQualifiesForHigherRateWindow, configureHigherRateContext, higherRateBonusForCall, higherRateBonusForCalls } from '../js/higher-rate.js';

// Finanzas sumaba el bono de TODAS las llamadas al entrar y, por cada llamada y cada ventana, volvía a
// armar las fechas de la ventana y a traducir «AM/PM». Estas pruebas cuentan cuántas veces se arman los
// límites (no milisegundos: no dependen del reloj) y comparan cada bono con una referencia aparte.
const TIERS = { bronze: { bonusPerMin: .01 }, silver: { bonusPerMin: .02 }, gold: { bonusPerMin: .03 } };
const counts = { label: 0, parse: 0 };
const timeLabel = x => { counts.label++; return x; };
const toDateFromInputs = (date, time) => { counts.parse++; return new Date(`${date}T${time}:00`); };
const formatHHMM = x => (typeof x === 'string' && /^\d{1,2}:\d{2}$/.test(x) ? x : '07:00');
const toMinutes = x => Number(x.slice(0, 2)) * 60 + Number(x.slice(3));
const shiftedParse = (date, time) => { counts.parse++; return new Date(new Date(`${date}T${time}:00`).getTime() + 3600000); };
const noonLabel = () => { counts.label++; return '12:00'; };

function configure(grace = 5, parse = toDateFromInputs, label = timeLabel) {
  configureHigherRateContext({ HIGHER_RATE_EARLY_GRACE_MIN: grace, HIGHER_RATE_TIERS: TIERS, timeLabel: label, formatHHMM, toMinutes, toDateFromInputs: parse });
}
function fixture(t, windows, calls, grace = 5) {
  setLanguage('es');
  const oldDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  const oldZone = process.env.TZ;
  t.after(() => {
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
    if (oldZone === undefined) delete process.env.TZ; else process.env.TZ = oldZone;
  });
  setAppSettings({ higherRateWindows: windows });
  setAppCalls(calls);
  configure(grace);
  counts.label = 0; counts.parse = 0;
}
const call = (id, iso, durationMin = 10, extra = {}) => ({ id, startISO: iso, durationMin, callDate: iso.slice(0, 10), pay: '$1.20', ...extra });

// Referencia aparte: no usa nada del módulo nuevo.
function reference(c, windows, { grace = 5, parse = toDateFromInputs } = {}) {
  const at = new Date(c.startISO).getTime();
  const hits = windows.filter(w => {
    const start = parse(w.date, w.start), end = parse(w.date, w.end);
    if (toMinutes(w.start) === toMinutes(w.end)) return false;
    const endMs = end.getTime() < start.getTime() ? end.getTime() + 86400000 : end.getTime();
    return at >= start.getTime() - grace * 60000 && at < endMs;
  });
  if (!hits.length) return null;
  const best = hits.reduce((a, b) => (TIERS[b.tier].bonusPerMin > TIERS[a.tier].bonusPerMin ? b : a));
  return { tier: best.tier, windowId: best.id, amount: TIERS[best.tier].bonusPerMin * c.durationMin };
}
function assertSameBonuses(calls, windows, options) {
  for (const c of calls) {
    const expected = reference(c, windows, options);
    const actual = higherRateBonusForCall(c);
    assert.deepEqual(actual && { tier: actual.tier, windowId: actual.windowId, amount: Math.round(actual.amount * 1e9) / 1e9 },
      expected && { ...expected, amount: Math.round(expected.amount * 1e9) / 1e9 }, `bono de ${c.id}`);
  }
}

const WINDOWS = () => [
  { id: 'w0', date: '2000-01-03', start: '08:00', end: '09:00', tier: 'bronze' },
  { id: 'w1', date: '2000-01-04', start: '08:00', end: '10:00', tier: 'silver' },
  { id: 'w2', date: '2000-01-05', start: '08:00', end: '09:30', tier: 'gold' },
  { id: 'w3', date: '2000-01-06', start: '23:00', end: '01:00', tier: 'silver' },
  { id: 'w4', date: '2000-01-07', start: '12:00', end: '13:00', tier: 'gold' },
  { id: 'w5', date: '2000-01-08', start: '08:00', end: '09:00', tier: 'bronze' },
];
const MANY_CALLS = () => {
  const list = [];
  for (let day = 3; day <= 8; day++) for (let k = 0; k < 100; k++) {
    const minutes = 7 * 60 + k * 13;
    list.push(call(`c${day}_${k}`, `2000-01-0${day}T${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`, 5 + (k % 7)));
  }
  return list;
};

test('summing many calls builds the limits of each Higher Rate window once, not once per call', t => {
  const windows = WINDOWS(), calls = MANY_CALLS();
  fixture(t, windows, calls);
  const total = higherRateBonusForCalls(calls);
  assert.ok(counts.parse <= 2 * windows.length, `se armaron ${counts.parse} fechas de ventana para ${calls.length} llamadas y ${windows.length} ventanas`);
  assert.ok(counts.label <= 2 * windows.length, `se tradujeron ${counts.label} horas de ventana`);
  let expected = 0;
  for (const c of calls) expected += reference(c, windows)?.amount || 0;
  assert.ok(Math.abs(total - expected) < 1e-9, `total ${total} contra ${expected}`);
  assert.ok(calls.some(c => reference(c, windows)), 'la prueba debe tener llamadas con bono');
  const before = counts.parse;
  higherRateBonusForCalls(calls);
  assert.equal(counts.parse, before, 'una segunda suma no debe volver a armar los límites');
});

test('editing a Higher Rate window in place recalculates its limits and keeps reading its tier', t => {
  const windows = WINDOWS(), calls = MANY_CALLS();
  fixture(t, windows, calls);
  assertSameBonuses(calls, windows);
  for (const [field, value] of [['start', '07:00'], ['end', '08:30'], ['date', '2000-01-08'], ['tier', 'gold']]) {
    windows[1][field] = value;
    assertSameBonuses(calls, windows);
  }
  windows[2].start = '12:00'; windows[2].end = '13:00';
  assertSameBonuses(calls, windows);
});

// La zona horaria de la computadora cambia entre una tarea y otra, nunca en medio de una suma: cada
// cambio de zona de estas pruebas ocurre en una tarea nueva, como en la app.
const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

test('each new task rebuilds the limits once per Higher Rate window, never once per call', async t => {
  const windows = WINDOWS(), calls = MANY_CALLS();
  fixture(t, windows, calls);
  higherRateBonusForCalls(calls);
  assert.ok(counts.parse > 0 && counts.parse <= 2 * windows.length);
  await nextTask();
  counts.parse = 0;
  higherRateBonusForCalls(calls);
  assert.ok(counts.parse > 0, 'en otra tarea los límites se vuelven a calcular (la zona pudo cambiar)');
  assert.ok(counts.parse <= 2 * windows.length, `se armaron ${counts.parse} fechas para ${calls.length} llamadas`);
});

test('changing the time zone recalculates Higher Rate window limits', async t => {
  const windows = [{ id: 'z', date: '2000-01-04', start: '08:00', end: '09:00', tier: 'gold' }];
  const calls = [call('utc-14-05', '2000-01-04T14:05:00Z'), call('utc-23-05', '2000-01-03T23:05:00Z')];
  fixture(t, windows, calls);
  process.env.TZ = 'America/Tegucigalpa';
  assert.ok(higherRateBonusForCall(calls[0]), 'a las 08:05 de Honduras la primera califica');
  assert.equal(higherRateBonusForCall(calls[1]), null);
  await nextTask();
  process.env.TZ = 'Asia/Tokyo';
  assert.equal(higherRateBonusForCall(calls[0]), null, 'en Tokio esa llamada ya no está en la ventana');
  assert.ok(higherRateBonusForCall(calls[1]), 'a las 08:05 de Tokio la segunda califica');
  assertSameBonuses(calls, windows);
  await nextTask();
  process.env.TZ = 'America/Tegucigalpa';
  assertSameBonuses(calls, windows);
});

test('a time zone change that only differs in daylight saving time recalculates Higher Rate window limits', async t => {
  const windows = [{ id: 's', date: '2000-07-04', start: '08:00', end: '09:00', tier: 'silver' }];
  const calls = [call('summer', '2000-07-04T07:05:00Z')];
  fixture(t, windows, calls);
  process.env.TZ = 'Africa/Abidjan';
  assert.equal(higherRateBonusForCall(calls[0]), null, 'sin horario de verano son las 07:05');
  await nextTask();
  process.env.TZ = 'Europe/London';
  assert.ok(higherRateBonusForCall(calls[0]), 'en Londres es verano y son las 08:05');
  assertSameBonuses(calls, windows);
  await nextTask();
  process.env.TZ = 'Africa/Abidjan';
  assert.equal(higherRateBonusForCall(calls[0]), null);
});

test('a time zone change that matches January and July but differs on the window date recalculates Higher Rate window limits', async t => {
  // Casablanca y Argel tienen el mismo desfase en enero y julio, pero en Ramadán Casablanca pasa a UTC+0.
  const windows = [{ id: 'r', date: '2026-02-25', start: '08:00', end: '09:00', tier: 'gold' }];
  const calls = [call('early', '2026-02-25T07:30:00Z'), call('late', '2026-02-25T08:30:00Z')];
  fixture(t, windows, calls);
  process.env.TZ = 'Africa/Algiers';
  assert.ok(higherRateBonusForCall(calls[0]), 'en Argel son las 08:30');
  assert.equal(higherRateBonusForCall(calls[1]), null);
  await nextTask();
  process.env.TZ = 'Africa/Casablanca';
  assert.equal(higherRateBonusForCall(calls[0]), null, 'en Ramadán Casablanca está en UTC+0: son las 07:30');
  assert.ok(higherRateBonusForCall(calls[1]));
  assertSameBonuses(calls, windows);
  await nextTask();
  process.env.TZ = 'Africa/Algiers';
  assertSameBonuses(calls, windows);
});

test('a time zone change that only moves the END of a window recalculates Higher Rate window limits', async t => {
  // Chicago pasa a horario de verano a las 02:00 del 8-mar-2026; Regina no: el inicio (01:00) coincide y el fin (04:00) no.
  const windows = [{ id: 'e', date: '2026-03-08', start: '01:00', end: '04:00', tier: 'gold' }];
  const calls = [call('mid', '2026-03-08T09:30:00Z')];
  fixture(t, windows, calls);
  process.env.TZ = 'America/Chicago';
  assert.equal(higherRateBonusForCall(calls[0]), null, 'en Chicago la ventana termina a las 09:00Z');
  await nextTask();
  process.env.TZ = 'America/Regina';
  assert.ok(higherRateBonusForCall(calls[0]), 'en Regina termina a las 10:00Z');
  assertSameBonuses(calls, windows);
});

test('a time zone change that only moves the START of a window recalculates Higher Rate window limits', async t => {
  // Chicago vuelve al horario normal a las 02:00 del 1-nov-2026; Regina no: el fin (03:00) coincide y el inicio (00:00) no.
  const windows = [{ id: 's', date: '2026-11-01', start: '00:00', end: '03:00', tier: 'gold' }];
  const calls = [call('open', '2026-11-01T05:00:00Z')];
  fixture(t, windows, calls);
  process.env.TZ = 'America/Chicago';
  assert.ok(higherRateBonusForCall(calls[0]), 'en Chicago la ventana empieza a las 05:00Z');
  await nextTask();
  process.env.TZ = 'America/Regina';
  assert.equal(higherRateBonusForCall(calls[0]), null, 'en Regina empieza a las 06:00Z');
  assertSameBonuses(calls, windows);
});

test('a time zone change that lands on a repeated hour recalculates Higher Rate window limits', async t => {
  // 25-oct-2026: en Londres el reloj vuelve de las 02:00 a las 01:00, así que «01:30» ocurre dos veces y se
  // resuelve a 00:30Z. En UTC la misma ventana empieza a las 01:30Z. En los instantes que se guardaron
  // (01:30Z y 02:30Z) el desfase de las dos zonas es 0: solo recalcular en la tarea nueva lo detecta.
  const windows = [{ id: 'o', date: '2026-10-25', start: '01:30', end: '02:30', tier: 'gold' }];
  const calls = [call('overlap', '2026-10-25T00:45:00Z')];
  fixture(t, windows, calls);
  process.env.TZ = 'UTC';
  assert.equal(higherRateBonusForCall(calls[0]), null, 'en UTC la ventana empieza a las 01:30Z (margen: 01:25Z)');
  await nextTask();
  process.env.TZ = 'Europe/London';
  assert.ok(higherRateBonusForCall(calls[0]), 'en Londres 01:30 se resuelve a 00:30Z: la llamada de 00:45Z cae dentro');
  assertSameBonuses(calls, windows);
  await nextTask();
  process.env.TZ = 'UTC';
  assert.equal(higherRateBonusForCall(calls[0]), null);
  assertSameBonuses(calls, windows);
});

test('an invalid Higher Rate window is also built once, not once per call', t => {
  const windows = [{ id: 'bad', date: 'no-es-fecha', start: '08:00', end: '09:00', tier: 'gold' }];
  const calls = Array.from({ length: 50 }, (_, i) => call('x' + i, `2000-01-04T08:${String(i).padStart(2, '0')}:00`));
  fixture(t, windows, calls);
  configure(5, shiftedParse);
  counts.label = 0; counts.parse = 0;
  for (const c of calls) assert.equal(higherRateBonusForCall(c), null, 'una ventana inválida nunca califica');
  assert.equal(counts.parse, 2, 'el inicio y el fin de la ventana inválida se arman una sola vez');
});

test('changing the early margin or the time helpers in the context recalculates Higher Rate window limits', t => {
  const windows = [{ id: 'g', date: '2000-01-04', start: '08:00', end: '09:00', tier: 'silver' }];
  const calls = [call('early', '2000-01-04T07:58:00')];
  fixture(t, windows, calls);
  assert.ok(higherRateBonusForCall(calls[0]), 'dentro del margen de 5 minutos');
  configure(1);
  assert.equal(higherRateBonusForCall(calls[0]), null, 'con margen de 1 minuto ya no califica');
  configure(5);
  assert.ok(higherRateBonusForCall(calls[0]));
  configure(5, shiftedParse);
  assert.equal(higherRateBonusForCall(calls[0]), null, 'con otra función de fechas los límites cambian');
  configure(5);
  assert.ok(higherRateBonusForCall(calls[0]));
  configure(5, toDateFromInputs, noonLabel);
  assert.equal(higherRateBonusForCall(calls[0]), null, 'con otra función de horas los límites cambian');
  configure(5);
  assert.ok(higherRateBonusForCall(calls[0]));
});

test('Higher Rate margins, exclusive end, overnight windows and invalid windows keep their exact rules', t => {
  const windows = [
    { id: 'day', date: '2000-01-04', start: '08:00', end: '09:00', tier: 'bronze' },
    { id: 'night', date: '2000-01-04', start: '23:00', end: '01:00', tier: 'silver' },
    { id: 'zero', date: '2000-01-05', start: '10:00', end: '10:00', tier: 'gold' },
  ];
  const calls = [
    call('margin-edge', '2000-01-04T07:55:00'), call('before-margin', '2000-01-04T07:54:59'),
    call('last-second', '2000-01-04T08:59:59'), call('exact-end', '2000-01-04T09:00:00'),
    call('overnight', '2000-01-05T00:30:00'), call('after-overnight', '2000-01-05T01:00:00'),
    call('zero-length', '2000-01-05T10:00:00'), call('no-date', 'no es una fecha'),
  ];
  fixture(t, windows, calls);
  assertSameBonuses(calls, windows);
  const byId = Object.fromEntries(calls.map(c => [c.id, higherRateBonusForCall(c)?.windowId || null]));
  assert.deepEqual(byId, { 'margin-edge': 'day', 'before-margin': null, 'last-second': 'day', 'exact-end': null, overnight: 'night', 'after-overnight': null, 'zero-length': null, 'no-date': null });
  assert.equal(callQualifiesForHigherRateWindow('2000-01-04T07:55:00', windows[0]), true);
  assert.equal(callQualifiesForHigherRateWindow('2000-01-04T09:00:00', windows[0]), false);
  assert.equal(callQualifiesForHigherRateWindow('no es una fecha', windows[0]), false);
});

test('overlapping Higher Rate windows keep choosing the best tier and, on a tie, the first window', t => {
  const windows = [
    { id: 'first', date: '2000-01-04', start: '08:00', end: '09:00', tier: 'silver' },
    { id: 'second', date: '2000-01-04', start: '08:00', end: '09:00', tier: 'silver' },
    { id: 'best', date: '2000-01-04', start: '08:30', end: '09:00', tier: 'gold' },
  ];
  const calls = [call('tie', '2000-01-04T08:10:00'), call('gold', '2000-01-04T08:40:00')];
  fixture(t, windows, calls);
  assert.equal(higherRateBonusForCall(calls[0]).windowId, 'first');
  assert.equal(higherRateBonusForCall(calls[1]).windowId, 'best');
  assertSameBonuses(calls, windows);
});

test('frozen bonuses never consult the windows and a window that is not an object does not break the sum', t => {
  const windows = [{ id: 'w', date: '2000-01-04', start: '08:00', end: '09:00', tier: 'gold' }, 'no es una ventana'];
  const frozen = [call('f1', '2000-01-04T08:10:00', 6, { frozenHigherRateBonus: { windowId: 'old', tier: 'bronze', amount: .06 } }),
    call('f2', '2000-01-04T08:20:00', 1, { frozenHigherRateBonus: { windowId: 'legacy', tier: 'custom', amount: '2.50' } })];
  fixture(t, windows, frozen);
  assert.equal(higherRateBonusForCalls(frozen), .06 + 2.5);
  assert.equal(counts.parse, 0, 'con bono congelado no se arma ninguna ventana');
  const open = call('open', '2000-01-04T08:30:00', 10);
  assert.doesNotThrow(() => higherRateBonusForCall(open));
  assert.equal(higherRateBonusForCall(open).windowId, 'w');
});

// Cada acción de Finanzas suma el bono de todo el historial: con muchas ventanas, cada llamada solo debe
// mirar las que tocan su hora, y el total tiene que ser el mismo que sumando llamada por llamada.
test('a long history sum only consults the windows near each call and keeps the same total', t => {
  let reads = 0;
  const watched = window => new Proxy(window, { get(target, key) { if (key === 'date') reads++; return target[key]; } });
  const windows = [];
  for (let day = 1; day <= 28; day++) {
    const date = `2000-02-${String(day).padStart(2, '0')}`;
    windows.push(watched({ id: `a${day}`, date, start: '09:00', end: '12:00', tier: 'bronze' }));
    windows.push(watched({ id: `b${day}`, date, start: '10:30', end: '11:00', tier: 'gold' }));
  }
  windows.push(watched({ id: 'night', date: '2000-02-10', start: '23:00', end: '02:00', tier: 'silver' }));
  windows.push(watched({ id: 'empty', date: '2000-02-11', start: '15:00', end: '15:00', tier: 'gold' }));
  const calls = [];
  for (let day = 1; day <= 28; day++) for (let k = 0; k < 40; k++) {
    const minutes = k * 36 + (day % 5);
    calls.push(call(`x${day}_${k}`, `2000-02-${String(day).padStart(2, '0')}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`, 3 + (k % 9)));
  }
  calls.push(call('grace', '2000-02-03T08:55:00', 4), call('early', '2000-02-03T08:54:59', 4), call('atEnd', '2000-02-03T12:00:00', 4),
    call('afterMidnight', '2000-02-11T01:59:00', 4), call('invalid', 'sin fecha', 4));
  fixture(t, windows, calls);
  const oneByOne = calls.reduce((sum, c) => sum + (higherRateBonusForCall(c)?.amount || 0), 0);
  reads = 0;
  const total = higherRateBonusForCalls(calls);
  assert.ok(total > 0);
  assert.equal(total, oneByOne);
  assert.ok(reads < calls.length * 8, `ventanas consultadas: ${reads} para ${calls.length} llamadas y ${windows.length} ventanas`);
});
