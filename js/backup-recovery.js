export function validateImportPayload(payload, translateText, validFinanceSettings) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, error: translateText('El archivo no contiene un objeto JSON válido.') };
      }
      if (!payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)) {
        return { ok: false, error: translateText('Falta el campo "state" (o no es válido) en el archivo.') };
      }
      const validRecord = value => value && typeof value === 'object' && !Array.isArray(value);
      const validTimestamp = value => (typeof value === 'string' || typeof value === 'number')
        && Number.isFinite(new Date(value).getTime());
      for (const [key, timestamps] of [['events', ['ts']], ['pauseHistory', ['startedAt', 'endedAt']]]) {
        if (!(key in payload.state)) continue;
        const records = payload.state[key];
        if (!Array.isArray(records) || records.some(record => !validRecord(record)
          || timestamps.some(field => !validTimestamp(record[field])))) {
          return { ok: false, error: translateText('El respaldo contiene un historial de actividad inválido. Tus datos actuales no se cambiaron.') };
        }
      }
      for (const key of ['activeCall', 'activePause', 'pendingLiveCallBackup']) {
        if (payload.state[key] != null && !validRecord(payload.state[key])) {
          return { ok: false, error: translateText('El respaldo contiene un historial de actividad inválido. Tus datos actuales no se cambiaron.') };
        }
      }
      if (!Array.isArray(payload.calls)) {
        return { ok: false, error: translateText('Falta el campo "calls" (o no es una lista) en el archivo.') };
      }
      if (payload.calls.some(call => !call || typeof call !== 'object' || Array.isArray(call))) {
        return { ok: false, error: translateText('El respaldo contiene llamadas inválidas. Tus datos actuales no se cambiaron.') };
      }
      if ('settings' in payload && (!payload.settings || typeof payload.settings !== 'object' || Array.isArray(payload.settings))) {
        return { ok: false, error: translateText('El campo "settings" del respaldo no es válido.') };
      }
      if (payload.settings && !validFinanceSettings(payload.settings)) {
        return { ok: false, error: translateText('El respaldo contiene datos de Finanzas inválidos o duplicados. Tus datos actuales no se cambiaron.') };
      }
      return { ok: true };
    }

const clone = value => JSON.parse(JSON.stringify(value));
export function replacementSignature(snapshot) {
  return JSON.stringify([snapshot.calls, snapshot.settings, { ...snapshot.state, game: null, activeDayKey: null, lastCalendarDay: null }]);
}

export function snapshotCounts(snapshot) {
  return [snapshot.calls?.length || 0, snapshot.state?.events?.length || 0, snapshot.state?.pauseHistory?.length || 0];
}

function comparisonHtml(context, incoming) {
  const { ui, translateText, escapeHtml } = context;
  const current = snapshotCounts(context.data());
  const labels = [translateText('Llamadas'), translateText('Acciones'), translateText('Pausas terminadas')];
  const next = incoming ? snapshotCounts(incoming) : null;
  if(incoming)return `<div class="polished-comparison"><div><span>${escapeHtml(translateText('Ahora'))}</span><strong>${current[0]}</strong><span>${escapeHtml(translateText('Llamadas'))}</span></div><span aria-hidden="true">→</span><div><span>${escapeHtml(translateText('Con el respaldo'))}</span><strong>${next[0]}</strong><span>${escapeHtml(translateText('Llamadas'))}</span></div></div><details class="polished-disclosure"><summary>${escapeHtml(translateText('Ver alcance completo'))}</summary><div class="polished-detail">${labels.map((label,i)=>`<div class="review-line"><span>${escapeHtml(label)}</span><strong>${current[i]} → ${next[i]}</strong></div>`).join('')}</div></details>`;
  const caption = translateText('Copia completa actual');
  return `<div class="recovery-card snapshot-comparison"><strong class="note">${escapeHtml(caption)}</strong>${labels.map((label, i) => ui`<div class="fin-preview-row"><span>${escapeHtml(label)}</span><strong>${current[i]}${next ? ` → ${next[i]}` : ''}</strong></div>`).join('')}</div>`;
}

// Pantalla "Reiniciar todos los datos": casillas para elegir qué se borra (misma lógica que eraseAllData en app-main.js).
const RESET_PICK_IDS = ['resetEraseCallsInput', 'resetEraseShiftsInput', 'resetErasePausesInput', 'resetEraseScheduleInput', 'resetEraseGoalsInput', 'resetEraseHigherRateInput', 'resetEraseProfileInput', 'resetEraseSettingsInput', 'resetEraseFinanceInput'];
function resetPickerHtml(context, effects) {
  const { translateText, escapeHtml } = context;
  const t = text => escapeHtml(text);
  const counts = snapshotCounts(context.data());
  const chips = [[counts[0], counts[0] === 1 ? translateText('llamada') : translateText('llamadas')], [counts[1], counts[1] === 1 ? translateText('acción') : translateText('acciones')], [counts[2], counts[2] === 1 ? translateText('pausa') : translateText('pausas')]]
    .map(([n, label]) => `<span class="reset-chip">${n} ${t(label)}</span>`).join('');
  const check = '<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="5 12 10 17 19 6"/></svg>';
  // Con contratos de horario firmados, la casilla Horario queda apagada: no se borra por esta vía.
  const scheduleLocked = !!(context.scheduleContractsLocked && context.scheduleContractsLocked());
  const picks = [
    [RESET_PICK_IDS[0], translateText('Llamadas'), translateText('Las llamadas de todos los días'), true],
    [RESET_PICK_IDS[1], translateText('Turnos'), translateText('Tus turnos y las notas de cada día'), true],
    [RESET_PICK_IDS[2], translateText('Pausas y acciones'), translateText('Pausas y registro de acciones'), true],
    [RESET_PICK_IDS[3], translateText('Horario'), scheduleLocked ? translateText('Bloqueado: hay contratos firmados') : translateText('Tu horario de siempre y el de cada semana'), !scheduleLocked, scheduleLocked],
    [RESET_PICK_IDS[4], translateText('Metas'), translateText('Tus metas del día, del ciclo y del año'), true],
    [RESET_PICK_IDS[5], translateText('Higher Rate'), translateText('Ventanas, historial y bonos de llamadas'), false],
    [RESET_PICK_IDS[6], translateText('Perfil'), translateText('Tu nombre y tu emoji'), true],
    [RESET_PICK_IDS[7], translateText('Ajustes'), translateText('Apariencia, avisos, sonidos y tarifa'), true],
    [RESET_PICK_IDS[8], translateText('Finanzas'), translateText('Categorías, pagos, plan y recibos'), false],
  ];
  const del = t(translateText('Se borra')), keep = t(translateText('Se conserva'));
  const rows = picks.map(([id, title, sub, on, locked]) => `<label class="reset-pick" for="${id}"><input id="${id}" type="checkbox"${on ? ' checked' : ''}${locked ? ' disabled' : ''}/><span class="reset-pick-box">${check}</span><span class="reset-pick-text"><strong>${t(title)}</strong><small>${t(sub)}</small></span><span class="reset-pick-tag reset-pick-del">${del}</span><span class="reset-pick-tag reset-pick-keep">${keep}</span></label>`).join('');
  const how = effects.filter(Boolean).map(line => `<li>${escapeHtml(line)}</li>`).join('');
  return `<div class="reset-picker"><div class="reset-top"><span class="reset-have">${t(translateText('Hoy tenés:'))}</span>${chips}<button type="button" class="reset-how-btn" id="resetHowBtn" aria-expanded="false" aria-controls="resetHowPanel" aria-label="${t(translateText('¿Cómo funciona?'))}" title="${t(translateText('¿Cómo funciona?'))}">${t(translateText('?'))}</button></div><div class="recovery-card reset-how-panel" id="resetHowPanel" hidden><ul class="confirmation-effects">${how}</ul></div><div class="reset-label">${t(translateText('Qué querés borrar'))}</div>${rows}</div>`;
}
const DAY_PICK_IDS = ['resetDayCallsInput', 'resetDayBreaksInput', 'resetDayNotesInput'];
// Pantalla "Reiniciar día": mismas casillas que "Reiniciar todos los datos", pero solo del día activo.
function dayPickerHtml(context, effects, options) {
  const { translateText, escapeHtml } = context;
  const t = text => escapeHtml(text);
  const counts = options.dayCounts || { calls: 0, actions: 0, pauses: 0 };
  const word = (n, one, many) => translateText(n === 1 ? one : many);
  const chips = [[counts.calls, word(counts.calls, 'llamada', 'llamadas')], [counts.actions, word(counts.actions, 'acción', 'acciones')], [counts.pauses, word(counts.pauses, 'pausa', 'pausas')]]
    .map(([n, label]) => `<span class="reset-chip">${n} ${t(label)}</span>`).join('');
  const check = '<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="5 12 10 17 19 6"/></svg>';
  const picks = [
    [DAY_PICK_IDS[0], translateText('Llamadas'), translateText('Las llamadas de este día')],
    [DAY_PICK_IDS[1], translateText('Pausas y huecos'), translateText('Breaks, lunch y huecos anotados')],
    [DAY_PICK_IDS[2], translateText('Nota y acciones'), translateText('Tu nota, el registro y el avance del día')],
  ];
  const del = t(translateText('Se borra')), keep = t(translateText('Se conserva'));
  const rows = picks.map(([id, title, sub]) => `<label class="reset-pick" for="${id}"><input id="${id}" type="checkbox" checked/><span class="reset-pick-box">${check}</span><span class="reset-pick-text"><strong>${t(title)}</strong><small>${t(sub)}</small></span><span class="reset-pick-tag reset-pick-del">${del}</span><span class="reset-pick-tag reset-pick-keep">${keep}</span></label>`).join('');
  const how = effects.filter(Boolean).map(line => `<li>${escapeHtml(line)}</li>`).join('');
  return `<div class="reset-picker reset-picker-day"><div class="reset-top"><span class="reset-have">${t(translateText('Día:'))} ${escapeHtml(String(options.dayLabel || ''))}</span>${chips}<button type="button" class="reset-how-btn" id="resetHowBtn" aria-expanded="false" aria-controls="resetHowPanel">${t(translateText('¿Cómo funciona?'))}</button></div><div class="recovery-card reset-how-panel" id="resetHowPanel" hidden><ul class="confirmation-effects">${how}</ul></div><div class="reset-label">${t(translateText('Qué querés borrar'))}</div>${rows}</div>`;
}
function wireResetPicker(ids = RESET_PICK_IDS) {
  const ok = document.getElementById('confirmModalOkBtn');
  const sync = () => { if (ok) ok.disabled = !ids.some(id => document.getElementById(id)?.checked); };
  ids.forEach(id => document.getElementById(id)?.addEventListener('change', sync));
  const how = document.getElementById('resetHowBtn'), panel = document.getElementById('resetHowPanel');
  how?.addEventListener('click', () => { const open = panel.hidden; panel.hidden = !open; how.setAttribute('aria-expanded', open ? 'true' : 'false'); });
  sync();
}

export function confirmReplacement(context, kind, change, options = {}) {
  const { ui, translateText, escapeHtml } = context;
  const owner = context.data(), account = context.account(), expected = replacementSignature(owner);
  const incoming = options.incoming;
  const effects = kind === 'day' ? [
    translateText('Se borra solo lo que dejes marcado de este día. Otros días, horario y metas se conservan.'),
  ] : kind === 'reset' ? [
    translateText('Se borra solo lo que dejes marcado. Lo que no marques se conserva.'),
    translateText('Tu cuenta y los ajustes propios de la extensión se conservan.'),
  ] : [
    translateText('Las llamadas, turnos, pausas y notas actuales se reemplazan por los del respaldo.'),
    incoming?.settings ? translateText('Se reemplazan también horario, metas, Finanzas, Higher Rate y perfil con los ajustes del respaldo.')
      : translateText('El respaldo no incluye ajustes: tu configuración actual se conserva.'),
    incoming?.state?.activeCall || incoming?.state?.activePause ? translateText('El respaldo contiene una actividad abierta; se restaurará con su hora de inicio original.') : '',
  ];
  effects.push(translateText('El cambio se sincroniza con tu cuenta al reconectar. Antes se guarda una copia privada en este navegador, accesible desde Reiniciar → Copias recuperables.'));
  if (kind !== 'import') effects.push(translateText('El historial oficial de Propio no se borra; una sincronización posterior puede volver a incorporarlo.'));
  let settled = false;
  // Los datos siguen siendo los que se revisaron y no hay una actividad a medias.
  const stillSame = () => {
    const current = context.data();
    if (!account || context.account() !== account || current.state !== owner.state || current.settings !== owner.settings
      || replacementSignature(current) !== expected || !context.canPersistLocalChanges()) {
      context.toast(translateText('Los datos cambiaron. Abrí de nuevo esta acción antes de confirmar.')); return null;
    }
    if (current.state.activeCall || current.state.activePause || current.state.pendingLiveCallBackup) {
      context.toast(translateText('Terminá o descartá la actividad pendiente antes de reemplazar datos.')); return null;
    }
    return current;
  };
  // Primero la copia de lo de ahora, después el cambio. Con IndexedDB la copia tarda un instante:
  // el cambio espera a que quede escrita y se vuelve a comprobar que nada se movió.
  const run = () => {
    const current = stillSame();
    if (!current) return false;
    const before = clone(current);
    const apply = () => {
      try {
        if (change() === false) throw Error('SAVE_REJECTED');
      } catch {
        context.restore(before);
        context.toast(translateText('No se guardó el cambio. Tus datos anteriores se conservaron.')); return false;
      }
      return true;
    };
    let kept;
    try { kept = context.preserve(before, kind); }
    catch (error) { context.toast(error.message || translateText('No se pudo conservar la copia anterior. No se cambiaron tus datos.')); return false; }
    if (kept && typeof kept.then === 'function') {
      return kept.then(() => (stillSame() ? apply() : false),
        error => { context.toast(error.message || translateText('No se pudo conservar la copia anterior. No se cambiaron tus datos.')); return false; });
    }
    return apply();
  };
  const noRoom = () => { context.toast(translateText('No hay espacio suficiente para importar. No se cambió nada.')); return false; };
  context.appConfirm(translateText('Revisá el alcance. Podés cancelar sin cambiar nada.'), () => {
    if (settled) return false;
    settled = true;
    // Al restaurar un respaldo: si no cabe, se avisa ANTES de tocar nada.
    if (kind === 'import' && typeof context.room === 'function') {
      let enough = true;
      try { enough = context.room(incoming, context.data()); } catch { enough = true; }
      if (enough && typeof enough.then === 'function') return enough.then(ok => (ok === false ? noRoom() : run()), () => run());
      if (enough === false) return noRoom();
    }
    return run();
  });
  const heading = document.getElementById('confirmModalTitle');
  if (heading) heading.textContent = kind === 'day' ? translateText('Reiniciar día') : kind === 'reset' ? translateText('Reiniciar todos los datos') : translateText('Restaurar respaldo');
  const details = document.getElementById('confirmModalDetails');
  if (details) {
    details.className=kind==='import'?'review-confirm polished-restore':'';
    details.innerHTML = kind==='reset' ? resetPickerHtml(context, effects) : kind==='day' ? dayPickerHtml(context, effects, options) : comparisonHtml(context, incoming)
      +(kind==='import'?ui`<div class="polished-impact"><strong>Datos del respaldo</strong><span>Reemplazan llamadas, turnos, pausas y notas.</span></div>`+`<div class="polished-impact"><strong>${escapeHtml(translateText('Tus ajustes'))}</strong><span>${escapeHtml(effects[1])}</span></div>`
        +(effects[2]?`<div class="review-callout">${escapeHtml(effects[2])}</div>`:'')
        +ui`<div class="polished-impact"><strong>Copia previa protegida</strong><span>Se guarda en este navegador antes de restaurar.</span></div><details class="polished-disclosure"><summary>Sincronización y recuperación</summary><div class="polished-detail"><p class="note">${escapeHtml(effects.at(-1))}</p></div></details>`
        :ui`<ul class="confirmation-effects">${effects.filter(Boolean).map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`);
    if (kind === 'reset') wireResetPicker();
    if (kind === 'day') wireResetPicker(DAY_PICK_IDS);
    if(kind==='import'){const button=document.getElementById('confirmModalOkBtn');if(button)button.textContent=translateText('Restaurar datos');}
  }
}

export function importBackupFile(context, file, maxBytes) {
  const { translateText } = context;
  if (file.size > maxBytes) return context.toast(translateText('El respaldo excede el tamaño permitido. Elegí un respaldo JSON de Propio Shift Tracker.'));
  const owner = context.data(), account = context.account(), expected = replacementSignature(owner);
  const reader = new FileReader();
  reader.onload = () => {
    if (context.data().state !== owner.state || context.account() !== account || replacementSignature(context.data()) !== expected) {
      context.toast(translateText('Los datos cambiaron mientras se leía el archivo. Elegilo de nuevo.')); return;
    }
    let payload;
    try { payload = JSON.parse(String(reader.result || '')); }
    catch { context.toast(translateText('Ese archivo no es JSON válido.')); return; }
    const checked = validateImportPayload(payload, translateText, context.validFinanceSettings);
    if (!checked.ok) { context.toast(checked.error); return; }
    confirmReplacement(context, 'import', () => {
      if (context.applyImportedPayload(payload) === false) return false;
      context.toast(translateText('Respaldo restaurado. La copia anterior sigue disponible.')); return true;
    }, { incoming: payload });
  };
  reader.onerror = () => context.toast(translateText('No se pudo leer el archivo.'));
  reader.readAsText(file);
}

export async function openSnapshotRecovery(context) {
  const { ui, translateText, escapeHtml } = context;
  const account = context.account(), copies = (await context.copies()).slice().reverse();
  if (!copies.length) return context.toast(translateText('Todavía no hay copias recuperables para tu cuenta en este navegador.'));
  if (context.account() !== account) return;
  context.appConfirm(translateText('Elegí una copia para revisar antes de restaurar. Se reemplazará el conjunto completo, no solo el día borrado.'), async () => {
    if (context.account() !== account || !context.canPersistLocalChanges()) return false;
    const id = document.getElementById('snapshotRecoverySelect')?.value;
    // La lista trae solo cabeceras; el paquete completo se pide de a una copia.
    const copy = await context.copy(id);
    if (!copy || context.account() !== account || !validateImportPayload(copy.snapshot, translateText, context.validFinanceSettings).ok) return false;
    confirmReplacement(context, 'import', () => {
      if (context.applyImportedPayload(clone(copy.snapshot)) === false) return false;
      context.toast(translateText('Copia recuperada. También se conservó lo que tenías antes de restaurar.')); return true;
    }, { incoming: copy.snapshot });
    return true;
  });
  const heading = document.getElementById('confirmModalTitle');
  if (heading) heading.textContent = translateText('Copias recuperables');
  const details = document.getElementById('confirmModalDetails');
  if (details) details.innerHTML = ui`<label class="note" for="snapshotRecoverySelect">Copia guardada en este navegador</label><select id="snapshotRecoverySelect" style="width:100%;max-width:100%;margin:8px 0 14px;">${copies.map(copy => {
    const date = new Date(copy.createdAt);
    return `<option value="${escapeHtml(copy.id)}">${escapeHtml(`${context.fmtDate(date)} ${context.fmtTime(date)} · ${copy.counts?.calls ?? snapshotCounts(copy.snapshot)[0]}`)} ${escapeHtml(translateText('llamadas'))}</option>`;
  }).join('')}</select><p class="alert-hint">Estas copias son locales, privadas de tu cuenta y no sustituyen un respaldo JSON descargado. Borrar los datos del navegador también las elimina.</p>`;
}
