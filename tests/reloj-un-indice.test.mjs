import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parse } from 'acorn';
import { appMainSource } from './helpers/app-main-source.mjs';
import { latestCompletedCall } from '../js/call-records.js';
import { activeWorkSinceLastCall } from '../js/reinforcement-rules.js';

// El reloj de cada segundo no debe recorrer la historia una vez por cada pieza. Se cuentan recorridos, no milisegundos.

const source = appMainSource();
const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) for (const child of [value].flat()) walk(child, visit);
}
const find = test => { let found; walk(tree, node => { if (!found && test(node)) found = node; }); assert.ok(found); return found; };
const text = node => source.slice(node.start, node.end);
const declaration = name => text(find(node => node.type === 'FunctionDeclaration' && node.id.name === name));
const tick = find(node => node.type === 'CallExpression' && node.callee.name === 'setInterval'
  && text(node.arguments[0]).includes('checkDayRollover')).arguments[0];

function runTick({ rollover = false } = {}) {
  const calls = Array.from({ length: 40 }, (_, i) => ({ id: i, callDate: `09/${String(1 + (i % 20)).padStart(2, '0')}/2026` }));
  let keysRead = 0;
  const callsForDay = () => [];
  const ran = new Map();
  const context = { calls, callsForDay, importPaintHeld: false, callDateKeyFromValue: value => { keysRead++; return value; } };
  walk(tick, node => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') return;
    const name = node.callee.name;
    context[name] = () => { ran.set(name, callsForDay.reportReadIndex?.source === calls); return false; };
  });
  context.checkDayRollover = () => rollover;
  delete context.withReportCallReadIndex;
  vm.runInNewContext(`${declaration('withReportCallReadIndex')}\n(${text(tick)})();`, context);
  return { ran, keysRead, calls, after: callsForDay.reportReadIndex };
}

test('todas las piezas del reloj leen con un solo índice de llamadas por segundo', () => {
  const { ran, keysRead, calls, after } = runTick();
  ran.delete('refreshScheduleTodayMark');
  for (const name of ['renderHeader', 'checkShiftAlarm', 'checkBreakStartAlarm', 'checkProductiveBreakEarnedAlarm', 'checkReinforcementInactivity']) {
    assert.ok(ran.has(name), `${name} corrió`);
  }
  assert.deepEqual([...ran].filter(([, indexed]) => !indexed).map(([name]) => name), []);
  assert.equal(keysRead, calls.length, 'un solo índice');
  assert.equal(after, undefined, 'el índice no queda puesto');
});

test('al cambiar de día el reloj no sigue con el resto', () => {
  const { ran, keysRead } = runTick({ rollover: true });
  assert.deepEqual([...ran.keys()], ['refreshScheduleTodayMark']);
  assert.equal(keysRead, 0);
});

test('las llamadas del ciclo salen en el orden guardado sin numerar toda la historia', () => {
  const calls = ['09/03/2026', '09/01/2026', '08/01/2026', '09/02/2026', '09/01/2026'].map((callDate, id) => ({ id, callDate }));
  let numbered = 0;
  calls.map = (...args) => { numbered++; return Array.prototype.map.apply(calls, args); };
  const callsForDay = () => [];
  const picked = vm.runInNewContext(`${declaration('withReportCallReadIndex')}\n${declaration('callsInCycleBounds')}
    withReportCallReadIndex(() => callsInCycleBounds(new Date(2026, 8, 1), new Date(2026, 8, 14)))`, {
    calls, callsForDay, callDateKeyFromValue: value => value,
    todayCallDateKey: day => `${String(day.getMonth() + 1).padStart(2, '0')}/${String(day.getDate()).padStart(2, '0')}/${day.getFullYear()}`,
  });
  assert.deepEqual([...picked].map(call => call.id), [0, 1, 3, 4]);
  assert.equal(numbered, 0);
});

function countParses(work) {
  const Real = globalThis.Date;
  let count = 0;
  globalThis.Date = class extends Real {
    constructor(...args) { if (args.length === 1 && typeof args[0] === 'string') count++; super(...args); }
    static parse(value) { count++; return Real.parse(value); }
  };
  try { work(); } finally { globalThis.Date = Real; }
  return count;
}

test('la fecha de fin de cada llamada se interpreta una sola vez y una corrección se ve enseguida', () => {
  const base = Date.parse('2031-03-04T12:00:00.000Z');
  const iso = minutes => new Date(base + minutes * 60000).toISOString();
  const calls = Array.from({ length: 200 }, (_, i) => ({ id: i, endISO: iso((i * 7) % 200) }));
  const now = base + 500 * 60000;
  const input = { shiftStartedAt: iso(0), calls, now };
  const latest = () => latestCompletedCall(calls, now).id;
  const idle = () => activeWorkSinceLastCall(input);
  assert.equal(latest(), 57);
  assert.equal(idle(), 301 * 60000);
  assert.equal(countParses(() => { latest(); idle(); }), 0);
  calls[3].endISO = iso(400);
  assert.equal(latest(), 3);
  assert.equal(idle(), 100 * 60000);
  calls[3].records = { tool: { endISO: iso(1) } };
  assert.equal(latest(), 57, 'manda el final observado, como antes');
});
