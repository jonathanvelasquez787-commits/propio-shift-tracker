import { callRecordSource, matchesCallReview, callRecordTag, isToolOnlyCall, possibleRepeatPairs } from './call-review-model.js';
import { callElapsedMs, compareCallRecords, isMochiCall } from './call-records.js';

export function renderCallTable(context) {
  const { ui, translateText, translateMarkup, getActiveDayKey, formatCallDayLabel, callsForDay, dayActionRows, tableFilterMode,
    state, higherRateBonusForCall, higherRateTierBadgeHtml, iconHtml, escapeHtml, parseMoney, money, financeConvertedNote,
    timeLabelFromDate, formatMinutes } = context;
      const wrap = document.getElementById('callTableWrap');
      const dayKey = getActiveDayKey();
      const clearDayCallsDayLabel = document.getElementById('clearDayCallsDayLabel');
      if (clearDayCallsDayLabel) clearDayCallsDayLabel.textContent = formatCallDayLabel(dayKey);

      const sortedCalls = [...callsForDay(dayKey)].sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
      const search = document.getElementById('callSearchInput')?.value?.trim() || '';
      const source = document.getElementById('callSourceFilter')?.value || 'all';
      const count = document.getElementById('callReviewCounts');
      if (count) count.textContent = ui`Día activo: ${sortedCalls.length} llamada(s) · Coinciden con tu búsqueda: ${sortedCalls.filter(call => matchesCallReview(call, search, source)).length}`;
      const reviews = (state.callRecordReviews || []).filter(review => (review.call.callDate === dayKey || sortedCalls.some(call => review.candidateIds.includes(call.id))) && (!search || String(review.call.customerId).toLowerCase().includes(search.toLowerCase())));
      if (count && reviews.length) count.textContent += ui` · ${reviews.length} pendiente(s) de vincular`;
      if (source === 'pending') {
        if (count) count.textContent = `${translateText('Pendientes de vincular')}: ${reviews.length}`;
        wrap.innerHTML = reviews.map(review => `<div class="tbl-row"><div class="tbl-row-main"><button class="record-link" type="button" data-record-review="${escapeHtml(review.id)}">#${escapeHtml(review.call.customerId)} · ${escapeHtml(translateText('Revisar vínculo'))}</button><div class="tbl-row-sub">${escapeHtml(review.call.callStart)} · ${escapeHtml(ui`${review.call.durationMin} min`)}</div></div><div class="tbl-row-right">${money(parseMoney(review.call.pay))}${financeConvertedNote(parseMoney(review.call.pay))}</div></div>`).join('') || `<p class="note">${escapeHtml(translateText('No hay vínculos pendientes para este día.'))}</p>`; return;
      }
      const actionRows = dayActionRows(dayKey);

      // Entradas combinadas — cada una con un `ts` común para poder ordenar todo junto
      // cronológicamente, sin importar si es llamada o acción. `kind` decide qué plantilla de fila
      // usar más abajo.
      const entries = [];
      sortedCalls.forEach(c => entries.push({ kind: 'call', ts: c.startISO, call: c }));
      actionRows.forEach(a => entries.push({ kind: 'action', ts: a.ts, action: a }));

      if (!entries.length) {
        wrap.innerHTML = translateMarkup('<div class="note" style="padding:14px;">No hay filas para el día activo. La vista se alimenta de las llamadas importadas, tus acciones del turno (Shift/Break/Lunch/ACW) y del día seleccionado.</div>');
        return;
      }

      // Filtro Todo/Llamadas/Acciones (ver #tableFilterRow en el HTML) sobre la tabla fusionada.
      const filtered = entries.filter(e => {
        if (e.kind === 'call' && !matchesCallReview(e.call, search, source)) return false;
        if (e.kind === 'action' && (search || source !== 'all')) return false;
        if (tableFilterMode === 'calls') return e.kind === 'call';
        if (tableFilterMode === 'actions') return e.kind === 'action';
        return true;
      });

      if (!filtered.length) {
        wrap.innerHTML = translateMarkup('<div class="note" style="padding:14px;">No hay filas de este tipo para el día activo — cambia el filtro de arriba para ver el resto.</div>');
        return;
      }

      // Más recientes primero, mismo criterio de siempre.
      filtered.sort((a, b) => new Date(b.ts) - new Date(a.ts));

      const ROW_TYPE_ICON = {
        'type-shift': 'play',
        'type-break': 'coffee',
        'type-lunch': 'utensils',
        'type-acw': 'timer',
        'type-other': 'circle',
        'type-import': 'clipboard',
      };

      const repeatPairs = possibleRepeatPairs(sortedCalls);
      const toolOnlyCount = sortedCalls.filter(isToolOnlyCall).length;
      const tagLabel = { both: 'Propio + Tool', propio: 'Propio', tool: 'Tool' };
      const rowsHtml = filtered.map(entry => {
        if (entry.kind === 'call') {
          const c = entry.call;
          const comparison = compareCallRecords(c);
          const mochi = isMochiCall(c);
          const seconds = Math.floor(callElapsedMs(c) / 1000);
          const durationText = c.source === 'live' ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2,'0')}` : `${c.durationMin} min`;
          const billableText = String(c.billable).toLowerCase() === 'yes' ? translateText('Billable') : translateText('No billable');
          const droppedText = String(c.dropped).toLowerCase() === 'yes' ? translateText('Dropped') : translateText('No dropped');
          const higherRateBonus = higherRateBonusForCall(c);
          const higherRateBadge = higherRateBonus ? higherRateTierBadgeHtml(higherRateBonus.tier, higherRateBonus.amount) : '';
          const pair = repeatPairs.get(c.id);
          const diffMs = pair ? pair.startDiff : 0;
          const diffText = diffMs < 60000 ? ui`${Math.round(diffMs / 1000)} s de diferencia` : ui`${Math.round(diffMs / 60000)} min de diferencia`;
          const repeatHtml = pair ? ui`<div class="call-repeat-hint"><span>Posible repetida con #${escapeHtml(pair.propioCall.customerId)} (${diffText})</span><button class="call-join-btn" type="button" data-call-join="${escapeHtml(c.id)}|${escapeHtml(pair.propioCall.id)}">Juntar</button></div>` : '';
          const sourceLabel = { estimated: c.propioBridge ? translateText('Estimado · extensión') : translateText('Medición exacta · pago estimado'),
            official: translateText('Oficial · importado'), mochi: translateText('Importado de Mochi'), 'official-correction': translateText('Oficial corregida'),
            'manual-correction': translateText('Corregida por vos'), manual: translateText('Manual'), unknown: translateText('Origen sin confirmar') }[callRecordSource(c)];

          return ui`
            <div class="tbl-row">
              <span class="tbl-row-icon type-call">${iconHtml('phone')}</span>
              <div class="tbl-row-main">
                <div class="tbl-row-title">${String(c.customerId || '').trim() ? `<span class="record-id">#${escapeHtml(c.customerId)}</span> ` : ''}<span class="tbl-type-badge type-call">Llamada</span>${callRecordTag(c) ? ` <span class="call-origin-tag" data-origin="${callRecordTag(c)}">${mochi && callRecordTag(c) !== 'tool' ? (callRecordTag(c) === 'both' ? 'Mochi + Tool' : 'Mochi') : tagLabel[callRecordTag(c)]}</span>` : ''}</div>
                <div class="tbl-row-sub">${escapeHtml(billableText)} · ${escapeHtml(droppedText)} · ${escapeHtml(sourceLabel)}${c.records?.tool?.endedBy ? ` · ${escapeHtml(translateText('Fin aproximado'))}` : ''}</div>
                <span class="tbl-row-sub">${comparison.propio ? comparison.tool ? (mochi ? translateText('Mochi y respaldo') : translateText('Propio y respaldo')) : (mochi ? translateText('Registro de Mochi') : translateText('Registro de Propio')) : comparison.tool ? translateText('Respaldo · pendiente de Propio') : translateText('Ver registros')}${Math.abs(comparison.differenceMs || 0) >= 1000 ? ui` · Diferencia: ${Math.round(Math.abs(comparison.differenceMs) / 1000)} s` : ''}</span>
                ${repeatHtml}
              </div>
              <div class="tbl-row-right">
                <div class="tbl-row-amount">${money(parseMoney(c.pay))}</div>
                ${financeConvertedNote(parseMoney(c.pay))}
                <div class="tbl-row-time">${escapeHtml(c.callStart)} · ${escapeHtml(durationText)}</div>
                ${higherRateBadge}
              </div>
              <div class="tbl-row-actions">
                <button class="tbl-icon-btn" type="button" data-call-edit="${escapeHtml(c.id || '')}" aria-label="Editar llamada">${iconHtml('edit')}</button>
                <button class="tbl-icon-btn bad" type="button" data-call-delete="${escapeHtml(c.id || '')}" aria-label="Eliminar llamada">${iconHtml('trash')}</button>
              </div>
            </div>
          `;
        }

        const a = entry.action;
        const hora = timeLabelFromDate(new Date(a.ts));
        const hasDuration = a.durationMin !== null && a.durationMin !== undefined;
        const durationText = hasDuration ? `${formatMinutes(a.durationMin)} min` : '';
        const editBtn = a.editable && a.gapKey
          ? ui`<button class="tbl-icon-btn" type="button" data-gap-edit="${escapeHtml(a.gapKey)}" data-gap-day="${escapeHtml(dayKey)}" aria-label="Editar hueco">${iconHtml('edit')}</button>`
          : '';
        const iconName = ROW_TYPE_ICON[a.badgeClass] || 'circle';
        const iconMarkup = a.badgeClass === 'type-shift' ? iconHtml(iconName, 'ic-fill') : iconHtml(iconName);

        return ui`
          <div class="tbl-row">
            <span class="tbl-row-icon ${a.badgeClass}">${iconMarkup}</span>
            <div class="tbl-row-main">
              <div class="tbl-row-title">${escapeHtml(a.detail)} <span class="tbl-type-badge ${a.badgeClass}">${escapeHtml(a.badgeLabel)}</span></div>
              ${a.note ? ui`<div class="tbl-row-sub">${escapeHtml(a.note)}</div>` : ''}
            </div>
            <div class="tbl-row-right">
              <div class="tbl-row-time">${escapeHtml(hora)}${hasDuration ? ` · ${escapeHtml(durationText)}` : ''}</div>
            </div>
            <div class="tbl-row-actions">${editBtn}</div>
          </div>
        `;
      });

      // `#callTableWrap` ya trae su propio borde/fondo redondeado (`.table-wrap`, en el HTML) — las
      // filas se pintan directo ahí dentro, sin envolver en otra tarjeta propia.
      const noticeHtml = toolOnlyCount > 0 && tableFilterMode !== 'actions'
        ? ui`<div class="call-tool-only-notice" role="status"><strong>${toolOnlyCount} llamada(s) solo están en la tool (Propio no las tiene)</strong><span>Nada se junta solo.</span></div>` : '';
      wrap.innerHTML = noticeHtml + rowsHtml.join('');
    }
