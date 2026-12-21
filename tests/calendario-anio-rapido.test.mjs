import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { appMainSource } from './helpers/app-main-source.mjs';

function declarations(source, names) {
  const found = new Map();
  for (let node of parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body) {
    if (node.type === 'ExportNamedDeclaration' && node.declaration) node = node.declaration;
    if (node.type === 'FunctionDeclaration' && names.includes(node.id.name)) found.set(node.id.name, source.slice(node.start, node.end));
  }
  assert.equal(found.size, names.length);
  return [...found.values()].join('\n');
}

test('the calendar year adds real earnings without classifying any day gaps', () => {
  const elements = new Map();
  const element = id => elements.get(id) || elements.set(id, { style: {} }).get(id);
  let gapDays = 0;
  const h = vm.createContext({
    Intl, Date, Math,
    document: { getElementById: element },
    calYearOffset: 0, settings: {},
    callsForDay: key => key.endsWith('/05/2026')
      ? [{ startISO: '2026-01-05T15:00:00Z', durationMin: 10, pay: '$1.50' }, { startISO: '2026-01-05T16:00:00Z', durationMin: 5, pay: '0.75' }]
      : [],
    callDateKeyFromValue: key => key,
    higherRateBonusForCalls: rows => rows.length * 0.25,
    higherRateBonusBreakdownForCalls: () => [],
    dayGapTotals: () => { gapDays++; return {}; },
    todayRange: date => date || new Date(2026, 11, 21),
    todayCallDateKey: d => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`,
    effectiveHistoryStartDate: () => null,
    displayLocale: () => 'es-HN',
    calDayTier: () => '', calDayStatus: () => 'off', translateText: text => text,
    ui: (strings, ...values) => String.raw({ raw: strings }, ...values),
    money: n => `$${n.toFixed(2)}`, convertedAmountText: () => '', effectiveCalYearGoal: () => 0, escapeHtml: String
  });
  vm.runInContext(declarations(appMainSource(), ['parseMoney', 'importedCallStats']), h);
  vm.runInContext(declarations(readFileSync(new URL('../js/calendar.js', import.meta.url), 'utf8'), ['renderCalYearView']), h);

  h.renderCalYearView();

  // 12 days with calls, each $1.50 + $0.75 + two $0.25 bonuses
  assert.equal(element('calYearTotalAmt').textContent, '$33.00');
  assert.equal(gapDays, 0);
  // Everyone else still gets the full statistics, with the same earnings.
  assert.equal(h.importedCallStats(h.callsForDay('01/05/2026'), '01/05/2026').earnings, 2.75);
  assert.equal(gapDays, 1);
});

test('the calendar month shows real earnings without classifying any day gaps', () => {
  const elements = new Map();
  const element = id => elements.get(id) || elements.set(id, { style: {}, closest: () => ({}) }).get(id);
  let gapDays = 0;
  const h = vm.createContext({
    Intl, Date, Math,
    document: { getElementById: element },
    calYearOffset: 0, calMonthOffset: -11, settings: {},
    callsForDay: key => key.endsWith('/05/2026')
      ? [{ startISO: '2026-01-05T15:00:00Z', durationMin: 10, pay: '$1.50' }, { startISO: '2026-01-05T16:00:00Z', durationMin: 5, pay: '0.75' }]
      : [],
    callDateKeyFromValue: key => key,
    higherRateBonusForCalls: rows => rows.length * 0.25,
    higherRateBonusBreakdownForCalls: () => [],
    dayGapTotals: () => { gapDays++; return {}; },
    todayRange: date => date || new Date(2026, 11, 21),
    todayCallDateKey: d => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`,
    effectiveHistoryStartDate: () => null,
    displayLocale: () => 'es-HN',
    productiveMinutesForDay: () => 0, calDailyEquivalentHigherRateMin: () => 0, getDayNote: () => null,
    formatMinutes: String, effectiveDailyGoal: () => ({ min: 0 }), iconHtml: () => '',
    calDayTier: () => '', calDayStatus: key => key.endsWith('/05/2026') ? 'normal' : 'nodata', translateText: text => text,
    ui: (strings, ...values) => String.raw({ raw: strings }, ...values),
    money: n => `$${n.toFixed(2)}`, convertedAmountText: () => '', effectiveCalYearGoal: () => 0, escapeHtml: String
  });
  vm.runInContext(declarations(appMainSource(), ['parseMoney', 'importedCallStats']), h);
  vm.runInContext(declarations(readFileSync(new URL('../js/calendar.js', import.meta.url), 'utf8'), ['renderCalendarMonthView']), h);

  h.renderCalendarMonthView();

  // January 2026: one day with calls, $1.50 + $0.75 + two $0.25 bonuses
  assert.match(element('calDayGrid').innerHTML, /cal-day-amt">\$2\.75</);
  assert.equal(gapDays, 0);
});
