import { ui, translateText, translateMarkup, displayLocale } from './i18n.js';
// app-main.js injects report helpers; app-context.js owns shared app state.
import { calls, settings, state, reportsMonthlyOffset } from './app-context.js';

let CYCLE_LENGTH_DAYS, RATE, callDateToDate, callsForDay, connectedMinutesForDay;
let convertedAmountText, cycleEarningsForOffset, dayAdherence, dayConfigFor, dayIsEffectivelyOff;
let dayShiftBounds, effectiveCycleGoal, effectiveDailyGoal, effectiveHistoryStartDate, escapeHtml;
let financeConvertedInline, financeConvertedNote, formatCallDayLabel, formatDuration, formatMinutes;
let getActiveDayKey, getCycleGoalOverride, iconHtml, importedCallStats, money, onReinforcementDayMetadataChanged, pad, previousCalendarDay;
let productiveMinutesForDay, saveSettingsOnly, todayCallDateKey, todayRange, weekDaysForOffset, weekSummaryForOffset;
let render, parseMoney, higherRateBonusForCalls;
// Sin caché (pruebas o contextos viejos) calcula cada día como siempre.
const computeWithoutCache = (dayKey, compute) => compute();
let reportsPastDayFacts = computeWithoutCache;
// Mientras corre un trozo del calentamiento en segundo plano (warmReportsMonthlyChart) lleva el reloj del trozo.
let reportsWarmUp = null;

export function configureReportsContext(context) {
  ({ CYCLE_LENGTH_DAYS, RATE, callDateToDate, callsForDay, connectedMinutesForDay, convertedAmountText,
    cycleEarningsForOffset, dayAdherence, dayConfigFor, dayIsEffectivelyOff, dayShiftBounds,
    effectiveCycleGoal, effectiveDailyGoal, effectiveHistoryStartDate, escapeHtml, financeConvertedInline,
    financeConvertedNote, formatCallDayLabel, formatDuration, formatMinutes, getActiveDayKey,
    getCycleGoalOverride, iconHtml, importedCallStats, money, onReinforcementDayMetadataChanged, pad, previousCalendarDay,
    productiveMinutesForDay, saveSettingsOnly, todayCallDateKey, todayRange, weekDaysForOffset,
    weekSummaryForOffset, render, parseMoney, higherRateBonusForCalls,
    reportsPastDayFacts = computeWithoutCache } = context);
}

function reportsDailySeries(days = 14) {
  const today = todayRange();
  const rows = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const dayKey = todayCallDateKey(d);
    const cfg = dayConfigFor(dayKey);
    const isOff = dayIsEffectivelyOff(dayKey);
    const dayCalls = callsForDay(dayKey);
    const bounds = dayShiftBounds(dayKey);
    const hasShift = !!bounds.start;
    const connected = hasShift ? connectedMinutesForDay(dayKey) : 0;
    const productive = productiveMinutesForDay(dayKey);
    const stats = importedCallStats(dayCalls, dayKey);
    const isFuture = d > today;
    const adherence = (!isOff && !isFuture) ? dayAdherence(dayKey) : null;
    rows.push({
      dayKey, date: d, isToday: dayKey === todayCallDateKey(), isOff, isFuture,
      hasShift, calls: dayCalls.length, connected, productive,
      earnings: stats.earnings, gapTotal: stats.gapTotal, callMin: stats.total,
      adherencePct: adherence ? adherence.scorePct : null,
    });
  }
  return rows;
}

export const REPORTS_MONTHLY_PAGE_SIZE = 6;

function reportsMonthlySeries(offset = 0, monthsCount = REPORTS_MONTHLY_PAGE_SIZE) {
  const today = todayRange();
  // Mismo corte que ya usa la vista anual del Calendario de productividad
  // (effectiveHistoryStartDate) — sin esto, un día pasado sin turno registrado y no marcado "libre"
  // cuenta como 0% de adherencia real, arrastrando a 0% cualquier mes anterior a que empezaras a
  // usar la app.
  const historyStart = effectiveHistoryStartDate();
  const historyStartRange = historyStart ? todayRange(historyStart) : null;
  const endMonthAnchor = new Date(today.getFullYear(), today.getMonth() + offset * monthsCount, 1);
  const months = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    months.push(new Date(endMonthAnchor.getFullYear(), endMonthAnchor.getMonth() - i, 1));
  }

  // En la página "Recientes" (offset 0), si el historial arrancó hace poco, los meses previos al
  // inicio quedaban filtrados sin reemplazo — la gráfica se veía con una sola barra pegada a la
  // izquierda y el resto vacío.
  if (offset === 0 && historyStartRange) {
    const startMonthKey = historyStartRange.getFullYear() * 12 + historyStartRange.getMonth();
    const validCount = months.filter(m => (m.getFullYear() * 12 + m.getMonth()) >= startMonthKey).length;
    const missing = monthsCount - validCount;
    if (missing > 0) {
      const lastMonth = months[months.length - 1];
      for (let i = 1; i <= missing; i++) {
        months.push(new Date(lastMonth.getFullYear(), lastMonth.getMonth() + i, 1));
      }
    }
  }

  return months
    .filter(monthDate => !historyStartRange || new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0) >= historyStartRange)
    .map(monthDate => {
    const year = monthDate.getFullYear();
    const month = monthDate.getMonth();
    const isCurrentMonth = year === today.getFullYear() && month === today.getMonth();
    const isFutureMonth = new Date(year, month, 1) > today;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const lastDay = isCurrentMonth ? today.getDate() : daysInMonth;

    let earnings = 0;
    let workedDays = 0;
    const adherencePcts = [];

    if (!isFutureMonth) {
      for (let day = 1; day <= lastDay; day++) {
        const d = new Date(year, month, day);
        if (d > today) break;
        if (historyStartRange && d < historyStartRange) continue;
        const dayKey = todayCallDateKey(d);
        // Los días pasados se calculan una vez y se reutilizan (ver reportsPastDayFacts en app-main).
        const facts = reportsPastDayFacts(dayKey, () => {
          const dayCalls = callsForDay(dayKey);
          const sorted = [...dayCalls].sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
          const dayEarnings = sorted.reduce((sum, call) => sum + parseMoney(call.pay), 0) + higherRateBonusForCalls(sorted);
          const isOff = dayIsEffectivelyOff(dayKey);
          const adherence = isOff ? null : dayAdherence(dayKey);
          return { earnings: dayEarnings, isOff, hasAdherence: !!adherence, adherencePct: adherence ? adherence.scorePct : null };
        }, reportsWarmUp);
        if (!facts) continue; // solo en el calentamiento: este día aún no toca calcularlo
        earnings += facts.earnings;
        if (!facts.isOff) {
          workedDays++;
          if (facts.hasAdherence) adherencePcts.push(facts.adherencePct);
        }
      }
    }

    const avgAdherencePct = adherencePcts.length
      ? Math.round(adherencePcts.reduce((a, b) => a + b, 0) / adherencePcts.length)
      : null;

    return {
      year, month, isCurrentMonth, isFutureMonth, workedDays, earnings,
      adherencePct: avgAdherencePct,
      shortLabel: new Intl.DateTimeFormat(displayLocale(), { month: 'short' }).format(monthDate),
      fullLabel: new Intl.DateTimeFormat(displayLocale(), { month: 'long', year: 'numeric' }).format(monthDate),
    };
  });
}

// Calcula en segundo plano los días pasados del gráfico de meses para que la primera visita a Reportes no los
// calcule en el clic. No dibuja nada. Un trozo se detiene al agotar su tiempo (siempre avanza al menos un día)
// y devuelve true cuando ya no falta ningún día (o no hay nada que calentar), false si aún faltan.
export function warmReportsMonthlyChart(warm) {
  if (reportsPastDayFacts === computeWithoutCache) return true;
  const disclosure = document.getElementById('rptMonthlyDetails');
  if (disclosure && !disclosure.open) return true;
  if (!document.getElementById('rptMonthlyChartSvg')) return true;
  reportsWarmUp = warm;
  try { reportsMonthlySeries(reportsMonthlyOffset, REPORTS_MONTHLY_PAGE_SIZE); } finally { reportsWarmUp = null; }
  return !warm.cut;
}

export function renderReportsMonthlyChart() {
  const disclosure = document.getElementById('rptMonthlyDetails');
  if (disclosure && !disclosure.open) return;
  const svg = document.getElementById('rptMonthlyChartSvg');
  const rangeLabel = document.getElementById('rptMonthlyRangeLabel');
  const nextBtn = document.getElementById('rptMonthlyNextBtn');
  const prevBtn = document.getElementById('rptMonthlyPrevBtn');
  if (!svg) return;

  const series = reportsMonthlySeries(reportsMonthlyOffset, REPORTS_MONTHLY_PAGE_SIZE);
  if (rangeLabel) {
    rangeLabel.textContent = !series.length
      ? translateText('Sin historial en este rango')
      : series.length === 1
        ? series[0].fullLabel
        : `${series[0].fullLabel} – ${series[series.length - 1].fullLabel}`;
  }
  if (nextBtn) nextBtn.disabled = reportsMonthlyOffset >= 0;
  if (prevBtn) {
    const historyStart = effectiveHistoryStartDate();
    if (historyStart) {
      const today = todayRange();
      const lastMonthKeyOfPrevPage = (today.getFullYear() * 12 + today.getMonth()) + (reportsMonthlyOffset - 1) * REPORTS_MONTHLY_PAGE_SIZE;
      const startMonthKey = historyStart.getFullYear() * 12 + historyStart.getMonth();
      prevBtn.disabled = lastMonthKeyOfPrevPage < startMonthKey;
    } else {
      prevBtn.disabled = false;
    }
  }
  const totalEl = document.getElementById('rptMonthlyTotal');
  const avgEl = document.getElementById('rptMonthlyAvg');
  const rowsEl = document.getElementById('rptMonthlyRows');
  if (!series.length) {
    svg.innerHTML = '';
    if (totalEl) totalEl.textContent = '—';
    if (avgEl) avgEl.textContent = '—';
    if (rowsEl) rowsEl.innerHTML = '';
    return;
  }

  // ViewBox = ancho real en px (sin estirar) para que el texto no se deforme; 600 si el SVG está
  // oculto.
  const w = Math.max(280, Math.round(svg.getBoundingClientRect().width) || 600);
  const h = 112;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  const padTop = 10, padBottom = 20, padSide = 4;
  const n = series.length;
  const slotW = (w - padSide * 2) / n;
  const barWidth = Math.max(4, Math.min(8, slotW * 0.3));
  const maxEarnings = Math.max(1, ...series.map(m => m.earnings));
  const plotH = h - padTop - padBottom;
  const centerX = (i) => padSide + i * slotW + slotW / 2;
  const baseY = h - padBottom;

  // Barras finas, sin montos ni porcentajes encima (los montos van en las filas de abajo).
  const barsHtml = series.map((m, i) => {
    const cx = centerX(i);
    const barH = (m.earnings / maxEarnings) * plotH;
    const opacity = m.isFutureMonth ? 0 : (m.isCurrentMonth ? 1 : .75);
    return ui`
      <rect x="${(cx - barWidth / 2).toFixed(1)}" y="${(baseY - barH).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="var(--rpt-blue)" opacity="${opacity}"/>
      <text x="${cx.toFixed(1)}" y="${h - 5}" text-anchor="middle" font-size="10" fill="var(--muted)">${escapeHtml(m.shortLabel)}</text>
    `;
  }).join('');

  const adherenceYFor = (pct) => padTop + (1 - pct / 100) * plotH;
  const points = series.map((m, i) => {
    if (m.adherencePct === null) return null;
    return { x: centerX(i), y: adherenceYFor(m.adherencePct), pct: m.adherencePct };
  });

  // La línea se corta en cualquier mes sin dato (null) en vez de saltarlo.
  const segments = [];
  let current = [];
  points.forEach(p => {
    if (p) { current.push(p); }
    else if (current.length) { segments.push(current); current = []; }
  });
  if (current.length) segments.push(current);

  const lineHtml = segments
    .filter(seg => seg.length > 1)
    .map(seg => ui`<polyline points="${seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}" fill="none" stroke="var(--rpt-purple)" stroke-opacity=".7" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="4 3"/>`)
    .join('');
  const dotsHtml = points.filter(Boolean).map(p => ui`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.5" fill="var(--rpt-purple)"/>`).join('');
  const baseHtml = `<line x1="0" y1="${baseY}" x2="${w}" y2="${baseY}" stroke="var(--line)" stroke-width="1"/>`;

  svg.innerHTML = `${baseHtml}${barsHtml}${lineHtml}${dotsHtml}`;

  // Cifras de arriba: ganancias del rango y adherencia promedio de los meses con dato.
  const shown = series.filter(m => !m.isFutureMonth);
  const total = shown.reduce((sum, m) => sum + m.earnings, 0);
  const pcts = shown.map(m => m.adherencePct).filter(v => v !== null);
  if (totalEl) totalEl.textContent = money(total);
  if (avgEl) avgEl.textContent = pcts.length ? `${Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length)}%` : '—';

  // Una fila por mes: barra fina, monto, su equivalente en moneda local y adherencia.
  if (rowsEl) {
    rowsEl.innerHTML = shown.map(m => {
      const share = Math.max(0, Math.min(100, (m.earnings / maxEarnings) * 100));
      const conv = m.earnings > 0 ? convertedAmountText(m.earnings) : '';
      return ui`<div class="mm-row${m.isCurrentMonth ? ' is-current' : ''}"><span>${escapeHtml(m.shortLabel)}</span><i class="mm-bar"><b style="width:${share.toFixed(1)}%"></b></i><span class="amt">${escapeHtml(money(m.earnings))}${conv ? ui`<em>${escapeHtml(conv)}</em>` : ''}</span><span class="pct">${m.adherencePct === null ? '—' : `${m.adherencePct}%`}</span></div>`;
    }).join('');
  }
}

function reportsKpiData(dayKey = getActiveDayKey()) {
  const base = callDateToDate(dayKey) || new Date();
  const prevKey = todayCallDateKey(previousCalendarDay(base));
  const dayCalls = callsForDay(dayKey);
  const prevCalls = callsForDay(prevKey);
  const previousHasData=prevCalls.length>0||!!dayShiftBounds(prevKey).start;
  const stats = importedCallStats(dayCalls, dayKey);
  const prevStats = importedCallStats(prevCalls, prevKey);
  const productive = productiveMinutesForDay(dayKey);
  const prevProductive = productiveMinutesForDay(prevKey);
  const adherence = dayAdherence(dayKey);
  const prevAdherence = dayAdherence(prevKey);
  return {
    productiveMin: productive,
    productiveDeltaMin: previousHasData?productive-prevProductive:null,
    adherencePct: adherence ? adherence.scorePct : null,
    adherenceDeltaPts: (adherence && prevAdherence) ? adherence.scorePct - prevAdherence.scorePct : null,
    callCount: dayCalls.length,
    callCountDelta: previousHasData?dayCalls.length-prevCalls.length:null,
    earnings: stats.earnings,
    earningsDelta: previousHasData?stats.earnings-prevStats.earnings:null,
  };
}

function reportsQualityOfTime(dayKey = getActiveDayKey()) {
  const dayCalls = callsForDay(dayKey);
  const stats = importedCallStats(dayCalls, dayKey);
  const connected = connectedMinutesForDay(dayKey);
  if (connected <= 0) return { callPct: 0, acwPct: 0, otherPct: 0, connected: 0 };
  const callPct = Math.min(100, (stats.total / connected) * 100);
  const acwPct = Math.min(100 - callPct, (stats.gapTotal / connected) * 100);
  const otherPct = Math.max(0, 100 - callPct - acwPct);
  return { callPct, acwPct, otherPct, connected };
}

function reportsAdherenceStats() {
  const end = todayRange();
  const series = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dayKey = todayCallDateKey(new Date(end.getFullYear(), end.getMonth(), end.getDate() - offset));
    if (dayIsEffectivelyOff(dayKey)) continue;
    const adherence = dayAdherence(dayKey);
    if (adherence) series.push({adherencePct: adherence.scorePct});
  }
  const today = dayAdherence(getActiveDayKey());
  if (!series.length) return { todayPct: today ? today.scorePct : null, bestPct: null, worstPct: null, avgPct: null };
  const pcts = series.map(r => r.adherencePct);
  return {
    todayPct: today ? today.scorePct : null,
    bestPct: Math.max(...pcts),
    worstPct: Math.min(...pcts),
    avgPct: Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length),
  };
}

function reportsCycleBreakdown() {
  const cycle = cycleEarningsForOffset(0);
  const goal = effectiveCycleGoal(0);
  const trabajo = cycle.earnings - (cycle.higherRateBonus || 0);
  return {
    amount: cycle.earnings,
    goal,
    pctOfGoal: goal > 0 ? Math.min(100, (cycle.earnings / goal) * 100) : 0,
    trabajo,
    higherRate: cycle.higherRateBonus || 0,
    isCustomGoal: getCycleGoalOverride(0) !== null,
  };
}

function reportsBestWorstDay() {
  const series = reportsDailySeries(7).filter(r => r.adherencePct !== null);
  if (series.length < 2) return { best: null, worst: null };
  const avg = series.reduce((a, r) => a + r.adherencePct, 0) / series.length;
  const sorted = [...series].sort((a, b) => b.adherencePct - a.adherencePct);
  const pctVsAvg = (r) => avg > 0 ? Math.round(((r.adherencePct - avg) / avg) * 100) : 0;
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  return {
    best: { dayKey: best.dayKey, adherencePct: best.adherencePct, calls: best.calls, vsAvgPct: pctVsAvg(best) },
    worst: { dayKey: worst.dayKey, adherencePct: worst.adherencePct, calls: worst.calls, vsAvgPct: pctVsAvg(worst) },
  };
}

function reportsTrends() {
  const cur = weekSummaryForOffset(0).totals;
  const prev = weekSummaryForOffset(-1).totals;
  const pctChange = (curVal, prevVal) => {
    if (!Number.isFinite(prevVal) || prevVal === 0) return curVal > 0 ? null : 0;
    return Math.round(((curVal - prevVal) / prevVal) * 100);
  };
  const acwForWeek = (offset) => weekDaysForOffset(offset).reduce((a, d) => {
    const dayKey = todayCallDateKey(d);
    return a + importedCallStats(callsForDay(dayKey), dayKey).gapTotal;
  }, 0);
  return {
    productivePct: pctChange(cur.productive, prev.productive),
    adherencePct: pctChange(cur.avgAdherence, prev.avgAdherence),
    earningsPct: pctChange(cur.earnings, prev.earnings),
    callsPct: pctChange(cur.calls, prev.calls),
    acwPct: pctChange(acwForWeek(0), acwForWeek(-1)),
  };
}

export function dayComplianceStatus(dayKey) {
  if (dayIsEffectivelyOff(dayKey)) return 'off';
  const isToday = dayKey === todayCallDateKey();
  // Modo freelancer: sin horario no hay Adherencia; el día cumple si alcanzas la meta productiva.
  const freelancer = settings.freelancer;
  if (freelancer?.enabled === true && !(freelancer.since && callDateToDate(freelancer.since) > callDateToDate(dayKey))) {
    const productive = productiveMinutesForDay(dayKey), dailyGoalMin = effectiveDailyGoal(dayKey).min;
    if (!productive && !dayShiftBounds(dayKey).start) return isToday ? 'pending' : 'off';
    if (dailyGoalMin <= 0 || productive >= dailyGoalMin - 0.5) return 'compliant';
    return isToday ? 'pending' : 'failed';
  }
  const adherence = dayAdherence(dayKey);
  if (!adherence) return isToday ? 'pending' : 'off';
  const goalPct = Number(settings.adherenceGoalPct) || 95;
  const goalMin = effectiveDailyGoal(dayKey).min;
  const meetsAdherence = adherence.scorePct >= goalPct;
  const meetsProductivity = goalMin <= 0 || productiveMinutesForDay(dayKey) >= goalMin - 0.5;
  return (meetsAdherence && meetsProductivity) ? 'compliant' : 'failed';
}

export function computeComplianceStreak() {
  const skipOff = settings.streakSkipOffDays !== false;
  let streak = 0;
  let cursor = todayRange();
  for (let i = 0; i < 400; i++) {
    const dayKey = todayCallDateKey(cursor);
    const status = dayComplianceStatus(dayKey);
    if (status === 'pending') { cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1); continue; }
    if (status === 'off') {
      if (skipOff) { cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1); continue; }
      break;
    }
    if (status === 'compliant') { streak++; cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1); continue; }
    break;
  }
  return { days: streak };
}

function reportsCallsByHour(days = 14) {
  const today = todayRange();
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1));
  const now = new Date();
  const buckets = new Array(24).fill(0);
  // Descarta por texto (ISO UTC) lo que está claramente fuera de [since, now] (margen por la zona horaria) antes de crear fechas.
  const lo = new Date(since.getTime() - 864e5).toISOString(), hi = new Date(now.getTime() + 2 * 864e5).toISOString();
  calls.forEach(c => {
    const iso = c.startISO;
    if (typeof iso === 'string' && iso.charCodeAt(4) === 45 && (iso < lo || iso > hi)) return;
    const d = new Date(iso);
    if (d < since || d > now) return;
    buckets[d.getHours()]++;
  });
  return buckets;
}

function reportsWeekBillableDropped(offset = 0) {
  let billable = 0, dropped = 0, total = 0;
  weekDaysForOffset(offset).forEach(d => {
    callsForDay(todayCallDateKey(d)).forEach(c => {
      total++;
      if (String(c.billable).toLowerCase() === 'yes') billable++;
      if (String(c.dropped).toLowerCase() === 'yes') dropped++;
    });
  });
  return {
    billablePct: total > 0 ? Math.round((billable / total) * 100) : null,
    droppedPct: total > 0 ? Math.round((dropped / total) * 100) : null,
    total,
  };
}

export function cycleGoalPace() {
  const cycle = cycleEarningsForOffset(0);
  const goal = effectiveCycleGoal(0);
  const remainingUsd = Math.max(0, goal - cycle.earnings);
  const today = todayRange();
  const end = todayRange(cycle.end);
  let workDaysLeft = 0;
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let guard = 0;
  while (cursor <= end && guard++ < CYCLE_LENGTH_DAYS + 2) {
    if (!dayIsEffectivelyOff(todayCallDateKey(cursor))) workDaysLeft++;
    cursor.setDate(cursor.getDate() + 1);
  }
  const rate = Number(settings.rate) > 0 ? Number(settings.rate) : RATE;
  const perDayUsd = workDaysLeft > 0 ? remainingUsd / workDaysLeft : null;
  return {
    remainingUsd,
    workDaysLeft,
    perDayUsd,
    perDayHours: (perDayUsd !== null && rate > 0) ? perDayUsd / rate / 60 : null,
    met: remainingUsd <= 0.004,
  };
}

export function reportsCycleProjection() {
  const cycle = cycleEarningsForOffset(0);
  const today = todayRange();
  const daysElapsed = Math.min(CYCLE_LENGTH_DAYS, Math.max(1, Math.round((today.getTime() - cycle.start.getTime()) / 86400000) + 1));
  return cycleProjectionFromCalendarDays(cycle.earnings,daysElapsed,CYCLE_LENGTH_DAYS);
}

export function cycleProjectionFromCalendarDays(earnings,elapsed,length=14) {
  const daysElapsed=Math.min(length,Math.max(1,elapsed)),dailyAvg=earnings/daysElapsed;
  return {
    projected: dailyAvg * length,
    dailyAvg,
    daysElapsed,
    daysRemaining: Math.max(0,length-daysElapsed),
  };
}

export function reportDayAssessment({isOff,hasShift,callCount,productiveMin,goalMin}) {
  return {kind:isOff?'off':!hasShift&&!callCount?'nodata':productiveMin>=goalMin?'met':'progress',remainingMin:Math.max(0,goalMin-productiveMin)};
}

function updateStreakSkipOffSetting(checked) {
  const owner = settings, previous = settings.streakSkipOffDays, hadPrevious = Object.hasOwn(settings, 'streakSkipOffDays');
  settings.streakSkipOffDays = !!checked;
  if (saveSettingsOnly({ pastDays: false }) === false) {
    if (settings === owner) {
      if (hadPrevious) owner.streakSkipOffDays = previous;
      else delete owner.streakSkipOffDays;
    }
    render(); return false;
  }
  onReinforcementDayMetadataChanged(todayCallDateKey());
  render();
}

function trendChipHtml(label, pct, opts = {}) {
  const invertGood = !!opts.invertGood; // ACW: bajar es bueno, subir es malo.
  if (pct === null) return ui`<div class="rpt-trend-chip"><span class="flat">${iconHtml('circle')}</span> ${escapeHtml(label)} sin datos</div>`;
  if (pct === 0) return ui`<div class="rpt-trend-chip"><span class="flat">→</span> ${escapeHtml(label)} estable</div>`;
  const isUp = pct > 0;
  const isGood = invertGood ? !isUp : isUp;
  const arrow = isUp ? '↑' : '↓';
  return ui`<div class="rpt-trend-chip"><span class="${isGood ? 'up' : 'down'}">${arrow}</span> ${escapeHtml(label)} ${isUp ? '+' : ''}${pct}%</div>`;
}

function statChipHtml(label, valueText, tone = 'flat') {
  return ui`<div class="rpt-trend-chip"><span class="${tone}">●</span> ${escapeHtml(label)} ${escapeHtml(valueText)}</div>`;
}

// Pestañas de Reportes: Hoy | Ciclo | Semana | Meses | Detalle. Solo muestran u ocultan paneles que ya existen
// (los ids de adentro no cambian); la pestaña elegida se recuerda en settings.reportsTab.
export const REPORTS_TABS = ['hoy', 'ciclo', 'semana', 'meses', 'detalle'];

export function reportsActiveTab() {
  return REPORTS_TABS.includes(settings.reportsTab) ? settings.reportsTab : 'hoy';
}

export function applyReportsTab() {
  if (typeof document.querySelectorAll !== 'function') return;
  const active = reportsActiveTab();
  document.querySelectorAll('#pageReports .rpt-tab-panel').forEach(panel => {
    panel.hidden = panel.getAttribute('data-rpt-tab') !== active;
  });
  document.querySelectorAll('#rptTabs [data-rpt-tab-btn]').forEach(btn => {
    const on = btn.getAttribute('data-rpt-tab-btn') === active;
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
}

export function setReportsTab(tab, { focus = false } = {}) {
  if (!REPORTS_TABS.includes(tab)) return;
  if (settings.reportsTab !== tab) {
    settings.reportsTab = tab;
    saveSettingsOnly({ pastDays: false });
  }
  applyReportsTab();
  if (tab === 'meses') renderReportsMonthlyChart();
  if (focus) document.querySelector(`#rptTabs [data-rpt-tab-btn="${tab}"]`)?.focus();
}

export function wireReportsTabs() {
  const bar = document.getElementById('rptTabs');
  if (!bar) return;
  bar.addEventListener('click', event => {
    const btn = event.target.closest('[data-rpt-tab-btn]');
    if (btn) setReportsTab(btn.getAttribute('data-rpt-tab-btn'));
  });
  const page = document.getElementById('pageReports');
  if (page) page.addEventListener('click', event => {
    const helpBtn = event.target.closest('.rpt-help-btn');
    if (helpBtn) {
      const open = helpBtn.getAttribute('aria-expanded') !== 'true';
      helpBtn.setAttribute('aria-expanded', String(open));
      const panel = document.getElementById(helpBtn.getAttribute('aria-controls') || '');
      if (panel) panel.hidden = !open;
      return;
    }
    const go = event.target.closest('[data-rpt-go]');
    if (!go) return;
    setReportsTab(go.getAttribute('data-rpt-go'));
    const target = document.getElementById(go.getAttribute('data-rpt-open') || '');
    if (!target) return;
    if (target.tagName === 'DETAILS') target.open = true;
    else { const help = document.getElementById(`${target.id}Btn`); if (help && help.getAttribute('aria-expanded') !== 'true') help.click(); }
    target.scrollIntoView({ block: 'nearest' });
  });
  bar.addEventListener('keydown', event => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const edge = event.key === 'Home' ? 0 : event.key === 'End' ? REPORTS_TABS.length - 1 : null;
    if (!step && edge === null) return;
    event.preventDefault();
    const next = edge !== null ? edge : (REPORTS_TABS.indexOf(reportsActiveTab()) + step + REPORTS_TABS.length) % REPORTS_TABS.length;
    setReportsTab(REPORTS_TABS[next], { focus: true });
  });
  applyReportsTab();
}

export function renderReportsDashboard() {
  const dashboard = document.getElementById('rptDashboard');
  if (!dashboard) return;
  const dayKey = getActiveDayKey();

  const datePill = document.getElementById('rptDatePill');
  if (datePill) datePill.innerHTML = `${iconHtml('calendar')} ${escapeHtml(dayKey === todayCallDateKey() ? translateText('Hoy, ') : '')}${escapeHtml(formatCallDayLabel(dayKey))}`;

  // Cada cabecera de sección tiene su propio id (en vez de depender del orden de aparición de
  // `.rpt-section-title` en el DOM) — más robusto ante reordenamientos futuros de esta página.
  const setSecTitle = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  setSecTitle('rptSecGoals', dayKey===todayCallDateKey()?ui`${iconHtml('target')} Hoy: objetivos y progreso`:ui`${iconHtml('target')} Día seleccionado: objetivos y progreso`);
  setSecTitle('rptSecChart', ui`Productividad — últimos 14 días`);
  setSecTitle('rptSecHours', ui`${iconHtml('phone')} Llamadas por hora del día`);
  setSecTitle('rptSecQuality', ui`${iconHtml('zap')} Calidad y adherencia`);
  setSecTitle('rptSecCycle', ui`${iconHtml('flag')} Ganancias del ciclo`);

  // Fusión de los 4 KPI cards (Productivo/ Adherencia/Llamadas/Ganancias, comparados contra ayer)
  // con las 3 tarjetas de "Objetivos del día" (comparadas contra tu meta)
  const kpi = reportsKpiData(dayKey);
  const day=reportDayAssessment({isOff:dayIsEffectivelyOff(dayKey),hasShift:!!dayShiftBounds(dayKey).start,callCount:kpi.callCount,productiveMin:kpi.productiveMin,goalMin:effectiveDailyGoal(dayKey).min});
  const inventedAdherence=day.kind==='nodata'&&kpi.adherencePct!==null;
  const adherenceShown=inventedAdherence?null:kpi.adherencePct;
  const notEvaluated=day.kind==='nodata'?translateText('Sin registros: meta sin evaluar'):day.kind==='off'?translateText('Día libre: meta sin evaluar'):null;
  const conclusion=document.getElementById('rptDayConclusion');
  if(conclusion){
    conclusion.hidden = !!notEvaluated;
    const text=day.kind==='nodata'?translateText('Sin actividad registrada para este día. No se considera una meta incumplida.')
      :day.kind==='off'?translateText('Día libre. La actividad registrada se conserva sin juzgar la meta del día.')
      :day.kind==='met'?translateText('Tu meta de productividad está alcanzada.')
      :ui`Faltan ${formatMinutes(day.remainingMin)} min productivos para la meta de este día.`;
    conclusion.innerHTML=`<span class="rpt-conclusion-icon" aria-hidden="true">${iconHtml(day.kind==='met'?'checkCircle':day.kind==='nodata'?'info':'target')}</span><div><strong>${escapeHtml(translateText('Tu día de un vistazo'))}</strong><p>${escapeHtml(text)}</p></div>`;
  }
  const goalsGrid = document.getElementById('rptGoalsGrid');
  if (goalsGrid) {
    const dayGoalForReports = effectiveDailyGoal(dayKey);
    const goalMin = dayGoalForReports.min;
    const goalUsd = dayGoalForReports.usd;
    const goalAdherence = Number(settings.adherenceGoalPct || 95);
    const adherenceHistory = reportsAdherenceStats();
    const commonComparison = [kpi.productiveDeltaMin, kpi.adherenceDeltaPts, kpi.earningsDelta].every(value => value === null || !Number.isFinite(value));
    const status = document.getElementById('rptGoalsStatus');
    if (status) { status.textContent = day.kind === 'off' ? translateText('Día libre: metas sin evaluar. Tu actividad registrada se conserva.') : notEvaluated || ''; status.hidden = !notEvaluated; }
    const comparison = document.getElementById('rptGoalsComparison');
    if (comparison) { comparison.textContent = commonComparison ? translateText('Sin comparación disponible con ayer') : ''; comparison.hidden = !commonComparison; }
    const history = document.getElementById('rptAdherenceHistoryContent');
    if (history) history.innerHTML = ui`<span class="rpt-history-label">Adherencia</span><div class="rpt-history-stats"><span>Mejor <strong>${adherenceHistory.bestPct === null ? '—' : adherenceHistory.bestPct + '%'}</strong></span><span>Peor <strong>${adherenceHistory.worstPct === null ? '—' : adherenceHistory.worstPct + '%'}</strong></span><span>Promedio <strong>${adherenceHistory.avgPct === null ? '—' : adherenceHistory.avgPct + '%'}</strong></span></div>`;
    const productivePct = goalMin > 0 ? Math.min(100, (kpi.productiveMin / goalMin) * 100) : 0;
    const earningsPct = goalUsd > 0 ? Math.min(100, (kpi.earnings / goalUsd) * 100) : 0;
    const adherencePct = adherenceShown === null ? 0 : Math.min(100, (adherenceShown / goalAdherence) * 100);
    const deltaLine = (val, unit) => {
      if (val === null || !Number.isFinite(val)) return commonComparison ? '' : ui`<div class="rpt-goal-delta flat">Sin comparación disponible con ayer</div>`;
      if (val === 0) return ui`<div class="rpt-goal-delta flat">Sin cambio vs ayer</div>`;
      const up = val > 0;
      const text = unit === '$' ? `${money(Math.abs(val))}${financeConvertedInline(Math.abs(val))}` : `${Math.abs(val)}${unit}`;
      return ui`<div class="rpt-goal-delta ${up ? 'up' : 'down'}">${up ? '↑' : '↓'} ${text} vs ayer</div>`;
    };
    goalsGrid.innerHTML = ui`
      <div class="rpt-goal-card gh-goal-card" style="margin-top:0;">
        <div class="gh-goal-top"><span>Productividad</span><b>${formatMinutes(kpi.productiveMin)} <span>/ ${formatMinutes(goalMin)} min</span></b></div>
        <div class="rpt-goal-bar blue"><div style="width:${productivePct}%;"></div></div>
        <div class="gh-goal-foot">${notEvaluated ? '' : (kpi.productiveMin >= goalMin ? translateText('¡Meta alcanzada!') : ui`Faltan ${formatMinutes(Math.max(0, goalMin - kpi.productiveMin))} min`)}</div>
        ${deltaLine(kpi.productiveDeltaMin, ' min')}
      </div>
      <div class="rpt-goal-card gh-goal-card" style="margin-top:0;">
        <div class="gh-goal-top"><span>Adherencia</span><b>${adherenceShown === null ? '—' : adherenceShown} <span>/ ${goalAdherence}%</span></b></div>
        <div class="rpt-goal-bar good"><div style="width:${adherencePct}%;"></div></div>
        <div class="gh-goal-foot">${notEvaluated ? '' : (kpi.adherencePct===null?translateText('Sin adherencia calculable para esta fecha'):kpi.adherencePct >= goalAdherence ? translateText('¡Meta alcanzada!') : ui`Faltan ${Math.max(0, goalAdherence - kpi.adherencePct)}%`)}</div>
        ${inventedAdherence && Number.isFinite(kpi.adherenceDeltaPts) ? '' : deltaLine(kpi.adherenceDeltaPts, '%')}
      </div>
      <div class="rpt-goal-card gh-goal-card" style="margin-top:0;">
        <div class="gh-goal-top"><span>Ganancias</span><b>${money(kpi.earnings)} <span>/ ${money(goalUsd)}</span></b></div>
        <div class="rpt-goal-bar purple"><div style="width:${earningsPct}%;"></div></div>
        ${convertedAmountText(goalUsd) ? ui`<div class="fin-row-converted">${escapeHtml(convertedAmountText(kpi.earnings))} / ${escapeHtml(convertedAmountText(goalUsd))}</div>` : ''}
        <div class="gh-goal-foot">${notEvaluated ? '' : (kpi.earnings >= goalUsd ? translateText('¡Meta alcanzada!') : ui`Faltan ${money(Math.max(0, goalUsd - kpi.earnings))}${financeConvertedInline(Math.max(0, goalUsd - kpi.earnings))}`)}</div>
        ${deltaLine(kpi.earningsDelta, '$')}
      </div>
    `;
  }

  // Gráfica de 14 días (productivo real vs meta diaria constante). La línea y el área van en el svg;
  // los puntos y las letras son HTML con porcentajes para que no se deformen al cambiar el ancho.
  const chartSvg = document.getElementById('rptChartSvg');
  if (chartSvg) {
    const end = todayRange();
    const series = Array.from({length:14}, (_, index) => {
      const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 13 + index);
      return {productive:productiveMinutesForDay(todayCallDateKey(date)), label:String(date.getDate())};
    });
    const goalMin = Number(settings.productiveGoalMin || 0);
    const peak = Math.max(goalMin, ...series.map(r => r.productive), 1);
    const step = peak <= 400 ? 100 : peak <= 800 ? 200 : 400;
    const maxVal = Math.max(step, Math.ceil(peak / step) * step);
    const w = 600, h = 200;
    const xPct = i => (series.length > 1 ? (i / (series.length - 1)) * 100 : 50);
    const yPct = val => 100 - (Math.min(val, maxVal) / maxVal) * 100;
    const xFor = i => Math.round(xPct(i) * w) / 100;
    const yFor = val => Math.round(yPct(val) * h) / 100;
    const points = series.map((r, i) => `${xFor(i)},${yFor(r.productive)}`).join(' ');
    const area = `0,${h} ${points} ${w},${h}`;
    const goalY = yFor(goalMin);
    const ticks = Array.from({length:Math.floor(maxVal / step) + 1}, (_, i) => i * step);
    chartSvg.innerHTML = ui`
      ${ticks.map(v => `<line x1="0" y1="${yFor(v)}" x2="${w}" y2="${yFor(v)}" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join('')}
      <polygon points="${area}" fill="var(--rpt-blue)" fill-opacity=".12"/>
      <polyline points="0,${goalY} ${w},${goalY}" fill="none" stroke="var(--teal)" stroke-width="2" stroke-dasharray="6 5" vector-effect="non-scaling-stroke"/>
      <polyline points="${points}" fill="none" stroke="var(--rpt-blue)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    `;
    const yAxis = document.getElementById('rptChartYAxis');
    if (yAxis) yAxis.innerHTML = ticks.map(v => `<span style="top:${yPct(v)}%">${v}</span>`).join('');
    const dots = document.getElementById('rptChartDots');
    if (dots) dots.innerHTML = series.map((r, i) => `<i style="left:${xPct(i)}%;top:${yPct(r.productive)}%"></i>`).join('');
    const xAxis = document.getElementById('rptChartXAxis');
    if (xAxis) xAxis.innerHTML = series.map((r, i) => `<span style="left:${xPct(i)}%">${r.label}</span>`).join('');
    const chartSub = document.getElementById('rptChartSub');
    if (chartSub) chartSub.innerHTML = ui`Minutos de trabajo contra tu meta de ${goalMin} min`;
  }

  setSecTitle('rptSecMonthly', ui`${iconHtml('chart')} Ganancias y adherencia por mes`);
  renderReportsMonthlyChart();

  const hourBars = document.getElementById('rptHourBars');
  if (hourBars) {
    const buckets = reportsCallsByHour(14);
    const maxVal = Math.max(1, ...buckets);
    hourBars.innerHTML = buckets.map((count, hour) => {
      const pct = count > 0 ? Math.max(6, Math.round((count / maxVal) * 100)) : 0;
      const label = hour % 3 === 0 ? `${hour}h` : '';
      return ui`<div class="rpt-hour-col" title="${hour}:00 – ${count} llamada(s) en 14 días"><div class="rpt-hour-bar" style="height:${pct}%;"></div><span class="rpt-hour-label">${label}</span></div>`;
    }).join('');
  }

  // Tri-grid: Actividad de hoy / Calidad del tiempo (dona) / Adherencia (arco)
  const triGrid = document.getElementById('rptTriGrid');
  const qualityDetails = document.getElementById('rptQualityDetails');
  const qualityVisible = !qualityDetails || qualityDetails.open;
  if (triGrid && qualityVisible) {
    const stats = importedCallStats(callsForDay(dayKey), dayKey);
    const prevKey = todayCallDateKey(previousCalendarDay(callDateToDate(dayKey) || new Date()));
    const prevStats = importedCallStats(callsForDay(prevKey), prevKey);
    const connectedMin = connectedMinutesForDay(dayKey);
    const prevConnectedMin = connectedMinutesForDay(prevKey);
    const deltaChip = (val, unit) => {
      if (!val) return '';
      const up = val > 0;
      return ui`<span class="rpt-act-delta ${up ? 'up' : 'down'}">${up ? '+' : ''}${unit === 'min' ? formatMinutes(val) : val}${unit === 'min' ? 'm' : ''}</span>`;
    };
    const q = reportsQualityOfTime(dayKey);
    // Dona: 3 arcos apilados sobre la circunferencia (r=48, circunf.≈301.6)
    const R = 48, CIRC = 2 * Math.PI * R;
    const callLen = (q.callPct / 100) * CIRC;
    const acwLen = (q.acwPct / 100) * CIRC;
    const otherLen = (q.otherPct / 100) * CIRC;
    triGrid.innerHTML = ui`
      <div class="rpt-mini-card">
        <div class="rpt-mini-title">ACTIVIDAD DE HOY</div>
        <div class="rpt-act-row"><span class="rpt-act-left">${iconHtml('phone')} Llamadas</span><span class="rpt-act-val">${stats.billable + stats.dropped >= 0 ? callsForDay(dayKey).length : 0}${deltaChip(callsForDay(dayKey).length - callsForDay(prevKey).length, '')}</span></div>
        <div class="rpt-act-row"><span class="rpt-act-left">${iconHtml('timer')} Tiempo conectado</span><span class="rpt-act-val">${formatDuration(connectedMin * 60000)}${deltaChip(Math.round(connectedMin - prevConnectedMin), 'min')}</span></div>
        <div class="rpt-act-row"><span class="rpt-act-left">${iconHtml('coffee')} Break</span><span class="rpt-act-val">${formatDuration(stats.breakGapTotal * 60000)}${deltaChip(Math.round(stats.breakGapTotal - prevStats.breakGapTotal), 'min')}</span></div>
        <div class="rpt-act-row"><span class="rpt-act-left">${iconHtml('utensils')} Lunch</span><span class="rpt-act-val">${formatDuration(stats.lunchGapTotal * 60000)}</span></div>
      </div>
      <div class="rpt-mini-card">
        <div class="rpt-mini-title">CALIDAD DEL TIEMPO</div>
        <div class="rpt-donut-wrap">
          <svg width="120" height="120" viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="${R}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="14"/>
            ${connectedMin > 0 ? ui`
            <circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--rpt-blue)" stroke-width="14" stroke-dasharray="${callLen} ${CIRC - callLen}" stroke-dashoffset="0" transform="rotate(-90 60 60)"/>
            <circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--rpt-purple)" stroke-width="14" stroke-dasharray="${acwLen} ${CIRC - acwLen}" stroke-dashoffset="${-callLen}" transform="rotate(-90 60 60)"/>
            <circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--pink)" stroke-width="14" stroke-dasharray="${otherLen} ${CIRC - otherLen}" stroke-dashoffset="${-(callLen + acwLen)}" transform="rotate(-90 60 60)"/>
            ` : ''}
            <text x="60" y="66" text-anchor="middle" font-size="20" font-weight="800" fill="var(--text)">${connectedMin > 0 ? Math.round(q.callPct + q.acwPct) + '%' : '—'}</text>
          </svg>
          <div class="rpt-donut-legend">
            <span><i style="background:var(--rpt-blue);"></i> Llamadas ${Math.round(q.callPct)}%</span>
            <span><i style="background:var(--rpt-purple);"></i> ACW ${Math.round(q.acwPct)}%</span>
            <span><i style="background:var(--pink);"></i> Improductivo ${Math.round(q.otherPct)}%</span>
          </div>
        </div>
      </div>
    `;
  }

  const cycleGrid = document.getElementById('rptCycleGrid');
  if (cycleGrid) {
    const c = reportsCycleBreakdown();
    const proj = reportsCycleProjection();
    const pace = cycleGoalPace();
    const projDelta = proj.projected - c.goal;
    const projHelpOpen = cycleGrid.querySelector('#rptProjectionHowBtn')?.getAttribute('aria-expanded') === 'true';
    const projHelpLabel = escapeHtml(translateText('Cómo se calcula la proyección'));
    const projHelp = {
      button: `<button type="button" class="rpt-help-btn" id="rptProjectionHowBtn" aria-controls="rptProjectionHow" aria-expanded="${projHelpOpen}" aria-label="${projHelpLabel}" title="${projHelpLabel}">?</button>`,
      panel: `<p class="rpt-help-text" id="rptProjectionHow"${projHelpOpen ? '' : ' hidden=""'}>${ui`Promedio diario (con libres y hoy) × ${CYCLE_LENGTH_DAYS} días. No es un pago asegurado.`}</p>`,
    };
    const streak = computeComplianceStreak();
    const skipOff = settings.streakSkipOffDays !== false;
    const paceText = pace.met
      ? translateText('Meta alcanzada')
      : pace.workDaysLeft === 0
        ? translateText('Sin días laborales')
        : ui`~${pace.perDayHours.toFixed(1)} h/día`;
    cycleGrid.innerHTML = ui`
      <div class="rpt-mini-card rpt-cycle-card">
        <div class="rpt-cycle-top"><span class="rpt-mini-title">Ganado hasta ahora</span><strong class="rpt-cycle-percent">${Math.round(c.pctOfGoal)}%</strong></div>
        <div class="rpt-cycle-amt">${money(c.amount)}</div>
        ${financeConvertedNote(c.amount)}
        <div class="rpt-cycle-progress" role="progressbar" aria-label="Meta del ciclo" aria-valuenow="${Math.round(c.pctOfGoal)}" aria-valuemin="0" aria-valuemax="100"><div style="width:${Math.min(100, Math.max(0,c.pctOfGoal))}%;"></div></div>
        <div class="rpt-cycle-goal"><span>Meta ${money(c.goal)}${financeConvertedInline(c.goal)}</span><button class="tbl-icon-btn" type="button" data-edit-card="cycle-goal" aria-label="Editar meta del ciclo">${iconHtml('edit')} <span>Editar meta</span></button></div>
        <div class="gh-goal-foot">${c.isCustomGoal ? translateText('Meta personalizada') : translateText('Sugerida automáticamente')}</div>
        <div class="rpt-mini-stats" style="margin-top:10px;">
          <div>Trabajo<b>${money(c.trabajo)}</b>${financeConvertedNote(c.trabajo)}</div>
          <div>Higher Rate<b>${money(c.higherRate)}</b>${financeConvertedNote(c.higherRate)}</div>
        </div>
      </div>
      <div class="rpt-mini-card polished-forecast">
        <div class="rpt-mini-title"><span>PROYECCIÓN DEL CICLO</span>${projHelp.button}</div>
        ${projHelp.panel}
        <div class="polished-hero"><span class="polished-eyebrow">Estimación</span><strong class="polished-amount">${money(proj.projected)}</strong>${financeConvertedInline(proj.projected)}</div>
        <div class="polished-pace"><span class="polished-eyebrow">Para llegar a tu meta</span><strong>${escapeHtml(paceText)}</strong>${!pace.met&&pace.workDaysLeft>0?ui`<span class="polished-amount">${money(pace.perDayUsd)}</span>${financeConvertedInline(pace.perDayUsd)}<p>${pace.workDaysLeft} ${pace.workDaysLeft === 1 ? translateText('día laboral') : translateText('días laborales')}</p>`:pace.met?ui`<p>Todo lo que ganes de aquí en adelante es extra</p>`:ui`<p>No quedan días laborales en el ciclo.</p>`}</div>
        <div class="polished-pace"><span>Falta para la meta</span><strong>${money(pace.remainingUsd)}</strong>${financeConvertedInline(pace.remainingUsd)}</div>
        <div class="polished-extra"><div><b>Día ${proj.daysElapsed} de ${CYCLE_LENGTH_DAYS}</b><span>${proj.daysRemaining} días restantes</span></div><div><b>${money(proj.dailyAvg)} por día</b>${financeConvertedInline(proj.dailyAvg)}</div><div><b>${projDelta >= 0 ? '+' : ''}${money(projDelta)} vs meta</b>${financeConvertedInline(projDelta)}</div></div>
      </div>
      <div class="rpt-mini-card rpt-streak-card">
        <div class="rpt-mini-title">${iconHtml('flame')} RACHA DE CUMPLIMIENTO</div>
        <div class="rpt-streak-main">
          <span class="rpt-streak-icon">${iconHtml('flame')}</span>
          <div>
            <div class="rpt-streak-num">${streak.days} ${streak.days === 1 ? translateText('día') : translateText('días')}</div>
            <div class="rpt-streak-sub">Cumpliendo tu meta de Adherencia y Productividad, seguidos</div>
          </div>
        </div>
        <label class="sched-checkbox-row rpt-streak-toggle">
          <input type="checkbox" id="streakSkipOffToggle" ${skipOff ? 'checked' : ''}/>
          Un día libre/sin turno no corta la racha (se salta)
        </label>
      </div>
    `;
    const streakToggle = document.getElementById('streakSkipOffToggle');
    if (streakToggle) streakToggle.addEventListener('change', (e) => updateStreakSkipOffSetting(e.target.checked));
  }


  // Pestaña Hoy: 4 tarjetas y "Tu ciclo". Usan los mismos números que las secciones de arriba y de abajo.
  const kpisEl = document.getElementById('rptKpis');
  if (kpisEl) {
    const dayGoal = effectiveDailyGoal(dayKey);
    const goalMin = dayGoal.min, goalUsd = dayGoal.usd;
    const goalAdherence = Number(settings.adherenceGoalPct || 95);
    const cyc = reportsCycleBreakdown();
    const proj = reportsCycleProjection();
    const legacyGrid = document.getElementById('rptGoalsGrid');
    const legacyCards = legacyGrid && typeof legacyGrid.querySelectorAll === 'function' ? [...legacyGrid.querySelectorAll('.rpt-goal-card')] : [];
    const legacy = (i, sel) => ((legacyCards[i] && legacyCards[i].querySelector(sel)) || {}).textContent?.trim() || '';
    const statusEl = document.getElementById('rptGoalsStatus');
    const statusText = statusEl && !statusEl.hidden ? (statusEl.textContent || '').trim() : '';
    const withDelta = (parts, i) => parts.concat(legacy(i, '.rpt-goal-delta')).filter(Boolean).join(' · ');
    const prodState = day.kind === 'nodata' ? translateText('sin registros') : day.kind === 'off' ? translateText('día libre') : legacy(0, '.gh-goal-foot');
    const prodHelp = withDelta([day.kind === 'nodata' || day.kind === 'off' ? prodState : ''], 0);
    const adhHelp = withDelta([statusText], 1);
    const earnHead = legacy(2, '.fin-row-converted').split(' / ')[0];
    const earnFoot = statusText ? '' : legacy(2, '.gh-goal-foot');
    const earnHelp = earnFoot ? [[earnHead, earnFoot].join(' · '), legacy(2, '.rpt-goal-delta')] : withDelta([earnHead], 2);
    const helpHtml = (help) => (Array.isArray(help) ? help : [help]).filter(Boolean).map(escapeHtml).join('<br>');
    const pct = (v, g) => g > 0 ? Math.min(100, Math.max(0, (v / g) * 100)) : 0;
    const icons = {
      clock: '<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
      check: '<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="5 12.5 10 17.5 19 7"/></svg>',
      dollar: '<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="3" x2="12" y2="21"/><path d="M16.5 7.5C15.7 6.3 14.2 5.5 12 5.5c-2.6 0-4.2 1.2-4.2 3 0 4.3 8.4 2.2 8.4 6.5 0 1.8-1.7 3.5-4.2 3.5-2.2 0-3.9-.9-4.8-2.5"/></svg>',
      flag: '<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>',
    };
    const kpiCard = (color, icon, label, value, goal, percent, help) => ui`
      <div class="rpt-kpi" style="--c:var(--${color});">
        <span class="rpt-kpi-ico">${icon}</span>
        <div class="rpt-kpi-body"><div class="rpt-kpi-label">${label}</div><div class="rpt-kpi-val">${value} <span>${goal}</span></div></div>
        <div class="rpt-kpi-bar"><div style="width:${percent}%;"></div></div>
        <div class="rpt-kpi-help">${helpHtml(help)}</div>
      </div>`;
    kpisEl.innerHTML = [
      kpiCard('blue', icons.clock, translateText('Productividad'), formatMinutes(kpi.productiveMin), `/ ${formatMinutes(goalMin)} min`, pct(kpi.productiveMin, goalMin), prodHelp),
      kpiCard('teal', icons.check, translateText('Adherencia'), adherenceShown === null ? '—' : String(adherenceShown), `/ ${goalAdherence}%`, adherenceShown === null ? 0 : pct(adherenceShown, goalAdherence), adhHelp),
      kpiCard('good', icons.dollar, translateText('Ganancias de hoy'), money(kpi.earnings), `/ ${money(goalUsd)}`, pct(kpi.earnings, goalUsd), earnHelp),
      kpiCard('cyan', icons.flag, translateText('Ganado del ciclo'), money(cyc.amount), `/ ${money(cyc.goal)}`, pct(cyc.amount, cyc.goal), `${Math.round(cyc.pctOfGoal)}% · ${proj.daysElapsed}/${CYCLE_LENGTH_DAYS} ${translateText('días transcurridos')}`),
    ].join('');
  }
  const cycleSide = document.getElementById('rptCycleSide');
  if (cycleSide) {
    const proj = reportsCycleProjection();
    const pace = cycleGoalPace();
    const streak = computeComplianceStreak();
    const paceText = pace.met ? translateText('Meta alcanzada') : pace.workDaysLeft === 0 ? translateText('Sin días laborales') : ui`~${pace.perDayHours.toFixed(1)} h/día`;
    const paceSub = !pace.met && pace.workDaysLeft > 0
      ? ui`${money(pace.perDayUsd)}${financeConvertedInline(pace.perDayUsd)} por día laboral · ${pace.workDaysLeft} restantes`
      : pace.met ? translateText('Todo lo que ganes de aquí en adelante es extra') : translateText('No quedan días laborales en el ciclo.');
    cycleSide.innerHTML = ui`
      <div class="rpt-card-head"><div class="rpt-card-title">Tu ciclo</div><div class="rpt-sel-pill">Ciclo actual</div></div>
      <div class="rpt-cyc-row"><span class="rpt-cyc-label">Proyección del ciclo</span><strong class="rpt-cyc-val">${money(proj.projected)}${financeConvertedInline(proj.projected)}</strong><span class="rpt-cyc-sub">${proj.daysElapsed}/${CYCLE_LENGTH_DAYS} días transcurridos · ${proj.daysRemaining} restantes</span></div>
      <div class="rpt-cyc-row"><span class="rpt-cyc-label">Para llegar a tu meta</span><strong class="rpt-cyc-val">${escapeHtml(paceText)}</strong><span class="rpt-cyc-sub">${paceSub}</span></div>
      <div class="rpt-cyc-row"><span class="rpt-cyc-label">Racha</span><strong class="rpt-cyc-val">${streak.days} ${streak.days === 1 ? translateText('día') : translateText('días')}</strong><span class="rpt-cyc-sub">Cumpliendo tu meta de Adherencia y Productividad, seguidos</span></div>
      <button type="button" class="rpt-cyc-link" data-rpt-go="ciclo" data-rpt-open="rptProjectionHow">Cómo se calcula la proyección <span aria-hidden="true">›</span></button>`;
  }

  // Tendencias vs 7 días anteriores + % Billable/Dropped semanal (nuevo)
  const trendRow = document.getElementById('rptTrendRow');
  if (trendRow && qualityVisible) {
    const t = reportsTrends();
    const bd = reportsWeekBillableDropped(0);
    trendRow.innerHTML = [
      trendChipHtml(translateText('Productividad'), t.productivePct),
      trendChipHtml(translateText('Adherencia'), t.adherencePct),
      trendChipHtml(translateText('Ganancias'), t.earningsPct),
      trendChipHtml(translateText('Llamadas'), t.callsPct),
      trendChipHtml('ACW', t.acwPct, { invertGood: true }),
      statChipHtml('Billable', bd.billablePct === null ? '—' : `${bd.billablePct}%`, bd.billablePct === null ? 'flat' : (bd.billablePct >= 80 ? 'up' : 'down')),
      statChipHtml('Dropped', bd.droppedPct === null ? '—' : `${bd.droppedPct}%`, bd.droppedPct === null ? 'flat' : (bd.droppedPct <= 10 ? 'up' : 'down')),
    ].join('');
  }
}
