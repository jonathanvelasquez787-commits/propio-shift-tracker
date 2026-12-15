import test from 'node:test';
import assert from 'node:assert/strict';
import { setAppState, setAppSettings, setAppCalls } from '../js/app-context.js';
import { callsForDay, callDateKeyFromValue, dayEvents, dayShiftBounds, dayWorkSessions, dayWorkBounds, dayGapRows } from '../js/bridge-plan.js';

// Reportes pregunta por cada día de varios meses; cada hueco entre llamadas volvía a armar el turno
// y a recorrer TODO el historial. Dentro de una lectura el día se calcula una vez.
const at = (day, hh, mm = 0) => new Date(2026, 10, day, hh, mm, 0, 0);
const key = day => `11/${String(day).padStart(2, '0')}/2026`;
const DAYS = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13];
const reads = { count: 0 };
const freshState = extra => ({ shiftStartedAt: null, shiftEndedAt: null, activeCall: null, activePause: null, pauseHistory: [], lastCallEndedAt: null, events: [], ...extra });
class CountedCalls extends Array {
  static get [Symbol.species]() { return Array; }
  *[Symbol.iterator]() { reads.count++; yield* super[Symbol.iterator](); }
}

function load() {
  const list = new CountedCalls();
  let n = 0;
  for (const day of DAYS) {
    let t = at(day, 7, 5);
    for (let i = 0; i < 12; i++) {
      const end = new Date(t.getTime() + (3 + (i % 5)) * 60000);
      list.push({ id: `c${++n}`, startISO: t.toISOString(), endISO: end.toISOString(), callDate: `11/${String(day).padStart(2, '0')}/2026`, pay: '1.00' });
      t = new Date(end.getTime() + [1, 2, 4, 9, 15][i % 5] * 60000);
    }
  }
  const events = [
    { id: 'e1', type: 'shift', title: 'Turno iniciado', ts: at(3, 6, 50).toISOString(), meta: 'manual' },
    { id: 'e2', type: 'shift', title: 'Turno terminado', ts: at(3, 15, 10).toISOString(), meta: 'manual' },
    { id: 'e3', type: 'shift', title: 'Turno iniciado', ts: at(5, 7, 0).toISOString(), meta: 'auto' },
  ];
  const pauseHistory = [{ id: 'p1', type: 'break', startedAt: at(4, 9, 10).toISOString(), endedAt: at(4, 9, 28).toISOString() }];
  setAppState(freshState({ pauseHistory, events }));
  setAppSettings({ freelancer: { enabled: false }, lateArrivalMode: 'anchor' });
  setAppCalls(list);
  test.mock.timers.enable({ apis: ['Date'], now: at(16, 10).getTime() });
  return list;
}
const done = () => { test.mock.timers.reset(); callsForDay.reportReadIndex = undefined; };

// Misma lectura que arma app-main (withReportCallReadIndex): solo vive mientras dura el trabajo.
function reading(source, work) {
  const days = new Map();
  for (const call of source) {
    const dayKey = callDateKeyFromValue(call.callDate);
    if (!days.has(dayKey)) days.set(dayKey, []);
    days.get(dayKey).push(call);
  }
  const previous = callsForDay.reportReadIndex;
  callsForDay.reportReadIndex = { source, days };
  try { return work(); } finally { callsForDay.reportReadIndex = previous; }
}
const snapshot = day => JSON.stringify({
  events: dayEvents(key(day)), bounds: dayShiftBounds(key(day)), sessions: dayWorkSessions(key(day)),
  work: dayWorkBounds(key(day)), gaps: dayGapRows(key(day)),
});

test('inside a report read the work start of a day is computed once however often it is asked', () => {
  const list = load();
  try {
    reading(list, () => {
      reads.count = 0;
      for (let i = 0; i < 6; i++) assert.equal(dayWorkSessions(key(4)).length, 1);
      assert.equal(reads.count, 1);
    });
  } finally { done(); }
});

test('a day with many gaps reads the call history a couple of times, not once per gap', () => {
  const list = load();
  try {
    reading(list, () => {
      reads.count = 0;
      const rows = dayGapRows(key(6));
      assert.ok(rows.length >= 10, 'el día de prueba tiene muchos huecos');
      assert.ok(reads.count <= 2, `se recorrió el historial ${reads.count} veces para ${rows.length} huecos`);
    });
  } finally { done(); }
});

test('events, shift bounds, sessions and gaps are identical inside and outside a report read', () => {
  const list = load();
  try {
    const outside = DAYS.map(snapshot);
    const inside = reading(list, () => DAYS.map(snapshot));
    assert.deepEqual(inside, outside);
    const parsed = outside.map(text => JSON.parse(text));
    assert.ok(parsed.every(day => day.gaps.length >= 10 && day.sessions.length === 1), 'cada día trae sus huecos y su sesión');
    assert.ok(parsed.some(day => day.events.length), 'el caso incluye días con turno registrado');
  } finally { done(); }
});

test('each read gets its own dates and lists, so changing one result never changes the next', () => {
  const list = load();
  try {
    const expected = { bounds: JSON.stringify(dayShiftBounds(key(3))), sessions: JSON.stringify(dayWorkSessions(key(3))), events: dayEvents(key(3)).length };
    reading(list, () => {
      const bounds = dayShiftBounds(key(3)); bounds.start.setHours(1); bounds.end.setHours(2); bounds.live = true;
      const sessions = dayWorkSessions(key(3)); sessions[0].start.setHours(3); sessions[0].connectionStart.setHours(4); sessions.pop();
      const events = dayEvents(key(3)); events.length = 0;
      assert.equal(JSON.stringify(dayShiftBounds(key(3))), expected.bounds);
      assert.equal(JSON.stringify(dayWorkSessions(key(3))), expected.sessions);
      assert.equal(dayEvents(key(3)).length, expected.events);
    });
  } finally { done(); }
});

test('a change made in the middle of a read is never hidden by a remembered day', () => {
  const list = load();
  try {
    reading(list, () => {
      const before = dayShiftBounds(key(4));
      assert.equal(before.estimated, true, 'sin turno registrado el inicio se estima con la primera llamada');
      setAppState(freshState({ events: [{ id: 'm1', type: 'shift', title: 'Turno iniciado', ts: at(4, 5, 30).toISOString(), meta: 'manual' }] }));
      const after = dayShiftBounds(key(4));
      assert.equal(after.start.getTime(), at(4, 5, 30).getTime());
      assert.notEqual(after.start.getTime(), before.start.getTime());
    });
  } finally { done(); }
});

test('outside a report read nothing is remembered', () => {
  load();
  try {
    callsForDay.reportReadIndex = undefined;
    reads.count = 0;
    for (let i = 0; i < 3; i++) dayWorkSessions(key(4));
    assert.equal(reads.count, 3, 'cada pregunta se calcula con los datos de ese momento');
    const first = dayShiftBounds(key(4)).start.getTime();
    setAppState(freshState({ events: [{ id: 'm2', type: 'shift', title: 'Turno iniciado', ts: at(4, 5, 45).toISOString(), meta: 'manual' }] }));
    assert.notEqual(dayShiftBounds(key(4)).start.getTime(), first);
  } finally { done(); }
});
