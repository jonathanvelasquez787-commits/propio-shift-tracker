export function confirmShiftTransition(context, kind, confirm, startNew) {
  const { ui, translateText, escapeHtml } = context, owner = context.data(), expected = context.signature();
  if (owner.state.pendingLiveCallBackup) {
    context.toast(translateText('Resuelve la llamada pendiente antes de finalizar el turno')); return false;
  }
  let settled = false;
  context.appConfirm(kind === 'resume' ? translateText('¿Continuar el turno anterior o iniciar otra sesión?')
    : translateText('Revisá cómo se cerrará tu turno.'), () => {
    if (settled) return false;
    settled = true;
    const current = context.data();
    if (current.state !== owner.state || current.settings !== owner.settings || context.signature() !== expected || !context.isViewingToday() || !context.canPersistLocalChanges()) {
      context.toast(translateText('La actividad cambió. Revisá de nuevo antes de confirmar.')); return false;
    }
    return kind === 'resume' && document.getElementById('shiftResumeChoice')?.value === 'new' ? startNew() : confirm();
  });
  document.getElementById('confirmModalTitle').textContent = kind === 'resume' ? translateText('Volver al trabajo') : translateText('Finalizar turno');
  const effects = kind === 'resume' ? [
    translateText('Continuar conserva el inicio anterior y marca el hueco como interrupción accidental.'),
    translateText('Otra sesión conserva el tramo cerrado y registra una nueva entrada ahora.'),
  ] : [
    owner.state.activeCall ? translateText('Se guarda la llamada en curso hasta este momento. Si falla, el turno sigue abierto.') : translateText('Las llamadas guardadas se conservan.'),
    owner.state.activePause ? translateText('Se termina la pausa activa y se conserva en el historial.') : '',
    translateText('Se detienen los iniciadores del turno. La sesión de Propio sigue abierta.'),
  ].filter(Boolean);
  document.getElementById('confirmModalDetails').innerHTML = ui`<ul class="confirmation-effects">${effects.map(text => `<li>${escapeHtml(text)}</li>`).join('')}</ul>`
    + (kind === 'resume' ? ui`<div class="goals-field"><label for="shiftResumeChoice">Cómo querés volver</label><select id="shiftResumeChoice"><option value="continue">Continuar el mismo turno</option><option value="new">Iniciar otra sesión</option></select></div>` : '');
  return true;
}

export function renderWorkReview(context) {
  const { ui, translateText, escapeHtml, day, stats, goal, minutes, adherence } = context;
  const source = goal.isOverride ? translateText('Excepción de esta fecha') : goal.isHistorical ? translateText('Meta histórica conservada')
    : context.financeGoal ? translateText('Calculada desde Finanzas') : translateText('Meta general');
  const score=adherence&&Number.isFinite(adherence.scorePct)?adherence.scorePct:null;
  const helpOpen = document.getElementById('workDayGoalsHelpBtn')?.getAttribute('aria-expanded') === 'true';
  const helpLabel = escapeHtml(translateText('Metas y cálculo del ACW'));
  let html = ui`<p class="review-scope">${escapeHtml(day)} · ${context.today ? translateText('Hoy') : translateText('Consulta histórica: los controles del turno requieren volver a Hoy.')}</p>`;
  html+=ui`<div class="review-overview"><div class="review-metric"><span>ACW ahora</span><strong id="workDayCurrentAcw">${escapeHtml(context.currentAcw||'—')}</strong></div><div class="review-metric"><span>ACW del día</span><strong>${escapeHtml(context.duration(stats.gapTotal*60000))}</strong></div><div class="review-metric"><span>Adherencia</span><strong>${score===null?'—':escapeHtml(String(score))+'%'}</strong>${score===null?'':`<div class="review-progress" aria-hidden="true"><i style="width:${Math.max(0,Math.min(100,score))}%"></i></div>`}${minutes?ui`<small>${escapeHtml(context.formatMinutes(minutes.adherentMinutes))} / ${escapeHtml(context.formatMinutes(minutes.total))} min</small>`:ui`<small>Sin minutos evaluados</small>`}</div></div>`;
  html+=`<div class="review-sec"><div class="review-sec-head"><span class="review-kicker">${escapeHtml(translateText('Metas'))} · ${escapeHtml(source)}</span>`
    +`<button type="button" class="rpt-help-btn" id="workDayGoalsHelpBtn" aria-controls="workDayGoalsHelp" aria-expanded="${helpOpen}" aria-label="${helpLabel}" title="${helpLabel}">?</button></div>`
    +`<p class="rpt-help-text" id="workDayGoalsHelp"${helpOpen?'':' hidden=""'}>${ui`ACW ahora: este rato sin llamada. ACW del día: suma de huecos. Meta del ciclo: suma de tus días laborales, o la que personalizaste.`}</p>`
    +`<div class="review-triple"><div><span>${escapeHtml(translateText('Productivo'))}</span><strong>${escapeHtml(context.formatMinutes(goal.min))} min</strong></div>`
    +`<div><span>${escapeHtml(translateText('Equivale'))}</span><strong>${context.money(goal.usd)}</strong>${context.converted(goal.usd)}</div>`
    +`<div><span>${escapeHtml(translateText('Meta del ciclo'))}</span><strong>${context.money(context.cycleGoal)}</strong>${context.converted(context.cycleGoal)}${context.cycleCustom?`<small class="review-custom">${escapeHtml(translateText('Personalizada para este ciclo'))}</small>`:''}</div></div></div>`;
  const chip = (label, value) => `<span class="review-chip">${escapeHtml(label)} <b>${escapeHtml(value)}</b></span>`;
  const chips = adherence ? Object.entries(adherence.reasons||{}).filter(([,min])=>min>0).map(([key,min])=>chip(context.reasonLabels[key]||key,context.formatMinutes(min)+' min')).join('')
    +(adherence.checkpoints||[]).map(item=>chip(context.translateLabel(item.label),item.note)).join('') : '';
  html+=`<div class="review-sec"><div class="review-kicker">${minutes?escapeHtml(context.formatMinutes(minutes.exceptionMinutes))+' '+escapeHtml(translateText('min fuera del plan')):escapeHtml(translateText('Causas y puntos de control'))}</div>`
    +(adherence?(minutes?'':ui`<p class="note">Todavía no hay minutos medibles; se usan los puntos de control disponibles.</p>`)+(chips?`<div class="review-chips">${chips}</div>`:''):ui`<p class="note">Sin adherencia calculable para esta fecha.</p>`)
    +'</div>';
  html+=`<div class="review-sec"><div class="review-kicker">${escapeHtml(translateText('Pausas'))}</div>`
    +(context.pauseRows.length?`<div class="review-pauses">${context.pauseRows.map(pause=>`<div class="review-pause"><span>${escapeHtml(pause.label)}</span><strong>${escapeHtml(pause.time||pause.value)}</strong>${pause.duration?`<small>${escapeHtml(pause.duration)}</small>`:''}</div>`).join('')}</div>`:ui`<p class="note">No hay pausas planeadas ni registradas para esta fecha.</p>`)
    +'</div>';
  document.getElementById('workDayReviewContent').innerHTML = html;

}

export function schedulePreviewRows(config) {
  if (config.off) return [];
  const clock = value => { const [h,m] = String(value).split(':').map(Number); return h*60+m; };
  const anchor = clock(config.start);
  return (config.blocks || []).map(block => {
    const start = clock(block.start), startMin = start < anchor ? start + 1440 : start;
    return { ...block, startMin, endMin: startMin + Number(block.dur) };
  }).sort((a,b)=>a.startMin-b.startMin);
}

export function confirmSchedulePlan(context, plan, change) {
  const { ui, translateText, escapeHtml } = context, expected = context.signature();
  const days = plan.days || plan.keys.map(key => ({ label: plan.labels[key], before: plan.target[key] || plan.defaultDay }));
  let settled = false;
  context.appConfirm(translateText('Revisá los días y las horas antes de aplicar.'), () => {
    if (settled) return false;
    settled = true;
    if (context.signature() !== expected || !context.valid()) { context.toast(translateText('El horario cambió. Abrí de nuevo la vista previa.')); return false; }
    return change();
  });
  const time = minute => context.timeLabel(`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`)
    + (minute>=1440 ? translateText(' (día siguiente)') : '');
  const description = cfg => cfg.off ? translateText('Día libre') : `${time(Number(cfg.start.slice(0,2))*60+Number(cfg.start.slice(3)))} → ${time(Number(cfg.end.slice(0,2))*60+Number(cfg.end.slice(3))+(cfg.end<=cfg.start?1440:0))}`;
  document.getElementById('confirmModalTitle').textContent = translateText('Revisar horario');
  document.getElementById('confirmModalDetails').className='review-confirm sched-review';
  document.getElementById('confirmModalOkBtn').textContent=plan.draft?translateText('Aplicar al borrador'):translateText('Aplicar horario');
  const sameBefore=days.every(day=>description(day.before)===description(days[0].before));
  const afterText=description(plan.config), beforeText=sameBefore&&days.length?description(days[0].before):translateText('Varios horarios');
  const order=plan.order||[], keys=plan.keys||[], idx=keys.map(key=>order.indexOf(key));
  const consecutive=days.length>=3&&idx.every((n,i)=>n>=0&&(i===0||n===idx[i-1]+1));
  const dayNames=consecutive?`${days[0].label} ${translateText('a')} ${days[days.length-1].label}`:days.map(day=>day.label).join(', ');
  const scope=plan.scope||translateText('Se repite cada semana');
  const check='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const compare=sameBefore&&days.length&&beforeText===afterText;
  const dayRows=days.map(day=>`<div class="review-line"><span>${escapeHtml(day.label)}</span><strong>${escapeHtml(description(day.before))}<br>→ ${escapeHtml(afterText)}</strong></div>`).join('');
  const rows=schedulePreviewRows(plan.config);
  const blockRows=rows.map(block=>`<div class="review-line"><span>${escapeHtml(context.blockLabel(block.type))}</span><strong>${escapeHtml(time(block.startMin))} → ${escapeHtml(time(block.endMin))}</strong></div>`).join('');
  const lateExample=plan.shiftLate ? `<details class="rv-row"><summary>${escapeHtml(translateText('Ejemplo: llegada 30 minutos tarde'))}</summary><div class="polished-detail">`+ui`<p class="note">Si llegás 30 minutos tarde, el plan y su final se desplazan 30 minutos.</p>`+rows.map(block=>`<div class="review-line"><span>${escapeHtml(context.blockLabel(block.type))}</span><strong>${escapeHtml(time(block.startMin+30))} → ${escapeHtml(time(block.endMin+30))}</strong></div>`).join('')+'</div></details>' : '';
  const lateLine=plan.shiftLate ? '' : ui`<div><strong>Llegada tarde:</strong> <span>el final planeado se conserva.</span></div>`;
  const callout=plan.draft ? ui`<p>Solo cambia el borrador. Después usá Guardar día.</p>` : ui`<p>Solo cambia el plan; no modifica llamadas ni pausas registradas.</p>`;
  const labels=plan.labels||{}, short=plan.shortLabels||{};
  const chips=(order.length?order:Object.keys(labels)).map(key=>`<span${keys.includes(key)?' class="on"':''}>${escapeHtml(short[key]||labels[key]||key)}</span>`).join('');
  const heroLabel=`<span class="rv-lbl">${escapeHtml(dayNames)}${scope?' · '+escapeHtml(scope):''}</span>`;
  const hero=compare
    ? `<div class="rv-hero rv-same"><div class="rv-hero-top">${heroLabel}<span class="rv-chip">${check}${escapeHtml(translateText('Sin cambios'))}</span></div><div class="rv-time">${escapeHtml(afterText)}</div><div class="rv-days">${chips}</div></div>`
    : `<div class="rv-hero rv-diff"><div class="rv-hero-top">${heroLabel}</div><div class="rv-diff-row"><div><small>${escapeHtml(translateText('Antes'))}</small><b>${escapeHtml(beforeText)}</b></div><span aria-hidden="true">→</span><div><small>${escapeHtml(translateText('Después'))}</small><b class="rv-time">${escapeHtml(afterText)}</b></div></div><div class="rv-days">${chips}</div></div>`;
  let dayCard='';
  let cursor=0; const segs=[];
  rows.forEach(block=>{
    const from=Math.max(block.startMin,cursor), dur=block.endMin-from;
    if (dur<=0) return;
    segs.push({ type:block.type, startMin:from, dur }); cursor=from+dur;
  });
  if (segs.length) {
    dayCard=`<div class="rv-hero rv-daycard"><div class="rv-lbl">${escapeHtml(translateText('Así queda el día'))}</div><div class="sched-daybar${segs.length>=8?' rv-dense':''}">${context.barSegments(segs)}</div></div>`;
  }
  const extra=(days.length>1?`<details class="rv-row"><summary>${escapeHtml(translateText('Ver por día'))}</summary><div class="polished-detail">${dayRows}</div></details>`:'')
    +(blockRows?`<details class="rv-row"><summary>${escapeHtml(translateText('Ver bloques'))}</summary><div class="polished-detail">${blockRows}</div></details>`:'')+lateExample;
  const info='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';
  document.getElementById('confirmModalDetails').innerHTML = hero + dayCard + (extra?`<div class="rv-rows">${extra}</div>`:'')
    + `<div class="rv-note">${info}<div class="rv-note-body">${lateLine}${callout}</div></div>`;
}

export function openWorkDayReview(context) {
  const { ui, translateText, escapeHtml, isViewingToday, computeCurrentAcwStart, effectiveDailyGoal, reinforcementScheduleIntervals, fmtTime, sameCallDay, todayCallDateKey, callDateKeyFromValue, formatDuration, pauseDurationExcludingCalls, formatCallDayLabel, importedCallStats, callsForDay, effectiveCycleGoal, getCycleGoalOverride, minuteAdherenceForDay, dayWorkSessions, dayAdherence, EXCEPTION_REASON_LABELS, formatMinutes, money, financeConvertedInline, openModal, dayKey, state, settings } = context;
  const current = isViewingToday() ? computeCurrentAcwStart() : null, goal = effectiveDailyGoal(dayKey);
  const shortTime=value=>fmtTime(new Date(value)).replace(/(\d{1,2}:\d{2}):\d{2}/,'$1').replace(/\s*([ap])\.?\s*m\.?/i,(_,half)=>half.toLowerCase());
  const pauseRows = reinforcementScheduleIntervals(dayKey).filter(p => p.type !== 'Work').map(p => ({ label: ui`Plan · ${p.type === 'Break' ? 'Break' : 'Lunch'}`,
    time: `${shortTime(p.startedAt)} → ${shortTime(p.endedAt)}${sameCallDay(p.startedAt, todayCallDateKey(new Date(p.endedAt))) ? '' : translateText(' (día siguiente)')}` }));
  const real = [...state.pauseHistory, ...(state.activePause ? [{ ...state.activePause, active: true }] : [])];
  real.filter(p => (callDateKeyFromValue(p.shiftDayKey) || todayCallDateKey(new Date(p.startedAt))) === dayKey).forEach(p => {
    pauseRows.push({ label: p.active ? ui`En curso · ${p.type === 'break' ? 'Break' : 'Lunch'}` : ui`Tomado · ${p.type === 'break' ? 'Break' : 'Lunch'}`,
      time:shortTime(p.startedAt),duration:formatDuration(pauseDurationExcludingCalls(p.startedAt, p.endedAt || new Date().toISOString(), dayKey) * 60000) });
  });
  const provenance = settings.goalProvenance;
  renderWorkReview({ ui, translateText, escapeHtml, day: formatCallDayLabel(dayKey), today: isViewingToday(),
    currentAcw: current ? formatDuration(Date.now() - current.getTime()) : null, stats: importedCallStats(callsForDay(dayKey), dayKey), goal,
    financeGoal: provenance?.source === 'finance' && provenance.min === goal.min && provenance.usd === goal.usd,
    cycleGoal: effectiveCycleGoal(0), cycleCustom: getCycleGoalOverride(0) !== null,
    minutes: minuteAdherenceForDay(dayKey, dayWorkSessions(dayKey)), adherence: dayAdherence(dayKey), reasonLabels: EXCEPTION_REASON_LABELS,
    pauseRows, translateLabel: translateText, duration: formatDuration, formatMinutes, money, converted: financeConvertedInline, openModal });
}
