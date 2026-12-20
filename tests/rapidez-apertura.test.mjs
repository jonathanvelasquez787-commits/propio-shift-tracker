import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parse } from 'acorn';
import * as ordenModel from '../js/orden-model.js';
import { configureCalendarContext, renderCalendarMonth, renderCalYear } from '../js/calendar.js';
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
// para comparar contra la lectura de siempre.
function harness({ indexed = true } = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { id, style: { setProperty() {} }, textContent: '', innerHTML: '' });
    return elements.get(id);
  };
  const h = vm.createContext({ ...ordenModel, Date: FixedDate, console, translateText: value => value, currentLanguage: () => 'es',
    ui: (parts, ...values) => String.raw({ raw: parts }, ...values), document: { getElementById: element },
    createDefaultGameState: () => ({}), higherRateBonusForCalls: () => ({ amount: 0, minutes: 0 }),
    higherRateBonusBreakdownForCalls: () => ({ bronze: 0, silver: 0, gold: 0 }), higherRateBonusForCall: () => null, state: null, settings: null, calls: [] });
  for (const node of body) if (node.type === 'FunctionDeclaration') vm.runInContext(text(node), h);
  for (const node of body) if (node.type === 'VariableDeclaration') {
    try { vm.runInContext(text(node).replace(/^(const|let)\b/, 'var'), h); } catch { /* depende de la página */ }
  }
  if (!indexed) h.withReportCallReadIndex = work => work();
  h.settings = h.defaultSettings();
  h.state = h.defaultState();
  const calls = [];
  for (let back = 1; back <= 12; back++) {
    const date = new Date(2026, 11, 16 - back), day = h.todayCallDateKey(date);
    const at = minute => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 7, minute).toISOString();
    for (let index = 0; index < 30; index++) {
      const offset = 14 * index + (index >= 10 ? 20 : 0) + (index >= 20 ? 60 : 0);
      calls.push({ id: `${back}-${index}`, callDate: day, startISO: at(offset), endISO: at(offset + 12), durationMin: 12,
        pay: '0.60', billable: 'Yes', dropped: 'No', countsAsProductive: true, source: 'import' });
    }
    h.state.events.push({ id: `s${back}`, type: 'shift', title: 'Turno iniciado', ts: at(0) },
      { id: `e${back}`, type: 'shift', title: 'Turno terminado', ts: at(500) });
    h.state.pauseHistory.push({ id: `b${back}`, type: 'break', startedAt: at(140), endedAt: at(155 + back) },
      { id: `l${back}`, type: 'lunch', startedAt: at(300), endedAt: at(350 + back) });
  }
  const scans = { count: 0 };
  calls.filter = function (...args) { scans.count++; return Array.prototype.filter.apply(this, args); };
  h.calls = calls;
  return { h, element, scans };
}

test('Mi orden en frío usa el índice por día y da exactamente lo mismo que sin él', () => {
  const fast = harness(), slow = harness({ indexed: false });
  const today = fast.h.todayCallDateKey();
  const days = JSON.stringify(fast.h.orderPastDays(today));
  assert.equal(days, JSON.stringify(slow.h.orderPastDays(today)));
  assert.ok(JSON.parse(days).filter(day => day.started).length >= 10, 'hay días con turno y pausas');
  assert.ok(slow.scans.count > 90, 'sin índice se recorren todas las llamadas una y otra vez');
  assert.equal(fast.scans.count, 0);
});

test('la barra lateral y exportar contabilidad leen por día sin recorrer todas las llamadas', () => {
  const [fast, slow] = [true, false].map(indexed => {
    const x = harness({ indexed });
    x.h.accountingExportRange = () => ({ label: 'Ciclo', start: new Date(2026, 11, 5), end: new Date(2026, 11, 18) });
    x.h.financeConvertedInline = () => '';
    x.h.escapeHtml = String;
    x.h.updateSidebarProgressWidget();
    x.h.renderAccountingExportScope();
    return x;
  });
  for (const [id, key] of [['sidebarProgressPct', 'textContent'], ['accountingExportScope', 'innerHTML']]) {
    assert.ok(fast.element(id)[key], id);
    assert.equal(fast.element(id)[key], slow.element(id)[key], id);
  }
  assert.ok(slow.scans.count > 14);
  assert.equal(fast.scans.count, 0);
});

test('el Calendario de mes y de año dibuja con el índice por día', () => {
  const wrapped = [];
  configureCalendarContext({ withReportCallReadIndex: work => { wrapped.push(work.name); return 'con índice'; } });
  assert.equal(renderCalendarMonth(), 'con índice');
  assert.equal(renderCalYear(), 'con índice');
  assert.deepEqual(wrapped, ['renderCalendarMonthView', 'renderCalYearView']);
  assert.match(source, /configureCalendarContext\(\{[^}]*withReportCallReadIndex,/);
});
