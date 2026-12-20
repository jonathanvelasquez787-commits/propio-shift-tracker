export function renderImportOutcome(context, duplicates, overlaps, futureRows = [], replacedLive = [], correctedOfficial = [], added = [], invalid = []) {
  const { ui, translateText, escapeHtml } = context;
  const el = document.getElementById('importSkippedSummary');
  if (!el) return;
  const reasons = {
    format: translateText('Formato no reconocido: se esperan los siete campos de Propio.'),
    'date-time': translateText('Fecha u hora inválida.'), duration: translateText('Duración inválida o fuera del límite.'),
    pay: translateText('Pago inválido o fuera del límite.'), flags: translateText('Billable y Dropped deben decir Yes o No.'),
    'duplicate-input': translateText('Repetida dentro del texto pegado; se leyó una sola vez.'),
  };
  const addedStatus = translateText('Agregada'), addedReason = translateText('Nuevo registro importado del historial.');
  const updatedStatus = translateText('Actualizada'), updatedReason = translateText('Reemplazó el registro estimado por los datos del historial de Propio.');
  const correctedStatus = translateText('Corregida'), correctedReason = translateText('El historial cambió: se actualizó la llamada que ya tenías.');
  const sameStatus = translateText('Sin cambios'), sameReason = translateText('Duplicado exacto de una llamada ya guardada.');
  const omittedStatus = translateText('Omitida'), futureReason = translateText('Termina en el futuro; revisá fecha, hora y duración.');
  const invalidStatus = translateText('No importada');
  const rows = [
    ...added.map(call => ({ call, status: addedStatus, reason: addedReason })),
    ...replacedLive.map(item => ({ call: item.call, status: updatedStatus, reason: updatedReason })),
    ...correctedOfficial.map(item => ({ call: item.call, status: correctedStatus, reason: correctedReason })),
    ...duplicates.map(call => ({ call, status: sameStatus, reason: sameReason })),
    ...overlaps.map(call => ({ call, pending: (context.reviews || []).some(review => review.id === `${call.customerId}|${call.startISO}`), status: omittedStatus, reason: ui`Traslapa con #${call.withCustomerId} (${call.withCallStart}).` })),
    ...futureRows.map(call => ({ call, status: omittedStatus, reason: futureReason })),
    ...invalid.map(call => ({ call, status: invalidStatus, reason: reasons[call.reason] || reasons.format })),
  ];
  const changed = added.length + replacedLive.length + correctedOfficial.length;
  for (const row of rows) if (row.pending) { row.status = translateText('Pendiente de vincular'); row.reason = translateText('Revisá las posibles coincidencias en el listado de llamadas.'); }
  const rowHtml = ({ call, status, reason }) => ui`<div class="import-outcome-row"><strong>#${escapeHtml(call.customerId || '—')} · ${escapeHtml(status)}</strong><span>${escapeHtml([call.callDate, call.callStart].filter(Boolean).join(' · '))}${call.line ? ui` · Línea ${call.line}` : ''}</span><p>${escapeHtml(reason)}</p></div>`;
  el.innerHTML = ui`<div class="recovery-card"><strong>Resultado de la última importación</strong><p class="note">${changed} guardada(s) · ${rows.length - changed} sin importar o sin cambios</p><details><summary>Revisar cada fila y su motivo</summary><div class="import-outcome-list"></div></details></div>`;
  fillOutcomeListOnOpen(el, rows, rowHtml);
  if (rows.some(row => row.pending)) el.insertAdjacentHTML('beforeend', `<button class="gap-edit-btn" type="button" data-open-call-pending>${escapeHtml(translateText('Revisar vínculos pendientes'))}</button>`);
  el.style.display = '';
}

// Hay una fila por llamada importada (cientos de miles con un CSV grande): armarlas todas al terminar congelaba la pantalla ~3 s
// y dejaba cientos de miles de nodos en la página. La lista (sin tope) se arma al abrir «Revisar cada fila» y sigue al bajar con el scroll.
const OUTCOME_SLICE_ROWS = 300;
function fillOutcomeListOnOpen(el, rows, rowHtml) {
  const details = el.querySelector('details'), list = el.querySelector('.import-outcome-list');
  if (!details || !list) return;
  let next = 0;
  const fill = () => {
    if (list.isConnected === false || next >= rows.length) return;
    list.insertAdjacentHTML('beforeend', rows.slice(next, next + OUTCOME_SLICE_ROWS).map(rowHtml).join(''));
    next += OUTCOME_SLICE_ROWS;
  };
  const fillWhileNearEnd = () => { while (next < rows.length && list.isConnected !== false && list.scrollTop + list.clientHeight >= list.scrollHeight - 400) fill(); };
  details.addEventListener('toggle', () => { if (details.open && !next) { fill(); fillWhileNearEnd(); } });
  list.addEventListener('scroll', fillWhileNearEnd, { passive: true });
}
