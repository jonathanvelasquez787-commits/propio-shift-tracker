import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configureReportsContext, renderReportsMonthlyChart, REPORTS_TABS } from '../js/reports.js';

const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const reportsJs = readFileSync(new URL('../js/reports.js', import.meta.url), 'utf8');

function entorno(t, extra = {}) {
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  const svg = { innerHTML: '', attributes: {}, getBoundingClientRect() { return { width: 600 }; }, setAttribute(k, v) { this.attributes[k] = v; } };
  const elements = {
    rptMonthlyDetails: { open: true }, rptMonthlyChartSvg: svg, rptMonthlyRangeLabel: {}, rptMonthlyNextBtn: {}, rptMonthlyPrevBtn: {},
    rptMonthlyTotal: { textContent: '' }, rptMonthlyAvg: { textContent: '' }, rptMonthlyRows: { innerHTML: '' },
  };
  globalThis.document = { getElementById: id => elements[id] || null };
  configureReportsContext({
    todayRange: d => d || new Date(2026, 11, 19),
    effectiveHistoryStartDate: () => new Date(2026, 6, 1),
    todayCallDateKey: d => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`,
    callsForDay: () => [{ pay: 2 }],
    parseMoney: Number, higherRateBonusForCalls: () => 0,
    importedCallStats: () => { throw Error('El gráfico de meses no debe clasificar huecos'); },
    dayIsEffectivelyOff: () => false, dayAdherence: () => ({ scorePct: 77 }),
    escapeHtml: String, money: n => '$' + n.toFixed(2), convertedAmountText: n => `≈ L ${Math.round(n * 26)}`,
    ...extra,
  });
  return elements;
}

test('Meses: hay una pestaña Meses entre Semana y Detalle y al abrirla se redibuja con el ancho real', () => {
  assert.deepEqual(REPORTS_TABS, ['hoy', 'ciclo', 'semana', 'meses', 'detalle']);
  assert.match(reportsJs, /if \(tab === 'meses'\) renderReportsMonthlyChart\(\);/);
});

test('Meses: cifras de arriba, una fila por mes y barras finas sin montos encima', t => {
  const el = entorno(t);
  renderReportsMonthlyChart();
  const filas = el.rptMonthlyRows.innerHTML.match(/class="mm-row/g) || [];
  assert.equal(filas.length, 6, 'jul a dic, sin meses futuros');
  assert.equal((el.rptMonthlyRows.innerHTML.match(/is-current/g) || []).length, 1, 'solo el mes actual va en negrita');
  assert.match(el.rptMonthlyRows.innerHTML, /<span class="amt">\$[\d.]+<em>≈ L \d+<\/em><\/span><span class="pct">77%<\/span>/);
  assert.match(el.rptMonthlyAvg.textContent, /^77%$/);
  assert.match(el.rptMonthlyTotal.textContent, /^\$\d+\.\d{2}$/);
  const svg = el.rptMonthlyChartSvg.innerHTML;
  assert.doesNotMatch(svg, /\$|%|≈/, 'el gráfico ya no lleva montos ni porcentajes encima');
  assert.equal(el.rptMonthlyChartSvg.attributes.viewBox, '0 0 600 112');
  const anchos = [...svg.matchAll(/<rect [^>]*width="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.ok(anchos.length === 6 && anchos.every(a => a <= 8), 'barras finas');
});

test('Meses: sin historial se vacían las cifras y las filas', t => {
  const el = entorno(t, { effectiveHistoryStartDate: () => new Date(2035, 0, 1) });
  el.rptMonthlyRows.innerHTML = 'viejo';
  el.rptMonthlyTotal.textContent = '$9.00';
  el.rptMonthlyAvg.textContent = '50%';
  renderReportsMonthlyChart();
  assert.equal(el.rptMonthlyRows.innerHTML, '');
  assert.equal(el.rptMonthlyTotal.textContent, '—');
  assert.equal(el.rptMonthlyAvg.textContent, '—');
});

test('Botón Extensión: en ventana angosta se muestra (solo icono) y solo se esconde en pantallas táctiles', () => {
  assert.doesNotMatch(css, /max-width: 505px\)[^{]*\{ #extensionHeaderBtn/);
  assert.match(css, /@media \(hover: none\) and \(pointer: coarse\) \{ #extensionHeaderBtn \{ display: none; \} \}/);
});
