import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { ui, translateText } from '../js/i18n.js';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../js/reports.js', import.meta.url), 'utf8');
const pagina = html.slice(html.indexOf('id="pageReports"'), html.indexOf('<!-- /pageReports -->'));
const panel = k => {
  const a = pagina.indexOf(`id="rptPanel${k}"`);
  const b = pagina.indexOf(`<!-- /rptPanel${k} -->`);
  return pagina.slice(a, b);
};

test('reportes pestanas: hay 5 pestañas Hoy, Ciclo, Semana, Meses y Detalle con sus paneles', () => {
  for (const k of ['hoy', 'ciclo', 'semana', 'meses', 'detalle']) {
    assert.match(pagina, new RegExp(`data-rpt-tab-btn="${k}"`));
    assert.match(pagina, new RegExp(`data-rpt-tab="${k}"`));
  }
  assert.match(pagina, /id="rptTabs"[^>]*role="tablist"/);
  assert.equal((pagina.match(/role="tab"/g) || []).length, 5);
});

test('reportes pestanas: cada sección vive en su panel y no se perdió ningún id', () => {
  const dentro = {
    Hoy: ['rptGoalsGrid', 'rptGoalsStatus', 'rptGoalsComparison', 'rptChartSvg', 'rptSecChart'],
    Ciclo: ['rptCycleGrid', 'earningsDetailsSection', 'earningsBreakdownTable'],
    Semana: ['weekSummaryAccordion', 'weekSummaryWrap', 'weekPrevBtn'],
    Meses: ['rptMonthlyDetails', 'rptMonthlyChartSvg', 'rptMonthlyTotal', 'rptMonthlyAvg', 'rptMonthlyRows', 'rptMonthlyPrevBtn', 'rptMonthlyTodayBtn', 'rptMonthlyNextBtn'],
    Detalle: ['rptAdherenceHistory', 'workDayReviewDetails', 'rptHoursDetails', 'rptHourBars', 'rptQualityDetails', 'rptTriGrid', 'rptTrendRow', 'dayStatsGrid', 'statsAccordion'],
  };
  for (const [k, ids] of Object.entries(dentro)) {
    const p = panel(k);
    assert.ok(p.length > 50, `falta el panel ${k}`);
    for (const id of ids) assert.ok(p.includes(`id="${id}"`), `${id} debe estar en el panel ${k}`);
  }
  assert.ok(pagina.includes('id="rptDashboard"'));
  assert.ok(pagina.includes('id="rptDatePill"'));
});

test('reportes pestanas: solo Hoy se ve al inicio y la pestaña elegida se recuerda', () => {
  assert.doesNotMatch(panel('Hoy').slice(0, 200), /hidden/);
  for (const k of ['Ciclo', 'Semana', 'Meses', 'Detalle']) assert.match(panel(k).slice(0, 220), /role="tabpanel"[^>]*hidden/);
  assert.match(js, /settings\.reportsTab/);
  assert.match(js, /saveSettingsOnly\(\{ pastDays: false \}\)/);
  assert.match(readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8'), /reportsTab: 'hoy'/);
  assert.match(js, /wireReportsTabs[\s\S]*applyReportsTab\(\);\n\}/);
});

test('reportes pestanas: estilo del botón-grupo con variables del tema y celular a todo el ancho', () => {
  const b = css.slice(css.indexOf('/* reportes pestanas */'), css.indexOf('/* fin reportes pestanas */'));
  assert.ok(b.length > 100);
  assert.match(b, /border-radius:\s*12px/);
  assert.match(b, /var\(--line-2\)/);
  assert.match(b, /rgba\(var\(--blue-rgb\), \.32\)/);
  assert.match(b, /@media \(max-width: 760px\)[\s\S]*flex:\s*1 1 0/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('reportes hoy: la pestaña Hoy tiene 4 tarjetas, gráfica con Tu ciclo y 3 enlaces', () => {
  const hoy = panel('Hoy');
  for (const id of ['rptKpis', 'rptDashboard', 'rptChartSvg', 'rptChartDots', 'rptChartXAxis', 'rptChartYAxis', 'rptCycleSide', 'rptMoreLinks']) {
    assert.ok(hoy.includes(`id="${id}"`), `${id} debe estar en la pestaña Hoy`);
  }
  assert.equal((hoy.match(/data-rpt-go="/g) || []).length, 3);
  assert.match(hoy, /data-rpt-go="semana" data-rpt-open="weekSummaryAccordion"/);
  assert.match(hoy, /data-rpt-open="rptHoursDetails"/);
  assert.match(hoy, /data-rpt-open="rptQualityDetails"/);
  for (const id of ['rptGoalsGrid', 'rptGoalsStatus', 'rptGoalsComparison', 'rptSecGoals']) assert.ok(hoy.includes(`id="${id}"`), `${id} se conserva`);
  assert.match(hoy, /id="rptGoalsLegacy" hidden/);
});

test('reportes hoy: las tarjetas y Tu ciclo usan los mismos datos que ya calcula la app', () => {
  for (const nombre of ['effectiveDailyGoal(dayKey)', 'reportsCycleBreakdown()', 'reportsCycleProjection()', 'cycleGoalPace()', 'computeComplianceStreak()']) {
    assert.ok(js.includes(nombre), `debe reutilizar ${nombre}`);
  }
  for (const texto of ['Ganancias de hoy', 'Ganado del ciclo']) assert.ok(js.includes(`translateText('${texto}')`));
  assert.match(js, /id="rptProjectionHow"/);
  assert.match(js, /data-rpt-go="ciclo" data-rpt-open="rptProjectionHow"/);
});

test('reportes hoy: estilo con variables del tema, 4 columnas en compu y 2x2 en celular', () => {
  const b = css.slice(css.indexOf('/* reportes hoy */'), css.indexOf('/* fin reportes hoy */'));
  assert.ok(b.length > 500);
  assert.match(b, /\.rpt-kpis \{ display: grid; grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(b, /minmax\(0, 1\.75fr\) minmax\(0, 1fr\)/);
  assert.match(b, /color-mix\(in srgb, var\(--c\) 16%/);
  assert.match(b, /@media \(max-width: 760px\)[\s\S]*\.rpt-kpis \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('reportes pulido: Detalle sin hueco extra y el ritmo por día del Ciclo en una línea', () => {
  const b = css.slice(css.indexOf('/* reportes pulido */'), css.indexOf('/* fin reportes pulido */'));
  assert.ok(b.length > 200);
  assert.match(b, /#rptPanelDetalle #rptGoalsDetails \{ margin: 0; \}/);
  assert.match(b, /#rptPanelCiclo \.polished-pace \.polished-amount \{ display: inline; \}/);
  assert.match(b, /\.fin-row-converted-inline \{ display: inline !important;/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('reportes compacto: Hoy usa el estilo chico de Mi avance en pantalla angosta y la gráfica sin degradado', () => {
  const b = css.slice(css.indexOf('/* reportes compacto */'), css.indexOf('/* fin reportes compacto */'));
  assert.ok(b.length > 1500);
  assert.match(b, /^\/\* reportes compacto \*\/\n@media \(max-width:760px\)\{/);
  assert.match(b, /#pageReports \.rpt-header-icon\{width:34px;height:34px;[^}]*background:var\(--rpt-blue\)\}/);
  assert.match(b, /#pageReports \.rpt-sub\{display:none\}/);
  assert.match(b, /#pageReports \.rpt-kpi-body\{display:contents\}/);
  assert.match(b, /#pageReports \.rpt-more-link\{[^}]*min-height:28px/);
  assert.doesNotMatch(b, /gradient/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(js, /rptChartFill|linearGradient/);
  assert.match(js, /fill="var\(--rpt-blue\)" fill-opacity="\.12"/);
  assert.doesNotMatch(js, /translateText\('min hoy'\)/);
  assert.match(js, /const earnFoot = statusText \? '' : legacy\(2, '\.gh-goal-foot'\);/);
  assert.match(js, /const earnHelp = earnFoot \? \[\[earnHead, earnFoot\]\.join\(' · '\), legacy\(2, '\.rpt-goal-delta'\)\] : withDelta\(\[earnHead\], 2\);/);
  assert.match(js, /<div class="rpt-kpi-help">\$\{helpHtml\(help\)\}<\/div>/);
});

test('reportes compacto 2: Ciclo, Semana y Detalle usan tarjetas chicas en pantalla angosta y el titulo sin emoji', () => {
  const a = css.indexOf('/* reportes compacto 2 */');
  const b = css.slice(a, css.indexOf('/* fin reportes compacto 2 */'));
  assert.ok(a > css.indexOf('/* fin reportes compacto */'));
  assert.ok(b.length > 6000);
  assert.match(b, /^\/\* reportes compacto 2 \*\/\n@media \(max-width:760px\)\{/);
  assert.match(b, /#earningsDetailsSection,#rptMonthlyDetails,#rptAdherenceHistory,#workDayReviewDetails,#rptHoursDetails,#rptQualityDetails\)\{border:1px solid var\(--card-line\);border-radius:12px;background:var\(--panel-navy\)/);
  assert.match(b, /#pageReports :is\(#weekSummaryAccordion,#statsAccordion\)>summary\{padding:8px 12px/);
  assert.match(b, /#rptCycleGrid>\.polished-forecast\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(b, /#pageReports \.rpt-cycle-layout>#rptCycleGrid\{grid-template-columns:1fr\}/);
  assert.match(b, /#pageReports \.wk-total-metrics\{display:grid;grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(b, /@media \(min-width:440px\)\{\s*html:root #pageReports \.wk-row-add-note-title\{display:inline\}/);
  assert.match(b, /#pageReports \.rpt-hour-bar\{background:var\(--rpt-blue\)\}/);
  assert.match(b, /@media \(max-width:439px\)\{\s*html:root #pageReports \.wk-row-right\{display:block\}\s*\}\s*\}\s*$/);
  assert.match(b, /#rptMonthlyChartSvg rect\[rx="6"\]\{fill:#fff;/);
  assert.doesNotMatch(b, /gradient/);
  assert.ok(b.trimEnd().endsWith('}'));
  assert.doesNotMatch(html, /📊/);
  assert.match(html, /<h2>Detalle de llamadas de hoy<\/h2>/);
});

const mainJs = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const IDS_ABIERTOS = ['earningsDetailsSection', 'weekSummaryAccordion', 'rptMonthlyDetails', 'rptAdherenceHistory',
  'workDayReviewDetails', 'rptHoursDetails', 'rptQualityDetails', 'statsAccordion'];

test('reportes abiertos: todos los desplegables arrancan abiertos y lo que se cambie queda guardado', () => {
  const desde = mainJs.indexOf('    const ALWAYS_OPEN_FOLDS');
  const hasta = mainJs.indexOf('\n    }\n', mainJs.indexOf('function wireAccordionPersistence()')) + 7;
  assert.ok(desde > 0 && hasta > desde);
  const mk = id => ({ id, open: false, tagName: 'DETAILS', toggles: [], querySelector: () => null,
    addEventListener(n, fn) { this.toggles.push(fn); } });
  const folds = [...IDS_ABIERTOS.map(mk), mk('financePreviewBox')];
  const ctx = { settings: { accordionState: { weekSummaryAccordion: false } }, saves: 0, document: { querySelectorAll: () => folds } };
  ctx.saveSettingsOnly = () => { ctx.saves += 1; };
  vm.createContext(ctx);
  vm.runInContext(mainJs.slice(desde, hasta) + '\napplyAccordionState(); wireAccordionPersistence();', ctx);
  const por = id => folds.find(f => f.id === id);
  for (const id of IDS_ABIERTOS) assert.equal(por(id).open, id !== 'weekSummaryAccordion', id);
  assert.equal(por('financePreviewBox').open, false, 'lo que no es de Reportes no cambia');
  por('statsAccordion').toggles[0]();
  assert.equal(ctx.saves, 0, 'abrirse solo por defecto no guarda nada');
  por('statsAccordion').open = false; por('statsAccordion').toggles[0]();
  assert.equal(ctx.settings.accordionState.statsAccordion, false);
  assert.equal(ctx.saves, 1);
  por('statsAccordion').open = true; por('statsAccordion').toggles[0]();
  assert.equal(ctx.settings.accordionState.statsAccordion, true);
  por('weekSummaryAccordion').open = false; por('weekSummaryAccordion').toggles[0]();
  assert.equal(ctx.saves, 2, 'si ya estaba guardado como cerrado y sigue cerrado no vuelve a guardar');
  por('financePreviewBox').open = true; por('financePreviewBox').toggles[0]();
  assert.equal(ctx.settings.accordionState.financePreviewBox, true);
});

test('reportes abiertos: cada desplegable de la pagina tiene su id y los textos cortos ya no son desplegables', () => {
  const enPagina = [...pagina.matchAll(/<details[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(enPagina.length, 8);
  for (const id of enPagina) assert.ok(IDS_ABIERTOS.includes(id), id);
  const review = readFileSync(new URL('../js/shift-work-review.js', import.meta.url), 'utf8');
  const vista = readFileSync(new URL('../js/detail-views.js', import.meta.url), 'utf8');
  const trozo = (fuente, desde, hasta) => fuente.slice(fuente.indexOf(desde), fuente.indexOf(hasta));
  const trozos = [trozo(js, 'polished-forecast">', 'rpt-streak-card">'), trozo(review, 'export function renderWorkReview', 'export function schedulePreviewRows'),
    trozo(vista, 'export function renderEarningsBreakdown', 'export function renderHigherRateDayStats')];
  for (const fuente of trozos) { assert.ok(fuente.length > 300); assert.doesNotMatch(fuente, /<details/); }
  for (const id of ['rptProjectionHow', 'workDayGoalsHelp', 'earningsHelp']) assert.ok((js + review + vista).includes(`id="${id}"`), id);
  assert.match(vista, /if \(wrap\.innerHTML !== markup\) wrap\.innerHTML = markup;/);
  for (const id of IDS_ABIERTOS) assert.ok(mainJs.includes(`'${id}'`), id);
  for (const id of ['rptProjectionHow', 'earningsDayBreakdown', 'earningsCycleBreakdown', 'workDayGoals', 'workDayCauses', 'workDayPauses']) {
    assert.ok(!mainJs.includes(`'${id}'`), `${id} ya no existe y no debe quedar en el código`);
  }
});

test('reportes abiertos: no se carga el detalle al arrancar y lo repintado vuelve a su estado', () => {
  assert.match(mainJs, /const section = document\.getElementById\('earningsDetailsSection'\);\n  if \(!section\?\.open \|\| currentPage !== 'reports'\) return;/);
  assert.match(mainJs, /document\.getElementById\('earningsDetailsSection'\)\.addEventListener\('toggle'/);
  assert.match(mainJs, /workDayReviewDetails'\)\.open && currentPage === 'reports'\) openWorkDayReview\(\); \}\);/);
  assert.match(mainJs, /function wireReportsFolds\(\)/);
  assert.match(mainJs, /new MutationObserver\(records =>/);
  assert.match(mainJs, /addEventListener\('toggle', event => \{\s*const el = event\.target;\s*if \(el instanceof HTMLDetailsElement && REPORTS_OPEN_FOLDS\.has\(el\.id\)\) persistAccordion\(el\);\s*\}, true\)/);
  assert.match(mainJs, /wireAccordionPersistence\(\);\s*wireReportsFolds\(\);/);
});

test('reportes sin texto: el «?» abre y cierra su texto corto y conserva su estado al repintar', () => {
  assert.match(js, /const helpBtn = event\.target\.closest\('\.rpt-help-btn'\);/);
  assert.match(js, /panel\.hidden = !open;/);
  assert.match(js, /const projHelpOpen = cycleGrid\.querySelector\('#rptProjectionHowBtn'\)\?\.getAttribute\('aria-expanded'\) === 'true';/);
  assert.match(js, /aria-label="\$\{projHelpLabel\}" title="\$\{projHelpLabel\}">\?<\/button>/);
  assert.match(js, /\$\{CYCLE_LENGTH_DAYS\} días\. No es un pago asegurado\./);
  assert.match(js, /data-rpt-go="ciclo" data-rpt-open="rptProjectionHow"/);
  assert.match(js, /if \(target\.tagName === 'DETAILS'\) target\.open = true;/);
  const b = css.slice(css.indexOf('/* reportes sin texto */'), css.indexOf('/* fin reportes sin texto */'));
  assert.ok(b.length > 3000);
  assert.match(b, /\.rpt-help-text\[hidden\]\{display:none\}/);
  assert.match(b, /\.polished-breakdown-table\{width:100%;min-width:0;table-layout:fixed;border-collapse:collapse\}/);
  assert.doesNotMatch(b, /gradient/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
  assert.ok(css.indexOf('/* reportes sin texto */') > css.indexOf('/* fin reportes compacto 2 */'));
});

test('reportes sin texto: Ver jornada trae todo sin pliegues y su «?» conserva el estado', async () => {
  const { renderWorkReview } = await import('../js/shift-work-review.js');
  const { ui, translateText, setLanguage } = await import('../js/i18n.js');
  setLanguage('es');
  const content = {};
  let help = null;
  globalThis.document = { getElementById: id => id === 'workDayReviewContent' ? content : id === 'workDayGoalsHelpBtn' ? help : null };
  const money = x => '$' + x.toFixed(2);
  const base = { ui, translateText, escapeHtml: s => String(s).replaceAll('<', '&lt;'), day: 'vie 4 de dic', today: true, currentAcw: '00:27:06',
    stats: { gapTotal: 17 }, goal: { min: 420, usd: 43.2 }, cycleGoal: 432, cycleCustom: false, financeGoal: false,
    minutes: { total: 210, adherentMinutes: 71, exceptionMinutes: 139 },
    adherence: { scorePct: 34, reasons: { late: 123, nobreak: 13 }, checkpoints: [{ label: 'Entrada', note: 'Tarde +130m' }] },
    reasonLabels: { late: 'Ausencia/llegada tarde', nobreak: 'Break no tomado a tiempo' }, translateLabel: translateText,
    pauseRows: [{ label: 'Plan · Break', time: '09:10a → 09:30a' }, { label: 'Tomado · Break', time: '09:50a', duration: '00:03:00' }],
    duration: ms => '00:' + String(Math.round(ms / 60000)).padStart(2, '0') + ':00', formatMinutes: x => String(x), money, converted: () => '' };
  try {
    renderWorkReview(base);
    const html = content.innerHTML;
    assert.doesNotMatch(html, /<details/);
    assert.match(html, /id="workDayCurrentAcw">00:27:06</);
    assert.match(html, /ACW del día<\/span><strong>00:17:00</);
    assert.match(html, /34%/); assert.match(html, /71 \/ 210 min/);
    assert.match(html, /Metas<\/span>|Metas · Meta general/);
    assert.match(html, /139 min fuera del plan/);
    assert.match(html, /Ausencia\/llegada tarde <b>123 min<\/b>/); assert.match(html, /Entrada <b>Tarde \+130m<\/b>/);
    assert.match(html, /Plan · Break<\/span><strong>09:10a → 09:30a</); assert.match(html, /<small>00:03:00<\/small>/);
    assert.match(html, /id="workDayGoalsHelp" hidden=""/);
    help = { getAttribute: () => 'true' };
    renderWorkReview(base);
    assert.match(content.innerHTML, /id="workDayGoalsHelpBtn"[^>]*aria-expanded="true"/);
    assert.doesNotMatch(content.innerHTML, /id="workDayGoalsHelp" hidden/);
    renderWorkReview({ ...base, today: false, currentAcw: null, minutes: null, adherence: null, pauseRows: [] });
    assert.match(content.innerHTML, /Consulta histórica/); assert.match(content.innerHTML, /id="workDayCurrentAcw">—</);
    assert.match(content.innerHTML, /Sin adherencia calculable/); assert.match(content.innerHTML, /No hay pausas planeadas/);
  } finally { delete globalThis.document; }
});

test('la versión compacta conserva lempiras, días restantes y la meta personalizada', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
  const reports = read('../js/reports.js'), review = read('../js/shift-work-review.js');
  const extra = reports.slice(reports.indexOf('class="polished-extra"'), reports.indexOf('class="polished-extra"') + 600);
  assert.match(extra, /\$\{proj\.daysRemaining\} días restantes/);
  assert.match(extra, /financeConvertedInline\(proj\.dailyAvg\)/);
  assert.match(extra, /financeConvertedInline\(projDelta\)/);
  assert.match(review, /context\.cycleCustom\?[^:]*Personalizada para este ciclo/);
  assert.match(read('../css/app-shell.css'), /\/\* reportes datos de vuelta \*\/[\s\S]*\.polished-extra\{grid-column:1 \/ -1/);
});

function renderTarjetasHoy({ hasShift, kpi, activeDay = '12/15/2026' }) {
  const nodes = parse(js, { ecmaVersion: 'latest', sourceType: 'module' }).body.map(node => node.declaration || node);
  const pick = name => { const node = nodes.find(item => item.type === 'FunctionDeclaration' && item.id.name === name); assert.ok(node, name); return js.slice(node.start, node.end); };
  const grid = {
    html: '', set innerHTML(value) { this.html = value; }, get innerHTML() { return this.html; },
    querySelectorAll() {
      return this.html.split('<div class="rpt-goal-card').slice(1).map(chunk => ({
        querySelector: selector => { const found = new RegExp(`class="${selector.slice(1)}[^"]*"[^>]*>([^<]*)<`).exec(chunk); return found ? { textContent: found[1] } : null; },
      }));
    },
  };
  const elements = {
    rptDashboard: {}, rptKpis: { innerHTML: '' }, rptGoalsGrid: grid, rptGoalsStatus: { textContent: '', hidden: true },
    rptGoalsComparison: { textContent: '', hidden: true }, rptAdherenceHistoryContent: { innerHTML: '' }, rptDayConclusion: { hidden: false, innerHTML: '' },
  };
  const h = vm.createContext({ ui, translateText, escapeHtml: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;'), iconHtml: () => '',
    document: { getElementById: id => elements[id] || null },
    getActiveDayKey: () => activeDay, todayCallDateKey: () => '12/16/2026', formatCallDayLabel: () => 'mar 15 de dic',
    reportsKpiData: () => kpi, dayIsEffectivelyOff: () => false, dayShiftBounds: () => ({ start: hasShift ? new Date(2026, 11, 15, 7) : null }),
    effectiveDailyGoal: () => ({ min: 360, usd: 43.2 }), settings: { adherenceGoalPct: 95 },
    formatMinutes: value => String(value), money: value => `$${Number(value).toFixed(2)}`, financeConvertedInline: () => '', convertedAmountText: () => '',
    reportsAdherenceStats: () => ({ bestPct: null, worstPct: null, avgPct: null }),
    reportsCycleBreakdown: () => ({ amount: 0, goal: 432, pctOfGoal: 0 }), reportsCycleProjection: () => ({ daysElapsed: 5, daysRemaining: 9 }), CYCLE_LENGTH_DAYS: 14, renderReportsMonthlyChart() {} });
  vm.runInContext(`${pick('reportDayAssessment')}\n${pick('renderReportsDashboard')}`, h);
  h.renderReportsDashboard();
  return elements.rptKpis.innerHTML.split('<div class="rpt-kpi"').slice(1);
}

test('reportes hoy: un día pasado sin turno ni llamadas muestra Adherencia con guion y sin «vs ayer»', () => {
  const vacio = { productiveMin: 0, productiveDeltaMin: -168, adherencePct: 0, adherenceDeltaPts: -86, callCount: 0, callCountDelta: -14, earnings: 0, earningsDelta: -8.4 };
  const [productividad, adherencia] = renderTarjetasHoy({ hasShift: false, kpi: vacio });
  assert.match(adherencia, /rpt-kpi-val">— <span>/);
  assert.match(adherencia, /Sin registros: meta sin evaluar/);
  assert.doesNotMatch(adherencia, /vs ayer/);
  assert.match(adherencia, /width:0%/);
  assert.match(productividad, /↓ 168 min vs ayer/);
  const igual = renderTarjetasHoy({ hasShift: false, kpi: { ...vacio, adherenceDeltaPts: 0 } })[1];
  assert.doesNotMatch(igual, /vs ayer/);
  assert.match(igual, /rpt-kpi-val">— <span>/);
});

test('reportes hoy: con turno la tarjeta Adherencia sigue mostrando su porcentaje y el cambio contra ayer', () => {
  const conTurno = { productiveMin: 120, productiveDeltaMin: -10, adherencePct: 80, adherenceDeltaPts: -6, callCount: 9, callCountDelta: -1, earnings: 5, earningsDelta: -1 };
  const adherencia = renderTarjetasHoy({ hasShift: true, kpi: conTurno })[1];
  assert.match(adherencia, /rpt-kpi-val">80 <span>/);
  assert.match(adherencia, /↓ 6% vs ayer/);
  const cero = renderTarjetasHoy({ hasShift: true, kpi: { ...conTurno, adherencePct: 0, adherenceDeltaPts: -86 } })[1];
  assert.match(cero, /rpt-kpi-val">0 <span>/);
  assert.match(cero, /↓ 86% vs ayer/);
});

test('reportes hoy: hoy sin turno todavía conserva «Sin comparación disponible con ayer» en Adherencia', () => {
  const sinTurno = { productiveMin: 0, productiveDeltaMin: -168, adherencePct: null, adherenceDeltaPts: null, callCount: 0, callCountDelta: -14, earnings: 0, earningsDelta: -8.4 };
  const [productividad, adherencia] = renderTarjetasHoy({ hasShift: false, kpi: sinTurno, activeDay: '12/16/2026' });
  assert.match(adherencia, /rpt-kpi-val">— <span>/);
  assert.match(adherencia, /Sin registros: meta sin evaluar/);
  assert.match(adherencia, /Sin comparación disponible con ayer/);
  assert.match(productividad, /↓ 168 min vs ayer/);
});
