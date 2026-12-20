import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from 'acorn';

// Cada vez que se guarda un ajuste con saveSettingsOnly() sin opciones, sube pastDaysRevision y «Mi orden» y el gráfico de
// meses de Reportes recalculan sus días pasados (≈3,000 a 10 años) en el siguiente tic. Solo los ajustes que NO entran a
// ese cálculo guardan con { pastDays: false }. Esta prueba lee el código (acorn), encuentra TODOS los llamadores de
// saveSettingsOnly en js/ y obliga a que cada uno esté clasificado aquí: un llamador nuevo falla hasta que se decida.
//  visual    = apariencia, avisos, sonidos, vistas: guarda con { pastDays: false }.
//  sinCalculo = metas por ciclo/año, finanzas, recibos de pago, moneda, racha: no entran al cálculo de días pasados
//              (se leen al dibujar, no en lo que guardan Mi orden y el gráfico de meses): guarda con { pastDays: false }.
//  calculo   = entra al cálculo de días pasados (freelancer, ciclo de pago, margen de adherencia): guarda como siempre.
//  prudencia = cambia qué días se muestran (inicio del historial): guarda como siempre por prudencia.
// Los ajustes que SÍ entran al cálculo (lo que leen orderDayInfo y los datos de cada día de Reportes): ver PAST_DAY_KEYS.
const PAST_DAY_KEYS = ['adherenceGraceMin', 'freelancer', 'higherRateWindows', 'lateArrivalMode', 'scheduleHistoryByDay',
  'scheduleOverridesByWeek', 'shiftEnd', 'shiftStart', 'weeklySchedule', 'cycleAnchorDate', 'cyclePayOffsetDays'];

const CLASSES = {
  visual: [
    "app-main.js::<modulo>:#1",
    "app-main.js::<modulo>:#2",
    "app-main.js::toggleTheme:theme#1",
    "app-main.js::setThemeFromSidebarSwitch:theme#1",
    "app-main.js::persistAccordion:accordionState#1",
    "app-main.js::toggleEarningsCurrency:earningsPreferSecondary#1",
    "app-main.js::wireMiOrdenCard:miOrdenTopeMin#1",
    "app-main.js::wireMiOrdenCard:miOrdenReward#1",
    "app-main.js::setEarningsViewMode:earningsViewMode#1",
    "app-main.js::setBlocksViewMode:blocksViewMode#1",
    "app-main.js::cycleHomeBlocksBarStyle:homeBlocksBarStyle#1",
    "app-main.js::updateMasterVolumeSettings:masterVolume#1",
    "app-main.js::updateShiftAlertSettings:alertBeforeShiftMin#1",
    "app-main.js::updateBreakAlertSettings:alertBeforeBreakEndMin,alertBeforeBreakMin#1",
    "app-main.js::updateProductiveBreakSound:productiveBreakSound#1",
    "app-main.js::handleProductiveBreakSoundFile:productiveBreakCustomSoundDataUrl,productiveBreakCustomSoundName,productiveBreakSound#1",
    "app-main.js::handleProductiveBreakSoundFile:productiveBreakCustomSoundDataUrl,productiveBreakCustomSoundName,productiveBreakSound#2",
    "app-main.js::updateAlarmSound:#1",
    "app-main.js::updateCallSoundEnabled:#1",
    "app-main.js::clearAlarmCustomSound:#1",
    "app-main.js::handleAlarmSoundFile:#1",
    "app-main.js::updateAlarmMessage:#1",
    "app-main.js::toggleHeroActionsSide:heroActionsSwapped#1",
    "app-main.js::closeSidebar:sidebarPinned#1",
    "app-main.js::toggleSidebarPin:sidebarPinned#1",
    "app-main.js::<modulo>:userName#1",
    "app-main.js::<modulo>:userEmoji#1",
    "app-main.js::<modulo>:userEmoji#2",
    "app-main.js::<modulo>:weekSummaryTipDismissed#1",
    "app-main.js::applyPropioBridgeReinforcement:reinforcement#1",
    "positive-reinforcement.js::saveInactivityMessage:#1",
    "positive-reinforcement.js::initPositiveReinforcement:reinforcement#1",
    "positive-reinforcement.js::initPositiveReinforcement:reinforcement#2",
    "positive-reinforcement.js::initPositiveReinforcement:reinforcement#3",
    "positive-reinforcement.js::initPositiveReinforcement:reinforcement#4",
    "reinforcement.js::saveGamePreference:#1",
    "reports.js::setReportsTab:reportsTab#1",
  ],
  sinCalculo: [
    "app-main.js::setCycleGoalOverride:cycleGoalOverrides#1",
    "app-main.js::updateAdherenceGoalSettings:adherenceGoalPct#1",
    "app-main.js::updateProductiveBreakSettings:productiveBreakAwardMin,productiveBreakEarnMin#1",
    "app-main.js::saveAcwGoalEditor:acwMaxGoalMin#1",
    "calendar.js::setCalYearGoalOverride:yearGoalOverrides#1",
    "finance-planning.js::addFinancePayment:financePayments#1",
    "finance-planning.js::deleteFinancePayment:financePayments#1",
    "finance-planning.js::saveFinanceSavingsMonths:#1",
    "finance.js::saveFinanceMutation:customFinanceCategories,financeAutoFill,financeCategories,financeLastDistribution#1",
    "finance.js::financeSaveSpentOutside:financeSpentOutside#1",
    "finance.js::financeResetRow:#1",
    "finance.js::financeToggleManualPaid:#1",
    "pay-receipts.js::saveReceipt:#1",
    "pay-receipts.js::deleteReceipt:#1",
    "reports.js::updateStreakSkipOffSetting:streakSkipOffDays#1",
    "settings.js::updateCurrencySettings:currencyLabel,exchangeRate#1",
  ],
  calculo: [
    "app-main.js::applyFreelancerTemplate:freelancer,productiveBreakEarnMin#1",
    "app-main.js::updateFreelancerSettings:freelancer#1",
    "app-main.js::updateCycleSettings:cycleAnchorDate,cyclePayOffsetDays#1",
    "app-main.js::updateAdherenceGraceSettings:adherenceGraceMin#1",
  ],
  prudencia: [
    "calendar.js::setCalHistoryStartOverride:historyStartDateOverride#1",
  ],
};


function collectSites(root) {
  const out = [];
  for (const name of fs.readdirSync(root).filter(n => n.endsWith('.js')).sort()) {
    const source = fs.readFileSync(`${root}/${name}`, 'utf8');
    if (!source.includes('saveSettingsOnly')) continue;
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    const seen = new Map();
    const isFn = n => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
    const rootOf = n => { while (n && n.type === 'MemberExpression') n = n.object; return n; };
    const settingsKeys = fn => {
      const keys = new Set();
      (function scan(n) {
        if (!n || typeof n.type !== 'string') return;
        if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression') {
          let m = n.left, first = null;
          while (m && m.type === 'MemberExpression') { first = m; m = m.object; }
          if (m && m.type === 'Identifier' && /^(settings|owner)$/.test(m.name) && first && !first.computed) keys.add(first.property.name);
        }
        for (const k of Object.keys(n)) {
          const v = n[k];
          if (Array.isArray(v)) v.forEach(scan); else if (v && typeof v.type === 'string' && !(isFn(v) && v !== fn)) scan(v);
        }
      })(fn.body);
      return [...keys].sort().join(',');
    };
    (function walk(node, parents) {
      if (!node || typeof node.type !== 'string') return;
      const isCall = node.type === 'CallExpression'
        && ((node.callee.type === 'Identifier' && node.callee.name === 'saveSettingsOnly')
          || (node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.property.name === 'saveSettingsOnly'));
      const isRef = node.type === 'Property' && !node.computed && node.key.name === 'save'
        && node.value.type === 'Identifier' && node.value.name === 'saveSettingsOnly';
      if (isCall || isRef) {
        const chain = [...parents, node];
        const fns = chain.filter(isFn);
        const decl = [...fns].reverse().find(f => f.type === 'FunctionDeclaration');
        const inner = fns[fns.length - 1];
        const keys = inner ? settingsKeys(inner) : '';
        const base = `${decl ? decl.id.name : '<modulo>'}:${keys}`;
        const n = (seen.get(base) || 0) + 1; seen.set(base, n);
        const arg = isCall ? node.arguments[0] : null;
        const keepsPastDays = !!(arg && arg.type === 'ObjectExpression' && arg.properties.length === 1
          && arg.properties[0].key.name === 'pastDays' && arg.properties[0].value.type === 'Literal' && arg.properties[0].value.value === false);
        // Una referencia sin envolver (save: saveSettingsOnly) guarda siempre con recálculo.
        const insideSave = parents.some(p => p.type === 'Property' && !p.computed && p.key.name === 'save');
        out.push({ id: `${name}::${base}#${n}`, line: node.loc.start.line, keepsPastDays: isRef ? false : keepsPastDays, wrapped: insideSave });
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (Array.isArray(v)) v.forEach(c => walk(c, [...parents, node])); else if (v && typeof v.type === 'string') walk(v, [...parents, node]);
      }
    })(ast, []);
  }
  return out;
}

const sites = collectSites(new URL('../js', import.meta.url).pathname);
const classOf = new Map(Object.entries(CLASSES).flatMap(([name, ids]) => ids.map(id => [id, name])));
const keysOf = site => site.id.split('::')[1].split(':')[1].split('#')[0].split(',').filter(Boolean);

test('cada llamador de saveSettingsOnly está clasificado y los de apariencia, avisos y sonidos guardan sin recalcular días pasados', () => {
  const unknown = sites.filter(site => !classOf.has(site.id)).map(site => `${site.id} (línea ${site.line})`);
  assert.deepEqual(unknown, [], 'llamador sin clasificar: decide si entra al cálculo de días pasados y añádelo a CLASSES');
  const missing = [...classOf.keys()].filter(id => !sites.some(site => site.id === id));
  assert.deepEqual(missing, [], 'clasificado pero ya no existe');
  const bad = sites.filter(site => classOf.get(site.id) === 'visual' && !site.keepsPastDays).map(site => site.id);
  assert.deepEqual(bad, [], 'ajuste visual que sigue recalculando días pasados');
  assert.equal(sites.filter(site => classOf.get(site.id) === 'visual').length, 37);
  const stillRecalculating = sites.filter(site => classOf.get(site.id) === 'sinCalculo' && !site.keepsPastDays).map(site => site.id);
  assert.deepEqual(stillRecalculating, [], 'ajuste que no entra al cálculo y aún recalcula días pasados');
  assert.equal(sites.filter(site => classOf.get(site.id) === 'sinCalculo').length, 16);
});

test('los llamadores que tocan horario, margen de adherencia, freelancer o ciclo de pago siguen recalculando', () => {
  for (const site of sites.filter(site => ['calculo', 'prudencia'].includes(classOf.get(site.id)))) {
    assert.equal(site.keepsPastDays, false, `${site.id} no debe llevar pastDays:false`);
  }
  for (const site of sites.filter(site => classOf.get(site.id) === 'calculo')) {
    assert.ok(keysOf(site).some(key => PAST_DAY_KEYS.includes(key)), `${site.id}: ya no toca ningún ajuste del cálculo; reclasifícalo`);
  }
});

test('ningún ajuste que guarda sin recalcular escribe una clave que entra al cálculo de días pasados', () => {
  for (const site of sites.filter(site => site.keepsPastDays)) {
    assert.deepEqual(keysOf(site).filter(key => PAST_DAY_KEYS.includes(key)), [], site.id);
  }
  // Un guardado sin envolver (save: saveSettingsOnly) pasaría el evento o nada y recalcularía: no debe quedar ninguno en js/.
  const raw = fs.readdirSync(new URL('../js', import.meta.url)).filter(name => name.endsWith('.js'))
    .filter(name => /save:\s*saveSettingsOnly\b/.test(fs.readFileSync(new URL(`../js/${name}`, import.meta.url), 'utf8')));
  assert.deepEqual(raw, []);
});
