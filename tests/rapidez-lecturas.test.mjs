import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parse } from 'acorn';
import * as ordenModel from '../js/orden-model.js';
import { appMainSource } from './helpers/app-main-source.mjs';

const source = appMainSource();
const body = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body.map(node => node.declaration || node);
const text = node => source.slice(node.start, node.end);
const NOW = new Date(2026, 11, 16, 12, 0).getTime();
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return NOW; }
}

// Carga el código real de app-main + bridge-plan. Con indexed: false se quita el índice por día,
// para comparar contra la lectura de siempre. El historial trae los casos que antes se recorrían
// completos en cada consulta: eventos de turno de la extensión (no manuales), pausas con y sin día
// contable, un turno que cruza la medianoche, una llamada sin cierre y una larga que abarca días.
function harness({ indexed = true, days = 12 } = {}) {
  const h = vm.createContext({ ...ordenModel, Date: FixedDate, console, translateText: value => value,
    ui: (parts, ...values) => String.raw({ raw: parts }, ...values), document: { getElementById: () => ({ style: { setProperty() {} } }) },
    createDefaultGameState: () => ({}), higherRateBonusForCalls: () => ({ amount: 0, minutes: 0 }),
    higherRateBonusBreakdownForCalls: () => ({ bronze: 0, silver: 0, gold: 0 }), higherRateBonusForCall: () => null, state: null, settings: null, calls: [] });
  for (const node of body) if (node.type === 'FunctionDeclaration') vm.runInContext(text(node), h);
  for (const node of body) if (node.type === 'VariableDeclaration') {
    try { vm.runInContext(text(node).replace(/^(const|let)\b/, 'var'), h); } catch { /* depende de la página */ }
  }
  if (!indexed) h.withReportCallReadIndex = work => work();
  h.settings = h.defaultSettings();
  h.state = h.defaultState();
  h.ensureWeeklySchedule();
  for (const key of Object.keys(h.settings.weeklySchedule)) h.settings.weeklySchedule[key].off = false;
  const calls = [];
  for (let back = 0; back <= days; back++) {
    const date = new Date(2026, 11, 16 - back), day = h.todayCallDateKey(date);
    const at = minute => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 7, minute).toISOString();
    const count = back === 0 ? 4 : 30;
    for (let index = 0; index < count; index++) {
      const early = index === 0 && back % 2 === 1 ? -20 : 0;
      const offset = 14 * index + (index >= 10 ? 20 : 0) + (index >= 20 ? 60 : 0) + early;
      calls.push({ id: `${back}-${index}`, callDate: day, startISO: at(offset), endISO: at(offset + 12), durationMin: 12,
        pay: '0.60', billable: 'Yes', dropped: 'No', countsAsProductive: true, source: 'import' });
    }
    h.state.events.push({ id: `s${back}`, type: 'shift', title: 'Turno iniciado', ts: at(back === 4 ? -30 : -35), meta: back === 6 ? 'manual' : 'propio' });
    if (back === 0) continue;
    h.state.events.push({ id: `e${back}`, type: 'shift', title: 'Turno terminado', ts: at(back === 3 ? 1000 : 500), shiftDayKey: back % 3 === 0 ? day : undefined, meta: 'propio' });
    h.state.pauseHistory.push({ id: `b${back}`, type: 'break', startedAt: at(140), endedAt: at(155 + back), shiftDayKey: back % 4 === 0 ? day : undefined },
      { id: `l${back}`, type: 'lunch', startedAt: at(300), endedAt: at(350 + back) });
  }
  h.state.events.push({ id: 'sin-hora', type: 'shift', title: 'Turno iniciado' }, { id: 'otro-dia', type: 'break', title: 'Break iniciado', ts: new Date(2026, 11, 10, 9).toISOString(), shiftDayKey: h.todayCallDateKey(new Date(2026, 11, 11)) });
  h.state.pauseHistory.push({ id: 'sin-hora', type: 'break', endedAt: new Date(2026, 11, 9, 9).toISOString() });
  calls.push({ id: 'sin-cierre', callDate: h.todayCallDateKey(new Date(2026, 11, 8)), startISO: new Date(2026, 11, 8, 6, 50).toISOString(), durationMin: 5,
    pay: '0.00', billable: 'No', dropped: 'No', countsAsProductive: true, source: 'import' });
  calls.push({ id: 'larga', callDate: h.todayCallDateKey(new Date(2026, 11, 12)), startISO: new Date(2026, 11, 12, 5, 0).toISOString(), endISO: new Date(2026, 11, 13, 6, 45).toISOString(), durationMin: 600,
    pay: '0.00', billable: 'No', dropped: 'No', countsAsProductive: true, source: 'import' });
  calls.push({ id: 'rota', callDate: h.todayCallDateKey(new Date(2026, 11, 7)), startISO: 'no es fecha', endISO: 'tampoco', durationMin: 1, pay: '0.00', billable: 'No', dropped: 'No', source: 'import' });
  const scans = { filters: 0, passes: 0 };
  const counted = list => {
    const filter = list.filter;
    list.filter = function (...args) { scans.filters++; return filter.apply(this, args); };
  };
  counted(h.state.events); counted(h.state.pauseHistory); counted(calls);
  const iterate = Array.prototype[Symbol.iterator];
  calls[Symbol.iterator] = function () { scans.passes++; return iterate.call(this); };
  h.calls = calls;
  return { h, scans };
}

function dayKeys(h, length = 16) {
  return Array.from({ length }, (_, back) => h.todayCallDateKey(new Date(2026, 11, 17 - back)));
}

const plain = value => JSON.stringify(value);

test('eventos y pausas por día salen del índice sin recorrer todo el historial y dan lo mismo', () => {
  const [fast, slow] = [true, false].map(indexed => {
    const x = harness({ indexed });
    x.out = x.h.withReportCallReadIndex(() => dayKeys(x.h).map(day => [day, x.h.dayEvents(day), x.h.dayPauseIntervals(day), x.h.dayShiftBounds(day)]));
    return x;
  });
  assert.equal(plain(fast.out), plain(slow.out));
  assert.ok(fast.out.some(([, events]) => events.length >= 2), 'hay días con turno');
  assert.ok(fast.out.some(([, , pauses]) => pauses.length >= 2), 'hay días con pausas');
  assert.ok(slow.scans.filters > 16, 'sin índice cada día recorre todos los eventos y pausas');
  assert.equal(fast.scans.filters, 0);
});

test('la hora de entrada con llamadas anteriores sale de un índice ordenado y da lo mismo que recorrer todas', () => {
  const [fast, slow] = [true, false].map(indexed => {
    const x = harness({ indexed, days: 45 });
    x.h.state.shiftStartedAt = new Date(2026, 11, 16, 6, 35).toISOString();
    x.h.state.shiftEndedAt = null;
    x.h.state.activeCall = { id: 'en-curso', startedAt: new Date(2026, 11, 16, 6, 50).toISOString(), startISO: new Date(2026, 11, 16, 6, 50).toISOString() };
    x.out = x.h.withReportCallReadIndex(() => dayKeys(x.h, 48).map(day => [day, x.h.dayWorkSessions(day), x.h.dayWorkBounds(day)]));
    return x;
  });
  assert.equal(plain(fast.out), plain(slow.out));
  const earlyStarts = fast.out.flatMap(([, sessions]) => sessions).filter(session => new Date(session.start).getMinutes() === 40 || new Date(session.start).getMinutes() === 50);
  assert.ok(earlyStarts.length >= 3, 'la llamada anterior al horario adelanta la entrada');
  assert.ok(slow.scans.passes > 60, `sin índice cada sesión recorre todas las llamadas (pasadas: ${slow.scans.passes})`);
  assert.ok(fast.scans.passes <= 20, `con índice, tras las primeras consultas se arma una vez (pasadas: ${fast.scans.passes})`);
});

test('las ganancias del ciclo salen de los días del índice, en el mismo orden, sin recorrer todas las llamadas', () => {
  const [fast, slow] = [true, false].map(indexed => {
    const x = harness({ indexed });
    x.out = x.h.withReportCallReadIndex(() => [-1, 0, 1].map(offset => x.h.cycleEarningsForOffset(offset)));
    return x;
  });
  assert.equal(plain(fast.out), plain(slow.out));
  assert.ok(fast.out.some(cycle => cycle.callCount >= 20), 'hay llamadas dentro de algún ciclo');
  assert.ok(slow.scans.filters >= 3, 'sin índice cada pedido filtra todas las llamadas');
  assert.equal(fast.scans.filters, 0);
});

test('Mi orden y las pantallas con eventos de la extensión dan los mismos días con y sin índice', () => {
  const [fast, slow] = [true, false].map(indexed => harness({ indexed }));
  const today = fast.h.todayCallDateKey();
  assert.equal(plain(fast.h.orderPastDays(today)), plain(slow.h.orderPastDays(today)));
  assert.equal(fast.scans.filters, 0);
  assert.ok(slow.scans.filters > 50);
});
