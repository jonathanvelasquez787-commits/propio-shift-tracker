import { ui, translateText, translateMarkup, displayLocale } from './i18n.js';
import { loadDetailViews } from './detail-views-loader.js';
import { scheduleNeedsReason } from './orden-model.js';
import { breakContractDay, canSignDay, contractIsActive, contractTypingProgress, signContractDays } from './schedule-contract.js';
// app-main.js injects schedule helpers; app-context.js owns shared state and editor offsets.
import {
  scheduleEditDay,
  setScheduleEditDay,
  scheduleOffsetMin,
  setScheduleOffsetMin,
  scheduleViewMode,
  scheduleWeekOffset,
  settings,
  state,
} from './app-context.js';

let WEEKDAYS, WEEKDAY_LABELS, WEEKDAY_LABELS_SHORT, appConfirm, defaultDaySchedule;
let ensureWeeklySchedule, formatHHMM, formatMinutes, formatWeekRangeLabel, iconHtml, isScheduleWeekPast;
let minutesToHHMM, onReinforcementDayMetadataChanged, pad, saveAll, snapshotHistoricalPlanning;
let startOfCycleWeek, timeLabel, toMinutes, toast, todayCallDateKey, weekStartKeyFromDate;
let canPersistLocalChanges, escapeHtml, askOrderReason, recordScheduleReason;
let baseDayConfigFor, dayConfigFor, openModal, closeModal;

export function configureScheduleContext(context) {
  ({ canPersistLocalChanges, escapeHtml, askOrderReason, recordScheduleReason, baseDayConfigFor, dayConfigFor, openModal, closeModal } = context);
  ({ WEEKDAYS, WEEKDAY_LABELS, WEEKDAY_LABELS_SHORT, appConfirm, defaultDaySchedule, ensureWeeklySchedule,
    formatHHMM, formatMinutes, formatWeekRangeLabel, iconHtml, isScheduleWeekPast, minutesToHHMM,
    onReinforcementDayMetadataChanged, pad, saveAll, snapshotHistoricalPlanning,
    startOfCycleWeek, timeLabel, toMinutes, toast, todayCallDateKey, weekStartKeyFromDate } = context);
}

    async function reviewScheduleChange(config, dayKeys, change, draft = false) {
      const owner = settings;
      const signature = () => JSON.stringify([readScheduleFormAsConfig(), activeScheduleTarget(), scheduleEditDay, scheduleViewMode, scheduleWeekOffset,
        scheduleOffsetMin, document.getElementById('lateArrivalModeInput')?.value]);
      const expected = signature(), view = await loadDetailViews({ retry: true });
      if (owner !== settings || signature() !== expected) return false;
      if (!view) { toast(translateText('No se pudo cargar el detalle. Cerrá y abrí esta sección para reintentar.')); return false; }
      return view.confirmSchedulePlan({ ui, translateText, escapeHtml, appConfirm, signature, toast, timeLabel,
        valid: () => settings === owner && (draft || canPersistLocalChanges()) && !(scheduleViewMode === 'week' && scheduleWeekIsPast(scheduleWeekOffset)),
        blockLabel: type => BLOCK_TYPE_LABELS[type] || type, barSegments: segs => daySegmentsHtml(segs) },
      { config, scope: scheduleViewMode === 'week' ? document.getElementById('scheduleWeekRangeLabel').textContent : '',
        keys: dayKeys, order: WEEKDAYS, labels: WEEKDAY_LABELS, shortLabels: WEEKDAY_LABELS_SHORT, target: activeScheduleTarget(), defaultDay: defaultDaySchedule(true),
        shiftLate: document.getElementById('lateArrivalModeInput')?.value === 'shift', draft }, change);
    }

    // "+1:00" / "-0:30" / "+0:00" — mismo formato que ya usa el resto de la app para horas (ver formatDuration), pero con signo explícito y sin segundos, ya que aquí el usuario razona en pasos de 15 min.
    function formatScheduleOffsetLabel(mins) {
      const sign = mins < 0 ? '-' : '+';
      const abs = Math.abs(mins);
      const h = Math.floor(abs / 60);
      const m = abs % 60;
      return `${sign}${h}:${pad(m)}`;
    }

    export function syncScheduleOffsetUI() {
      const valueEl = document.getElementById('scheduleOffsetValue');
      if (valueEl) valueEl.textContent = formatScheduleOffsetLabel(scheduleOffsetMin);
      const moreValue = document.getElementById('schedMoreValOffset');
      if (moreValue) moreValue.textContent = `${formatScheduleOffsetLabel(scheduleOffsetMin)} h`;
    }

    // Valores grises de la tarjeta "Más opciones" (lo que hoy tiene cada opción).
    export function updateScheduleMoreSummary() {
      const late = document.getElementById('lateArrivalModeInput');
      const lateValue = document.getElementById('schedMoreValLate');
      if (lateValue && late) lateValue.textContent = late.selectedOptions?.[0]?.textContent || '';
      const grace = document.getElementById('adherenceGraceMinInput');
      const goal = document.getElementById('adherenceGoalPctInput');
      const adherenceValue = document.getElementById('schedMoreValAdherence');
      if (adherenceValue && grace && goal) adherenceValue.textContent = ui`Gracia ${grace.value} min · Meta ${goal.value} %`;
    }

    // Mueve Inicio/Fin del turno Y todos los bloques del formulario por `scheduleOffsetMin` minutos — mismo desplazamiento para todo, así que el orden y la duración de cada bloque no cambian, solo su hora.
    export function applyScheduleOffset() {
      if (!scheduleOffsetMin) {
        toast(translateText('Elige cuánto ajustar el turno antes de aplicar.'));
        return;
      }
      const current = readBlocksFromEditor();
      if (!current.length) {
        toast(translateText('No hay bloques que ajustar en este día.'));
        return;
      }

      const startInput = document.getElementById('dayStartInput');
      const endInput = document.getElementById('dayEndInput');
      const shifted = current.map(b => ({ ...b, start: minutesToHHMM(toMinutes(b.start) + scheduleOffsetMin) }));
      const config = { off: document.getElementById('dayOffInput')?.checked || false,
        start: minutesToHHMM(toMinutes(formatHHMM(startInput.value)) + scheduleOffsetMin),
        end: minutesToHHMM(toMinutes(formatHHMM(endInput.value)) + scheduleOffsetMin), blocks: shifted };
      return reviewScheduleChange(config, [scheduleEditDay], () => {
        startInput.value = config.start; endInput.value = config.end;
        renderBlocksEditor(shifted);
        toast(ui`Turno ajustado ${formatScheduleOffsetLabel(scheduleOffsetMin)} — recuerda "Guardar día" para confirmar`);
        setScheduleOffsetMin(0); syncScheduleOffsetUI();
      }, true);
    }

    function scheduleWeekStartDate(offset = scheduleWeekOffset) {
      const base = startOfCycleWeek(new Date());
      return new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset * 7);
    }

    function scheduleWeekKeyForOffset(offset = scheduleWeekOffset) {
      return weekStartKeyFromDate(scheduleWeekStartDate(offset));
    }

    export function scheduleWeekIsPast(offset = scheduleWeekOffset) {
      return isScheduleWeekPast(scheduleWeekStartDate(offset));
    }

    // Contrato de horario (js/schedule-contract.js): los 7 días de la semana que se mira, con su fecha real.
    function scheduleWeekDays(offset = scheduleWeekOffset) {
      const start = scheduleWeekStartDate(offset);
      return Array.from({ length: 7 }, (_, i) => {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        return { day: WEEKDAYS[(date.getDay() + 6) % 7], date, key: todayCallDateKey(date) };
      });
    }

    function scheduleDateKeyForDay(day, offset = scheduleWeekOffset) {
      const found = scheduleWeekDays(offset).find(entry => entry.day === day);
      return found ? found.key : null;
    }

    // Solo la Semana específica tiene fechas; la Plantilla se repite cada semana y no se firma.
    function scheduleDayContracted(day = scheduleEditDay, offset = scheduleWeekOffset) {
      if (scheduleViewMode !== 'week') return false;
      const key = scheduleDateKeyForDay(day, offset);
      return !!key && contractIsActive(settings, key, todayCallDateKey());
    }

    // Horario que manda para ese día: el congelado por el contrato o el de la plantilla/semana.
    function scheduleStoredConfig(day, target = activeScheduleTarget()) {
      if (scheduleDayContracted(day)) return dayConfigFor(scheduleDateKeyForDay(day)) || target[day];
      return target[day];
    }

    function scheduleDayLabel(entry) {
      const month = new Intl.DateTimeFormat(displayLocale(), { month: 'short' }).format(entry.date).replace('.', '');
      return displayLocale() === 'en-US'
        ? `${WEEKDAY_LABELS_SHORT[entry.day]} ${month} ${entry.date.getDate()}`
        : `${WEEKDAY_LABELS_SHORT[entry.day]} ${entry.date.getDate()} ${month}`;
    }

    function scheduleWeekOverride(offset = scheduleWeekOffset) {
      const key = scheduleWeekKeyForOffset(offset);
      return (settings.scheduleOverridesByWeek && settings.scheduleOverridesByWeek[key]) || null;
    }

    export function scheduleWeekHasCustom(offset = scheduleWeekOffset) {
      return !!scheduleWeekOverride(offset);
    }

    // Clona la plantilla actual (ya migrada/normalizada por ensureWeeklySchedule) como punto de partida de un override nuevo
    function cloneWeeklyScheduleForOverride() {
      ensureWeeklySchedule();
      const out = {};
      WEEKDAYS.forEach(k => { out[k] = JSON.parse(JSON.stringify(settings.weeklySchedule[k])); });
      return out;
    }

    export function ensureScheduleWeekOverride(offset = scheduleWeekOffset) {
      const key = scheduleWeekKeyForOffset(offset);
      if (!settings.scheduleOverridesByWeek) settings.scheduleOverridesByWeek = {};
      if (!settings.scheduleOverridesByWeek[key]) settings.scheduleOverridesByWeek[key] = cloneWeeklyScheduleForOverride();
      return settings.scheduleOverridesByWeek[key];
    }

    export function removeScheduleWeekOverride(offset = scheduleWeekOffset) {
      snapshotHistoricalPlanning();
      const key = scheduleWeekKeyForOffset(offset);
      if (settings.scheduleOverridesByWeek) delete settings.scheduleOverridesByWeek[key];
    }

    // Objeto {mon..sun} sobre el que se está leyendo/escribiendo ahora mismo — la plantilla en modo 'template', o el override de la semana actual en modo 'week' (se crea si todavía no existe, salvo que la semana ya esté protegida por pasada
    function activeScheduleTarget({ createIfMissing = false } = {}) {
      if (scheduleViewMode === 'template') {
        ensureWeeklySchedule();
        return settings.weeklySchedule;
      }
      const existing = scheduleWeekOverride(scheduleWeekOffset);
      if (existing) return existing;
      if (createIfMissing && !scheduleWeekIsPast(scheduleWeekOffset)) return ensureScheduleWeekOverride(scheduleWeekOffset);
      // Semana sin personalizar (o ya pasada, protegida): se devuelve una vista de solo-lectura basada en la plantilla, sin crear ni guardar nada
      ensureWeeklySchedule();
      return settings.weeklySchedule;
    }

    // Horas cortas para la tira de la semana: "6–2" (sin minutos si son :00, sin AM/PM); con minutos "6:30–2:30".
    function shortShiftHour(hhmm) {
      const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
      if (!m) return '';
      const h24 = Number(m[1]) % 24;
      const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
      return m[2] === '00' ? String(h12) : h12 + ':' + m[2];
    }
    function shortShiftRange(start, end) {
      const a = shortShiftHour(start);
      const b = shortShiftHour(end);
      return a && b ? a + '–' + b : '';
    }

    // Chip "8 h de turno": calculado con los campos Inicio y Fin (si el fin es menor, el turno cruza la medianoche).
    export function updateShiftLenChip() {
      const chip = document.getElementById('schedShiftLenChip');
      if (!chip) return;
      const off = document.getElementById('dayOffInput');
      const a = /^(\d{1,2}):(\d{2})/.exec((document.getElementById('dayStartInput') || {}).value || '');
      const b = /^(\d{1,2}):(\d{2})/.exec((document.getElementById('dayEndInput') || {}).value || '');
      if ((off && off.checked) || !a || !b) { chip.textContent = ''; chip.hidden = true; return; }
      let mins = (Number(b[1]) * 60 + Number(b[2])) - (Number(a[1]) * 60 + Number(a[2]));
      if (mins <= 0) mins += 24 * 60;
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      chip.textContent = m ? ui`${h} h ${m} min de turno` : ui`${h} h de turno`;
      chip.hidden = false;
    }

    // Día de la semana de hoy según el reloj de la compu (cambia a las 12:00 am).
    export function scheduleTodayKey() {
      return WEEKDAYS[(new Date().getDay() + 6) % 7];
    }

    // «Hoy» solo se marca donde ese día es de verdad hoy: la Plantilla y la semana actual.
    function scheduleShowsToday() {
      return scheduleViewMode === 'template' || (scheduleViewMode === 'week' && scheduleWeekOffset === 0);
    }

    let markedTodayKey = null;

    // Título del día (nombre completo) + etiqueta «Hoy» cuando el día que se mira es hoy.
    function syncScheduleDayTitle() {
      const title = document.getElementById('schedDayCardTitle');
      if (!title) return;
      title.textContent = WEEKDAY_LABELS[scheduleEditDay] || translateText('Lunes');
      if (scheduleShowsToday() && scheduleEditDay === scheduleTodayKey()) {
        const chip = document.createElement('span');
        chip.className = 'sched-today-chip';
        chip.textContent = translateText('Hoy');
        title.appendChild(chip);
      }
    }

    // Pasada la medianoche, la marca de hoy se corre sola al día nuevo.
    export function refreshScheduleTodayMark() {
      if (markedTodayKey === scheduleTodayKey()) return;
      renderDayTabs();
      syncScheduleDayTitle();
    }

    // Al entrar a Horario queda marcado el día de hoy, salvo que el día que se estaba editando tenga cambios sin guardar.
    export function showScheduleToday() {
      const todayKey = scheduleTodayKey();
      if (scheduleEditDay === todayKey) { syncScheduleDayTitle(); renderDayTabs(); return; }
      if (scheduleFormIsDirty()) return;
      setScheduleEditDay(todayKey);
      syncShiftModalFields();
    }

    export function renderDayTabs() {
      const wrap = document.getElementById('scheduleDayTabs');
      if (!wrap) return;
      const target = activeScheduleTarget();
      const todayKey = scheduleTodayKey();
      const showToday = scheduleShowsToday();
      markedTodayKey = todayKey;
      wrap.innerHTML = WEEKDAYS.map(k => {
        const active = k === scheduleEditDay;
        const stored = scheduleStoredConfig(k, target);
        const contracted = scheduleDayContracted(k);
        const off = !stored || stored.off;
        const isToday = showToday && k === todayKey;
        const hours = off ? translateText('Libre') : shortShiftRange(stored.start, stored.end);
        return ui`<button class="day-tab ${active ? 'active' : ''} ${off ? 'off' : ''} ${isToday ? 'is-today' : ''} ${contracted ? 'is-contract' : ''}" data-day="${k}" type="button"><span class="day-tab-name">${WEEKDAY_LABELS_SHORT[k]}</span><span class="day-tab-hours">${hours}</span>${contracted ? `<span class="day-tab-lock" aria-hidden="true">${iconHtml('lock')}</span>` : ''}</button>`;
      }).join('');
      const todayTab = wrap.querySelector('.day-tab.is-today');
      if (todayTab) todayTab.setAttribute('aria-current', 'date');
      wrap.querySelectorAll('.day-tab').forEach(btn => {
        btn.addEventListener('click', () => {
          const nextDay = btn.getAttribute('data-day');
          // Clickear el tab que YA está activo no debe hacer nada. Antes esto igual llamaba a syncShiftModalFields, que relee el horario guardado y sobreescribe el formulario — descartando en silencio cualquier cambio sin guardar (ej.
          if (nextDay === scheduleEditDay) return;
          // Si hay cambios sin guardar en el día actual, se avisa antes de cambiar de tab y perderlos — mismo patrón de confirmación que ya usa el resto de la app (appConfirm).
          if (scheduleFormIsDirty()) {
            appConfirm(ui`Tienes cambios sin guardar en ${WEEKDAY_LABELS[scheduleEditDay]}. ¿Descartarlos y cambiar a ${WEEKDAY_LABELS[nextDay]}?`, () => {
              setScheduleEditDay(nextDay);
              syncShiftModalFields();
            });
            return;
          }
          setScheduleEditDay(nextDay);
          syncShiftModalFields();
        });
      });
    }

    // Pedido del usuario: unificar Trabajo/Break/Lunch en UNA sola lista de bloques en Horario — cada fila tiene Tipo (selector) + inicio + min, todos editables/agregables/eliminables exactamente igual, sin importar el tipo.
    const BLOCK_TYPE_LABELS = { work: translateText('Trabajo'), break: 'Break', lunch: 'Lunch' };

    // Pedido del usuario: Meta de Productividad configurable POR BLOQUE de Trabajo (reemplaza al viejo ratio global de "Margen"). Esta función arma la forma CANÓNICA de un bloque para comparar/guardar
    function normalizeBlockForCompare(b) {
      const type = BLOCK_TYPE_LABELS[String(b && b.type || '').toLowerCase()] ? String(b.type).toLowerCase() : 'work';
      const base = { type, start: formatHHMM((b && b.start) || '00:00'), dur: Math.max(0, Number(b && b.dur) || 0) };
      if (type === 'work') base.goalMin = Math.max(0, Number(b && b.goalMin) || 0);
      return base;
    }

    // Pedido del usuario (rediseño 100% visual de "Horario", timeline de bloques): ícono + subtítulo por tipo, puramente decorativos.
    // Guarda el NOMBRE del ícono, no el HTML ya renderizado: llamar a iconHtml() aquí arriba (a
    // nivel de módulo) revienta el arranque, porque este archivo se importa desde app-main.js y a
    // la vez importa iconHtml() de vuelta desde ahí (import circular) — en ese punto ICON todavía
    // no existe dentro de app-main.js, así que iconHtml() truena con "Cannot access 'ICON' before
    // initialization". Se llama a iconHtml(meta.iconName) recién donde se usa, en tiempo de
    // ejecución (ver renderBlocksEditor más abajo).
    export const BLOCK_TIMELINE_META = {
      work: { iconName: 'briefcase' },
      break: { iconName: 'coffee' },
      lunch: { iconName: 'utensils' },
    };

    // Duración legible ("2h 10m" / "45 min" / "1h") para la píldora de la tarjeta
    export function formatBlockDurationLabel(mins) {
      const total = Math.max(0, Math.round(Number(mins) || 0));
      const h = Math.floor(total / 60);
      const m = total % 60;
      if (h <= 0) return `${m} min`;
      if (m === 0) return `${h}h`;
      return `${h}h ${m}m`;
    }


    // Inicio y Fin del día siguen a los bloques: el «Desde» del primer bloque y el «Hasta» del último los mueven, y un bloque que sale de la ventana la amplía.
    function shiftWindowSpan() {
      const sIn = document.getElementById('dayStartInput'), eIn = document.getElementById('dayEndInput');
      if (!sIn || !eIn || !sIn.value || !eIn.value) return null;
      const a = toMinutes(formatHHMM(sIn.value)), f = toMinutes(formatHHMM(eIn.value));
      const len = ((f - a) % 1440 + 1440) % 1440 || 1440;
      const slack = (1440 - len) / 2;
      const off = t => { const p = ((t - a) % 1440 + 1440) % 1440; return p < len + slack ? p : p - 1440; };
      return { sIn, eIn, a, f, len, off };
    }

    function blockRowSpan(row) {
      const sv = row.querySelector('.block-start-input')?.value, ev = row.querySelector('.block-end-input')?.value;
      if (!sv || !ev) return null;
      const s = toMinutes(formatHHMM(sv)), e = toMinutes(formatHHMM(ev));
      return { s, e, dur: (e - s + 1440) % 1440 };
    }

    export function stampBlockRows() {
      document.querySelectorAll('#blocksEditorList .block-row').forEach(row => {
        const sp = blockRowSpan(row);
        if (sp) { row.dataset.prevStart = String(sp.s); row.dataset.prevEnd = String(sp.e); }
      });
    }

    // Dice si el bloque era el primero y/o el último del día según lo último que se vio (los tiempos guardados en la fila).
    function blockRowEdges(row, w) {
      const span = r => { const s = Number(r.dataset.prevStart), e = Number(r.dataset.prevEnd); return Number.isFinite(s) && Number.isFinite(e) ? { from: w.off(s), to: w.off(s) + (e - s + 1440) % 1440 } : null; };
      const mine = span(row);
      if (!mine) return { first: false, last: false };
      const others = Array.from(document.querySelectorAll('#blocksEditorList .block-row')).filter(r => r !== row).map(span).filter(Boolean);
      return { first: others.every(o => mine.from <= o.from), last: others.every(o => mine.to >= o.to) };
    }

    // startEdge / endEdge: el turno sigue al primer «Desde» / al último «Hasta» (también al acortarse); si no, solo se amplía cuando un bloque se sale.
    export function fitShiftWindowToBlocks({ startEdge = false, endEdge = false } = {}) {
      const w = shiftWindowSpan();
      if (!w) return;
      let lo = Infinity, hi = -Infinity;
      document.querySelectorAll('#blocksEditorList .block-row').forEach(row => {
        const sp = blockRowSpan(row);
        if (!sp || !sp.dur) return;
        const so = w.off(sp.s);
        lo = Math.min(lo, so);
        hi = Math.max(hi, so + sp.dur);
      });
      if (!isFinite(lo)) return;
      const wrap = m => ((m % 1440) + 1440) % 1440;
      const nextA = wrap(startEdge || lo < 0 ? w.a + lo : w.a);
      const nextF = wrap(endEdge || hi > w.len ? w.a + hi : w.f);
      if (nextA === w.a && nextF === w.f) return;
      w.sIn.value = minutesToHHMM(nextA);
      w.eIn.value = minutesToHHMM(nextF);
      document.querySelectorAll('#blocksEditorList .block-row').forEach(row => updateScheduleRowSummary(row));
      updateShiftLenChip();
      renderDayBar();
    }

    export function followShiftWindow(row, which) {
      const w = shiftWindowSpan(), sp = blockRowSpan(row);
      if (!w || !sp) return;
      const edges = blockRowEdges(row, w);
      fitShiftWindowToBlocks({ startEdge: which === 'start' && edges.first, endEdge: which === 'end' && edges.last });
      row.dataset.prevStart = String(sp.s);
      row.dataset.prevEnd = String(sp.e);
    }

    export function renderBlocksEditor(blocks) {
      const list = document.getElementById('blocksEditorList');
      if (!list) return;
      const anchor = toMinutes(document.getElementById('dayStartInput')?.value || '00:00');
      const order = block => (toMinutes(formatHHMM(block.start)) - anchor + 1440) % 1440;
      const arr = Array.isArray(blocks) ? [...blocks].sort((a,b) => order(a) - order(b)) : [];
      list.innerHTML = arr.map((b, i) => {
        const type = BLOCK_TYPE_LABELS[String(b?.type || '').toLowerCase()] ? String(b.type).toLowerCase() : 'work';
        // Pedido del usuario: mostrar "Inicio" + "Fin" (hora) en vez de "Inicio" + "Min" (duración)
        const startVal = formatHHMM(b?.start || '09:00');
        const durVal = Number(b?.dur) || 0;
        const endVal = minutesToHHMM(toMinutes(startVal) + durVal);
        // Pedido del usuario: Meta de Productividad EN MINUTOS por cada bloque de Trabajo — campo nuevo, visible solo cuando Tipo = Trabajo (oculto para Break/Lunch, que no tienen este concepto).
        const rawGoalMin = Number(b?.goalMin);
        const goalVal = (Number.isFinite(rawGoalMin) && rawGoalMin >= 0) ? rawGoalMin : durVal;
        // Ver comentario junto a BLOCK_TIMELINE_META/ formatBlockDurationLabel arriba: `meta`/`durationLabel` son solo para pintar la tarjeta (ícono, subtítulo, píldora de duración)
        const meta = BLOCK_TIMELINE_META[type] || BLOCK_TIMELINE_META.work;
        const durationLabel = formatBlockDurationLabel(durVal);
        const nextDayLabel = toMinutes(startVal) < anchor ? translateText('Inicio al día siguiente')
          : toMinutes(startVal) + durVal >= 1440 ? translateText('Fin al día siguiente') : '';
        // Ver comentario junto a `.sched-tl-hour` en el CSS: la hora de inicio se repite aquí como texto suelto a la izquierda de la línea/punto conector
        return ui`
        <div class="block-row sched-tl-item sched-bk" data-block-row="${i}" data-block-type="${type}">
          <div class="sched-tl-hour" hidden aria-hidden="true">${startVal}</div>
          <div class="sched-tl-card">
            <div class="sched-bk-top">
              <span class="sched-tl-icon">${iconHtml(meta.iconName)}</span>
              <div class="sched-tl-titles">
                <span class="sched-bk-name sched-bk-name-pick">
                  <select class="block-type-input sched-bk-name-select" aria-label="Tipo de bloque">
                    <option value="work"${type === 'work' ? ' selected' : ''}>${BLOCK_TYPE_LABELS.work}</option>
                    <option value="break"${type === 'break' ? ' selected' : ''}>${BLOCK_TYPE_LABELS.break}</option>
                    <option value="lunch"${type === 'lunch' ? ' selected' : ''}>${BLOCK_TYPE_LABELS.lunch}</option>
                  </select>
                  <svg class="ic-svg sched-bk-name-chev" viewBox="0 0 24 24" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
                </span>
                <div class="sched-tl-subtitle">${nextDayLabel}</div>
              </div>
              <span class="sched-tl-duration">${durationLabel}</span>
              <button type="button" class="gap-edit-btn block-remove-btn sched-tl-remove" data-remove-block="${i}" aria-label="Eliminar bloque ${i + 1}"><svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
            </div>
            <div class="sched-bk-fields">
              <label class="sched-bk-field"><span>Desde</span><input type="time" class="block-start-input sched-tl-time-input" inputmode="numeric" value="${startVal}"/></label>
              <label class="sched-bk-field"><span>Hasta</span><input type="time" class="block-end-input sched-tl-time-input" inputmode="numeric" value="${endVal}"/></label>
              <label class="sched-bk-field block-goal-field sched-tl-goal" style="${type === 'work' ? '' : 'display:none;'}"><span>Meta (min)</span><input type="number" class="block-goal-input" inputmode="numeric" min="0" step="1" value="${goalVal}"/></label>
            </div>
          </div>
        </div>
      `;
      }).join('') || translateMarkup('<div class="note" style="margin:0;">Sin bloques configurados. Usa "+ Trabajo", "+ Break" o "+ Lunch" para empezar.</div>');
      stampBlockRows();
      renderDayBar();
    }


    function barHourLabel(min, withSuffix) {
      const total = ((min % 1440) + 1440) % 1440;
      const h24 = Math.floor(total / 60);
      const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
      return h12 + ':' + String(total % 60).padStart(2, '0') + (withSuffix ? ' ' + (h24 < 12 ? 'AM' : 'PM') : '');
    }
    // Tramos de la barra del día (Horario y revisión del horario): mismo ancho, ícono + nombre + horas + duración.
    export function daySegmentsHtml(segs) {
      const clock = min => { const t = ((min % 1440) + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
      return segs.map(({ type, startMin, dur }) => {
        const t = BLOCK_TYPE_LABELS[type] ? type : 'work';
        const durLabel = formatBlockDurationLabel(dur);
        const range = clock(startMin) + ' - ' + clock(startMin + dur);
        const icon = typeof iconHtml === 'function' ? `<span class="sched-bar-ic">${iconHtml((BLOCK_TIMELINE_META[t] || BLOCK_TIMELINE_META.work).iconName)}</span>` : '';
        return `<span class="sched-bar-seg" data-bar-type="${t}" title="${BLOCK_TYPE_LABELS[t]} ${range} (${durLabel})"><span class="sched-bar-head">${icon}<span class="sched-bar-name">${BLOCK_TYPE_LABELS[t]}</span></span><span class="sched-bar-range">${clock(startMin)}<span class="sched-bar-to"> - ${clock(startMin + dur)}</span></span><span class="sched-bar-dur">${durLabel}</span></span>`;
      }).join('');
    }

    // Barra del día (solo lectura): una fila con un segmento por bloque, todos del mismo ancho. El nombre y la hora de fin solo se ven en escritorio (CSS).
    export function renderDayBar() {
      const bar = document.getElementById('schedDayBar');
      const ticks = document.getElementById('schedDayBarTicks');
      if (!bar || !ticks) return;
      const startRaw = document.getElementById('dayStartInput')?.value || '';
      const endRaw = document.getElementById('dayEndInput')?.value || '';
      if (!startRaw || !endRaw) { bar.innerHTML = ''; ticks.innerHTML = ''; return; }
      const shiftStart = toMinutes(formatHHMM(startRaw));
      let total = toMinutes(formatHHMM(endRaw)) - shiftStart;
      if (total <= 0) total += 1440;
      const rows = Array.from(document.querySelectorAll('#blocksEditorList .block-row')).map(row => {
        const st = toMinutes(formatHHMM(row.querySelector('.block-start-input')?.value || '00:00'));
        const en = toMinutes(formatHHMM(row.querySelector('.block-end-input')?.value || '00:00'));
        return { type: row.querySelector('.block-type-input')?.value || 'work', from: ((st - shiftStart) % 1440 + 1440) % 1440, dur: ((en - st) % 1440 + 1440) % 1440 };
      }).filter(r => r.dur > 0 && r.from < total).sort((x, y) => x.from - y.from);
      let cursor = 0;
      const segs = [];
      for (const r of rows) {
        const from = Math.max(r.from, cursor);
        const dur = Math.min(r.dur - (from - r.from), total - from);
        if (dur <= 0) continue;
        segs.push({ type: r.type, startMin: shiftStart + from, dur });
        cursor = from + dur;
      }
      const html = daySegmentsHtml(segs);
      bar.innerHTML = html;
      ticks.innerHTML = '';
    }

    // Franja de bloques bajo "Meta diaria" (Inicio): mismos tramos que la barra del Horario, con los bloques efectivos del día activo.
    export function renderHomeBlocksFold({ slots, isToday, noData, barStyle, elapsedMin }) {
      const fold = document.getElementById('homeBlocksFold');
      const bar = document.getElementById('homeDayBar');
      if (!fold || !bar) return;
      const segs = (Array.isArray(slots) ? slots : [])
        .map(s => ({ type: String(s.type || '').toLowerCase(), startMin: s.startMin, dur: s.endMin - s.startMin }))
        .filter(s => BLOCK_TYPE_LABELS[s.type] && s.dur > 0);
      fold.style.display = segs.length ? '' : 'none';
      fold.parentElement?.classList?.toggle('has-blocks-fold', segs.length > 0);
      const title = document.getElementById('homeBlocksTitle');
      if (title) {
        if (noData) title.textContent = isToday ? translateText('Bloques de hoy · sin datos: día libre') : translateText('Bloques del día · sin datos: día libre');
        else title.textContent = isToday ? translateText('Bloques de hoy') : translateText('Bloques del día');
      }
      fold.classList?.toggle('is-nodata', !!noData);
      fold.dataset.barStyle = barStyle || 'top';
      const sig = segs.map(s => `${s.type}:${s.startMin}:${s.dur}`).join('|');
      if (bar.dataset.sig !== sig) {
        bar.dataset.sig = sig;
        bar.innerHTML = daySegmentsHtml(segs);
      }
      // Los bloques que ya terminaron se apagan; corre en cada tick, sin repintar la franja.
      bar.childNodes?.forEach((el, i) => el.classList.toggle('is-past', segs[i].startMin + segs[i].dur <= elapsedMin));
    }

    export function updateScheduleRowSummary(row) {
      const start = formatHHMM(row.querySelector('.block-start-input')?.value || '00:00');
      const end = formatHHMM(row.querySelector('.block-end-input')?.value || '00:00');
      const duration = (toMinutes(end) - toMinutes(start) + 1440) % 1440;
      const type = row.querySelector('.block-type-input')?.value || 'work', meta = BLOCK_TIMELINE_META[type] || BLOCK_TIMELINE_META.work;
      const anchor = toMinutes(document.getElementById('dayStartInput')?.value || '00:00');
      const note = toMinutes(start) < anchor ? translateText('Inicio al día siguiente') : toMinutes(end) < toMinutes(start) ? translateText('Fin al día siguiente') : '';
      for (const [selector,value] of [['.sched-tl-hour',start],['.sched-tl-duration',formatBlockDurationLabel(duration)],['.sched-tl-subtitle',note]]) {
        const element=row.querySelector(selector);if(element)element.textContent=value;
      }
      const icon=row.querySelector('.sched-tl-icon');if(icon)icon.innerHTML=iconHtml(meta.iconName);
      return duration;
    }

    // Conserva el orden del editor y despliega los finales que caen después de medianoche.
    function readBlocksFromEditor() {
      const rows = document.querySelectorAll('#blocksEditorList .block-row');
      return Array.from(rows).map(row => {
        const typeInput = row.querySelector('.block-type-input');
        const startInput = row.querySelector('.block-start-input');
        const endInput = row.querySelector('.block-end-input');
        const goalInput = row.querySelector('.block-goal-input');
        const type = BLOCK_TYPE_LABELS[typeInput ? typeInput.value : ''] ? typeInput.value : 'work';
        const start = formatHHMM(startInput ? startInput.value : '09:00');
        const end = formatHHMM(endInput ? endInput.value : start);
        const dur = (toMinutes(end) - toMinutes(start) + 1440) % 1440;
        return normalizeBlockForCompare({ type, start, dur, goalMin: goalInput ? goalInput.value : 0 });
      });
    }

    // Inicio y fin iguales son ambiguos; un final anterior representa el día siguiente.
    function blockRowsWithEqualTimes() {
      const rows = document.querySelectorAll('#blocksEditorList .block-row');
      const offenders = [];
      Array.from(rows).forEach((row, i) => {
        const typeInput = row.querySelector('.block-type-input');
        const startInput = row.querySelector('.block-start-input');
        const endInput = row.querySelector('.block-end-input');
        if (!startInput || !endInput) return;
        const start = formatHHMM(startInput.value);
        const end = formatHHMM(endInput.value);
        if (toMinutes(end) === toMinutes(start)) {
          const type = BLOCK_TYPE_LABELS[typeInput ? typeInput.value : ''] ? typeInput.value : 'work';
          offenders.push({ index: i, typeLabel: BLOCK_TYPE_LABELS[type], start, end });
        }
      });
      return offenders;
    }

    function blockEqualTimesMessage(offenders) {
      const first = offenders[0];
      const extra = offenders.length > 1 ? ui` (y ${offenders.length - 1} más)` : '';
      return ui`${first.typeLabel} ${timeLabel(first.start)}–${timeLabel(first.end)} tiene inicio y fin iguales${extra}. Ajusta una de las dos horas.`;
    }

    // "+ Agregar bloque": toma lo que ya está en el formulario (para no perder ediciones a medio hacer en filas existentes) y le agrega una fila nueva al final. Pedido del usuario :

    // Pedido del usuario ("qué más sería buena idea que se hiciera automático al agregar un bloque"): antes Tipo/Duración del bloque nuevo eran SIEMPRE fijos (Break, 15 min), sin importar qué venía antes ni cuánto turno quedaba

    // Tipo sugerido para el próximo bloque — ver comentario de v289 arriba
    // para el criterio completo.
    function suggestNextBlockType(current, lastEndingBlock, newStart) {
      if (!current.length || !lastEndingBlock) return 'work';
      if (lastEndingBlock.type !== 'work') return 'work';
      const hasLunch = current.some(b => b.type === 'lunch');
      if (!hasLunch) {
        const dayStartVal = document.getElementById('dayStartInput')?.value;
        const dayEndVal = document.getElementById('dayEndInput')?.value;
        if (dayStartVal && dayEndVal) {
          const startMin = toMinutes(formatHHMM(dayStartVal));
          let endMin = toMinutes(formatHHMM(dayEndVal));
          if (endMin < startMin) endMin += 1440;
          if (endMin > startMin) {
            const midpointMin = startMin + (endMin - startMin) / 2;
            const nextMin = toMinutes(newStart) < startMin ? toMinutes(newStart) + 1440 : toMinutes(newStart);
            if (nextMin >= midpointMin) return 'lunch';
          }
        }
      }
      return 'break';
    }

    // Duración sugerida para el próximo bloque — ver comentario de v289
    // arriba para el criterio completo (tope de 130 min en Trabajo, y
    // recorte para no sugerir pasarse del fin del turno).
    function suggestNextBlockDuration(type, newStart) {
      const dayEndVal = document.getElementById('dayEndInput')?.value;
      const dayStartMin = toMinutes(formatHHMM(document.getElementById('dayStartInput')?.value || '00:00'));
      let dayEndMin = dayEndVal ? toMinutes(formatHHMM(dayEndVal)) : null;
      if (dayEndMin !== null && dayEndMin < dayStartMin) dayEndMin += 1440;
      const nextMin = toMinutes(newStart) < dayStartMin ? toMinutes(newStart) + 1440 : toMinutes(newStart);
      const remainingMin = dayEndMin !== null ? dayEndMin - nextMin : null;
      let dur = type === 'lunch' ? 50 : type === 'break' ? 15 : 130;
      if (remainingMin !== null && remainingMin > 0) dur = Math.min(dur, remainingMin);
      return dur;
    }

    export function addBlockRow(forcedType) {
      const current = readBlocksFromEditor();
      let newStart = '09:00';
      let lastEndingBlock = null;
      if (current.length) {
        let maxEnd = -Infinity;
        const anchor = toMinutes(formatHHMM(document.getElementById('dayStartInput')?.value || '00:00'));
        current.forEach(b => {
          const start = toMinutes(b.start) < anchor ? toMinutes(b.start) + 1440 : toMinutes(b.start);
          const end = start + b.dur;
          if (end > maxEnd) { maxEnd = end; lastEndingBlock = b; }
        });
        newStart = minutesToHHMM(maxEnd);
      }
      const type = (typeof forcedType === 'string' && BLOCK_TYPE_LABELS[forcedType]) ? forcedType : suggestNextBlockType(current, lastEndingBlock, newStart);
      const dur = suggestNextBlockDuration(type, newStart);
      current.push({ type, start: newStart, dur });
      renderBlocksEditor(current);
      fitShiftWindowToBlocks();

      // Pedido del usuario: si la lista de bloques ya es larga, el bloque recién agregado (siempre al final) puede caer fuera de la vista — se desliza la pantalla hasta él. `block:
      const newRow = document.querySelector(`#blocksEditorList .block-row[data-block-row="${current.length - 1}"]`);
      if (newRow && newRow.scrollIntoView) {
        newRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }

    // Eliminar una fila: se relee el estado actual del formulario (para no perder ediciones de las OTRAS filas) y se vuelve a pintar sin la fila quitada.
    export function removeBlockRowAt(idx) {
      const current = readBlocksFromEditor();
      const w = shiftWindowSpan(), gone = w && document.querySelectorAll('#blocksEditorList .block-row')[idx], edges = gone ? blockRowEdges(gone, w) : { first: false, last: false };
      current.splice(idx, 1);
      renderBlocksEditor(current);
      fitShiftWindowToBlocks({ startEdge: edges.first, endEdge: edges.last });
    }

    // Habilita/deshabilita los campos del día (Día libre, Inicio, Fin, bloques + "+ Agregar bloque") y los botones de copiar/guardar
    function setScheduleFormDisabled(disabled) {
      ['dayOffInput', 'dayStartInput', 'dayEndInput', 'addWorkBlockBtn', 'addBreakBlockBtn', 'addLunchBlockBtn', 'copyDayToAllBtn', 'copyWeekendBtn', 'saveShiftWindowBtn', 'scheduleOffsetMinusBtn', 'scheduleOffsetPlusBtn', 'scheduleOffsetApplyBtn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = disabled;
      });
      const list = document.getElementById('blocksEditorList');
      if (list) list.querySelectorAll('input, select, button').forEach(el => { el.disabled = disabled; });
    }

    // Pedido del usuario: "Plantilla" y "Semana específica" se veían casi idénticas (mismo formulario)
    function syncScheduleModeBanner(isWeekMode, hasCustom = false) {
      const accordion = document.getElementById('scheduleConfigAccordion');
      const banner = document.getElementById('scheduleModeBanner');
      const bannerText = document.getElementById('scheduleModeBannerText');
      const bannerIcon = banner ? banner.querySelector('.sched-mode-banner-icon') : null;
      if (accordion) accordion.classList.toggle('sched-week-active', isWeekMode && hasCustom);
      if (!banner || !bannerText || !bannerIcon) return;
      if (!isWeekMode) {
        banner.className = 'sched-mode-banner tone-template';
        bannerIcon.innerHTML = iconHtml('repeat');
        bannerText.textContent = translateText('Tu horario de siempre · se repite cada semana');
      } else if (!hasCustom) {
        banner.className = 'sched-mode-banner tone-template';
        bannerIcon.innerHTML = iconHtml('eye');
        bannerText.textContent = translateText('Viendo tu plantilla como referencia — activa "Personalizar esta semana" para editar solo esta semana.');
      } else {
        const weekStart = scheduleWeekStartDate(scheduleWeekOffset);
        const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6);
        banner.className = 'sched-mode-banner tone-week';
        bannerIcon.innerHTML = iconHtml('calendar');
        bannerText.textContent = ui`Editando SOLO ${formatWeekRangeLabel(weekStart, weekEnd)} — tu plantilla no se toca.`;
      }
    }

    function syncScheduleWeekNavUI() {
      const nav = document.getElementById('scheduleWeekNav');
      if (!nav) return;
      const isWeekMode = scheduleViewMode === 'week';
      nav.style.display = isWeekMode ? '' : 'none';
      document.querySelectorAll('#scheduleModeTabs .day-tab').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-mode') === scheduleViewMode);
      });
      // Bug reportado por el usuario ("ninguno de los horarios que quiero hacer me funciona", en ambos modos):
      if (!isWeekMode) {
        setScheduleFormDisabled(false);
        syncScheduleModeBanner(false);
        syncScheduleContractUI();
        return;
      }

      const weekStart = scheduleWeekStartDate(scheduleWeekOffset);
      const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6);
      const rangeLabel = document.getElementById('scheduleWeekRangeLabel');
      if (rangeLabel) {
        rangeLabel.textContent = `${scheduleWeekOffset === 0 ? translateText('Semana actual · ') : ''}${formatWeekRangeLabel(weekStart, weekEnd)}`;
      }

      const isPast = scheduleWeekIsPast(scheduleWeekOffset);
      const hasCustom = scheduleWeekHasCustom(scheduleWeekOffset);
      const dayContracted = scheduleDayContracted();
      const customInput = document.getElementById('scheduleWeekCustomInput');
      const lockedNote = document.getElementById('scheduleWeekLockedNote');
      if (customInput) {
        customInput.checked = hasCustom;
        customInput.disabled = isPast || dayContracted;
      }
      if (lockedNote) lockedNote.style.display = isPast ? '' : 'none';

      // Editable solo si: no está protegida por pasada, Y ya se activó
      // "Personalizar esta semana" (si no, se está viendo la plantilla nada
      // más como referencia, de solo lectura, hasta que se active).
      setScheduleFormDisabled(isPast || !hasCustom || dayContracted);
      syncScheduleModeBanner(true, hasCustom);
      syncScheduleContractUI(isPast);
    }

    export function syncShiftModalFields() {
      ensureWeeklySchedule();
      const target = activeScheduleTarget();
      const cfg = scheduleStoredConfig(scheduleEditDay, target) || defaultDaySchedule(true);
      const dayOffInput = document.getElementById('dayOffInput');
      const startInput = document.getElementById('dayStartInput');
      const endInput = document.getElementById('dayEndInput');
      const lateSelect = document.getElementById('lateArrivalModeInput');
      const blocks = Array.isArray(cfg.blocks) ? cfg.blocks : [];

      if (dayOffInput) dayOffInput.checked = !!cfg.off;
      if (startInput) startInput.value = formatHHMM(cfg.start || '07:00');
      if (endInput) endInput.value = formatHHMM(cfg.end || '15:00');
      // Pedido del usuario: título de la tarjeta de cabecera del día muestra el NOMBRE COMPLETO del día activo (ver `.sched-day-card- title` en el CSS/HTML)
      syncScheduleDayTitle();
      updateShiftLenChip();
      renderBlocksEditor(blocks);
      if (lateSelect) lateSelect.value = settings.lateArrivalMode || 'anchor';
      // Pedido del usuario (v147): Adherencia vuelve a Horario (pasó por
      // Avisos en v145 y por Ajustes en v146) — global, no depende de
      // scheduleEditDay, mismo criterio que ya usaba antes de v145.
      const adherenceGraceMinInput = document.getElementById('adherenceGraceMinInput');
      if (adherenceGraceMinInput && document.activeElement !== adherenceGraceMinInput) adherenceGraceMinInput.value = settings.adherenceGraceMin;
      const adherenceGoalPctInput = document.getElementById('adherenceGoalPctInput');
      if (adherenceGoalPctInput && document.activeElement !== adherenceGoalPctInput) adherenceGoalPctInput.value = settings.adherenceGoalPct;
      updateScheduleMoreSummary();
      renderDayTabs();
      syncScheduleWeekNavUI();
      // El ajuste de turno es por-visita, no por-día: cambiar de día (o de semana) sin haber tocado "Aplicar a todos" debe dejarlo en 0:00 para el día nuevo, no arrastrar el valor del día anterior.
      setScheduleOffsetMin(0);
      syncScheduleOffsetUI();
    }

    function readScheduleFormAsConfig() {
      const dayOffInput = document.getElementById('dayOffInput');
      const startInput = document.getElementById('dayStartInput');
      const endInput = document.getElementById('dayEndInput');
      if (!startInput || !endInput) return null;
      return {
        off: dayOffInput ? dayOffInput.checked : false,
        start: formatHHMM(startInput.value),
        end: formatHHMM(endInput.value),
        blocks: readBlocksFromEditor(),
      };
    }

    // Bug reportado por el usuario: "Guardar día"/"Copiar a todos los días" parecían no hacer nada. Causa real:
    export function scheduleFormIsDirty() {
      const cfg = readScheduleFormAsConfig();
      if (!cfg) return false;
      if (scheduleDayContracted()) return false;
      const stored = activeScheduleTarget()[scheduleEditDay];
      // Mismo normalizeBlockForCompare que ya usa readBlocksFromEditor (ver ahí) — necesario desde que los bloques de Trabajo llevan `goalMin` (Meta de Productividad):
      const storedBlocks = (stored && Array.isArray(stored.blocks) ? stored.blocks : [])
        .map(normalizeBlockForCompare);
      const storedNormalized = {
        off: !!(stored && stored.off),
        start: formatHHMM((stored && stored.start) || '07:00'),
        end: formatHHMM((stored && stored.end) || '15:00'),
        blocks: storedBlocks,
      };
      const lateSelect = document.getElementById('lateArrivalModeInput');
      const lateDirty = !!lateSelect && lateSelect.value !== (settings.lateArrivalMode || 'anchor');
      return lateDirty || JSON.stringify(cfg) !== JSON.stringify(storedNormalized);
    }

    // Valida que TODOS los bloques del día (Trabajo/Break/Lunch, unificados en cfg.blocks) (a) queden dentro de la ventana de turno (inicio–fin) y (b) no se crucen entre sí
    function validateDayConfig(cfg) {
      const errors = [];
      if (!cfg || cfg.off) return { valid: true, errors };

      const dayStart = toMinutes(formatHHMM(cfg.start));
      let dayEnd = toMinutes(formatHHMM(cfg.end));
      if (dayEnd === dayStart) {
        errors.push(translateText('La hora de fin debe ser después del inicio del turno.'));
        return { valid: false, errors };
      }
      if (dayEnd < dayStart) dayEnd += 1440;

      const typeLabel = { work: 'Trabajo', break: 'Break', lunch: 'Lunch' };
      const counters = { work: 0, break: 0, lunch: 0 };
      const segments = [];
      (Array.isArray(cfg.blocks) ? cfg.blocks : []).forEach((b) => {
        if (!b || !(Number(b.dur) > 0) || !b.start) return;
        const type = String(b.type || '').toLowerCase();
        if (!typeLabel[type]) return;
        counters[type] += 1;
        const clockStart = toMinutes(formatHHMM(b.start));
        const s = clockStart < dayStart ? clockStart + 1440 : clockStart;
        const label = `${typeLabel[type]} ${counters[type]}`;
        segments.push({ label, start: s, end: s + Number(b.dur) });
        // Pedido del usuario: Meta de Productividad por bloque no puede ser
        // mayor que la propia duración del bloque — no tendría sentido
        // pedir más minutos productivos de los que el bloque dura.
        if (type === 'work') {
          const goalMin = Number(b.goalMin) || 0;
          if (goalMin > Number(b.dur)) {
            errors.push(ui`${label}: la meta productiva (${formatMinutes(goalMin)} min) no puede ser mayor que la duración del bloque (${formatMinutes(Number(b.dur))} min).`);
          }
        }
      });

      segments.forEach(seg => {
        if (seg.start < dayStart || seg.end > dayEnd) {
          errors.push(ui`${seg.label} (${timeLabel(minutesToHHMM(seg.start))}–${timeLabel(minutesToHHMM(seg.end))}) queda fuera del turno (${timeLabel(cfg.start)}–${timeLabel(cfg.end)}).`);
        }
      });

      for (let i = 0; i < segments.length; i++) {
        for (let j = i + 1; j < segments.length; j++) {
          const a = segments[i], b = segments[j];
          if (a.start < b.end && b.start < a.end) {
            errors.push(ui`${a.label} y ${b.label} se cruzan.`);
          }
        }
      }

      return { valid: errors.length === 0, errors };
    }

    function persistScheduleMutation(change) {
      const ownerSettings = settings, ownerState = state;
      const previousSettings = JSON.parse(JSON.stringify(settings)), previousState = JSON.parse(JSON.stringify(state));
      change();
      if (saveAll({render:false}) === false) {
        for (const [current, owner, previous] of [[settings, ownerSettings, previousSettings], [state, ownerState, previousState]]) {
          if (current !== owner) continue;
          Object.keys(owner).forEach(key => delete owner[key]);
          Object.assign(owner, previous);
        }
        return false;
      }
      onReinforcementDayMetadataChanged(todayCallDateKey());
      return true;
    }

    // ---- Contrato de horario ----
    // Fila «Contrato» bajo las pestañas de día (solo Semana específica): firmar, ver o romper.
    export function syncScheduleContractUI(isPast = false) {
      const box = document.getElementById('scheduleContractBox');
      if (!box) return;
      const show = scheduleViewMode === 'week' && !isPast;
      box.hidden = !show;
      if (!show) return;
      const key = scheduleDateKeyForDay(scheduleEditDay);
      const signed = scheduleDayContracted();
      const signable = !!key && canSignDay(settings, key, todayCallDateKey());
      const entry = scheduleWeekDays().find(item => item.key === key);
      const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
      box.classList.toggle('is-signed', signed);
      set('scheduleContractTitle', signed ? translateText('Contrato firmado') : translateText('Contrato'));
      set('scheduleContractValue', signed && entry ? scheduleDayLabel(entry) : signable ? translateText('Sin firmar') : translateText('Se firma un día antes'));
      const main = document.getElementById('scheduleContractMainBtn');
      if (main) { main.disabled = !signable; main.classList.toggle('is-idle', !signable && !signed); }
      const arrow = document.getElementById('scheduleContractArrow');
      if (arrow) arrow.toggleAttribute('hidden', !signable); // un SVG no tiene la propiedad hidden
      const breakBtn = document.getElementById('scheduleContractBreakBtn');
      if (breakBtn) breakBtn.hidden = !signed;
      const hint = document.getElementById('scheduleContractHint');
      if (hint) hint.hidden = !signed;
    }

    export function openContractSignModal() {
      if (scheduleViewMode !== 'week' || scheduleWeekIsPast(scheduleWeekOffset)) return;
      const today = todayCallDateKey();
      const key = scheduleDateKeyForDay(scheduleEditDay);
      if (!key || !canSignDay(settings, key, today)) return;
      // El contrato congela lo guardado: lo que está a medio escribir no entra.
      if (scheduleFormIsDirty()) { toast(translateText('Guarda el día antes de firmar el contrato.')); return; }
      const days = scheduleWeekDays().filter(entry => canSignDay(settings, entry.key, today));
      const current = days.find(entry => entry.key === key);
      const dayLabel = document.getElementById('contractOptDayLabel');
      if (dayLabel) dayLabel.textContent = ui`Solo ${scheduleDayLabel(current)}`;
      const weekRow = document.getElementById('contractOptWeekRow');
      const weekSub = document.getElementById('contractOptWeekSub');
      const several = days.length > 1;
      if (weekRow) weekRow.hidden = !several;
      if (weekSub && several) {
        const short = entry => `${WEEKDAY_LABELS_SHORT[entry.day]} ${entry.date.getDate()}`;
        weekSub.textContent = ui`${short(days[0])} a ${short(days[days.length - 1])} · ${days.length} días`;
      }
      const pick = document.querySelector(`input[name="contractScope"][value="${several ? 'week' : 'day'}"]`);
      if (pick) pick.checked = true;
      openModal('contractSignModal');
    }

    export function confirmContractSign() {
      if (canPersistLocalChanges && !canPersistLocalChanges()) return false;
      if (scheduleViewMode !== 'week' || scheduleWeekIsPast(scheduleWeekOffset)) return false;
      const today = todayCallDateKey();
      const key = scheduleDateKeyForDay(scheduleEditDay);
      const weekRow = document.getElementById('contractOptWeekRow');
      const wantsWeek = !(weekRow && weekRow.hidden) && document.querySelector('input[name="contractScope"]:checked')?.value === 'week';
      const picked = scheduleWeekDays().filter(entry => canSignDay(settings, entry.key, today) && (wantsWeek || entry.key === key));
      if (!picked.length) { closeModal('contractSignModal'); return false; }
      if (!persistScheduleMutation(() => {
        snapshotHistoricalPlanning();
        ensureWeeklySchedule();
        signContractDays(settings, picked.map(entry => ({ dayKey: entry.key, config: baseDayConfigFor(entry.key) })), today, new Date().toISOString());
      })) return false;
      closeModal('contractSignModal');
      syncShiftModalFields();
      toast(translateText('Contrato firmado'));
      return true;
    }

    let contractBreakDayKey = null;

    function contractBreakMessage() {
      const source = document.getElementById('contractBreakMessage');
      return String(source ? source.textContent : '').replace(/\s+/g, ' ').normalize('NFC').trim();
    }

    // Pinta el mensaje: lo bien escrito en oscuro, lo que falta apagado; el botón de romper solo se prende al terminar.
    export function syncContractBreakModal() {
      const input = document.getElementById('contractBreakInput');
      const quote = document.getElementById('contractBreakQuote');
      if (!input || !quote) return;
      const message = contractBreakMessage();
      const progress = contractTypingProgress(input.value, message);
      quote.textContent = '';
      const done = document.createElement('span');
      done.className = 'ok';
      done.textContent = message.slice(0, progress.matched);
      const rest = document.createElement('span');
      rest.className = 'rest';
      rest.textContent = message.slice(progress.matched);
      quote.append(done, rest);
      const percent = progress.total ? Math.round(progress.matched / progress.total * 100) : 0;
      const count = document.getElementById('contractBreakCount');
      if (count) count.textContent = ui`${progress.matched} / ${progress.total} letras`;
      const pct = document.getElementById('contractBreakPct');
      if (pct) pct.textContent = `${percent} %`;
      const bar = document.getElementById('contractBreakBar');
      if (bar) bar.style.width = `${percent}%`;
      const field = document.getElementById('contractBreakField');
      if (field) field.classList.toggle('is-wrong', progress.wrong);
      const ok = document.getElementById('contractBreakOkBtn');
      if (ok) ok.disabled = !progress.exact;
    }

    export function openContractBreakModal() {
      if (!scheduleDayContracted()) return;
      contractBreakDayKey = scheduleDateKeyForDay(scheduleEditDay);
      const input = document.getElementById('contractBreakInput');
      if (input) input.value = '';
      syncContractBreakModal();
      openModal('contractBreakModal');
      if (input) setTimeout(() => input.focus(), 30);
    }

    export function confirmContractBreak() {
      if (canPersistLocalChanges && !canPersistLocalChanges()) return false;
      const input = document.getElementById('contractBreakInput');
      if (!contractBreakDayKey || !input || !contractTypingProgress(input.value, contractBreakMessage()).exact) return false;
      const key = contractBreakDayKey;
      if (!persistScheduleMutation(() => { breakContractDay(settings, key, todayCallDateKey()); })) return false;
      contractBreakDayKey = null;
      closeModal('contractBreakModal');
      syncShiftModalFields();
      toast(translateText('Contrato roto'));
      return true;
    }

    // Guardar día modifica únicamente el día seleccionado.
    export async function saveShiftWindow() {
      if (scheduleViewMode === 'week' && scheduleWeekIsPast(scheduleWeekOffset)) return; // protegido, no debería llegar aquí (botón deshabilitado)
      if (typeof scheduleDayContracted === 'function' && scheduleDayContracted()) { toast(translateText('Para cambiar este horario tienes que romper el contrato.')); return; }
      const midnightOffenders = blockRowsWithEqualTimes();
      if (midnightOffenders.length) {
        toast(blockEqualTimesMessage(midnightOffenders));
        return;
      }
      const cfg = readScheduleFormAsConfig();
      if (!cfg) return;
      const check = validateDayConfig(cfg);
      if (!check.valid) {
        toast(check.errors[0]);
        return;
      }
      // Mi orden: con el turno en curso, cambiar el horario de HOY pide una razon escrita (antes de la revision).
      let reason = '';
      const todayKey = WEEKDAYS[(new Date().getDay() + 6) % 7];
      const editsToday = scheduleEditDay === todayKey && (scheduleViewMode === 'template' || (scheduleViewMode === 'week' && scheduleWeekOffset === 0));
      const shiftRunning = !!state.shiftStartedAt && !state.shiftEndedAt;
      if (editsToday && shiftRunning && askOrderReason) {
        const stored = activeScheduleTarget() && activeScheduleTarget()[scheduleEditDay] || settings.weeklySchedule?.[scheduleEditDay];
        if (scheduleNeedsReason(stored, cfg)) {
          reason = await askOrderReason();
          if (!reason) return false;
        }
      }
      return reviewScheduleChange(cfg, [scheduleEditDay], () => {
      if (!persistScheduleMutation(() => {
        snapshotHistoricalPlanning();
        const target = activeScheduleTarget({ createIfMissing: true });
        target[scheduleEditDay] = cfg;
        if (scheduleViewMode === 'template') {
          const lateSelect = document.getElementById('lateArrivalModeInput');
          if (lateSelect) settings.lateArrivalMode = lateSelect.value;
          // Conserva los campos heredados para los consumidores de datos anteriores.
          settings.shiftStart = cfg.start;
          settings.shiftEnd = cfg.end;
        }
      })) return false;
      if (reason && recordScheduleReason) recordScheduleReason(reason);
      renderDayTabs();
      toast(scheduleViewMode === 'week'
        ? ui`Horario de ${WEEKDAY_LABELS[scheduleEditDay]} guardado para esa semana`
        : ui`Horario de ${WEEKDAY_LABELS[scheduleEditDay]} guardado`);
      });
    }

    // Pedido del usuario: "Copiar a todos los días" pasa a significar SOLO Lunes-Viernes
    export function copyDayToAll() {
      if (scheduleViewMode === 'week' && scheduleWeekIsPast(scheduleWeekOffset)) return;
      const midnightOffendersAll = blockRowsWithEqualTimes();
      if (midnightOffendersAll.length) {
        toast(blockEqualTimesMessage(midnightOffendersAll));
        return;
      }
      const cfg = readScheduleFormAsConfig();
      if (!cfg) return;
      const check = validateDayConfig(cfg);
      if (!check.valid) {
        toast(check.errors[0]);
        return;
      }
      const scope = scheduleViewMode === 'week' ? translateText('de esa semana') : '';
      // Los días con contrato no se tocan.
      const weekdayKeys = WEEKDAYS.filter(key => key !== 'sat' && key !== 'sun' && !(typeof scheduleDayContracted === 'function' && scheduleDayContracted(key)));
      const skippedNote = weekdayKeys.length < 5 ? ` ${translateText('Se saltaron los días con contrato.')}` : '';
      if (!weekdayKeys.length) { toast(translateText('Para cambiar este horario tienes que romper el contrato.')); return; }
      return reviewScheduleChange(cfg, weekdayKeys, () => {
        if (!persistScheduleMutation(() => {
          snapshotHistoricalPlanning();
          const target = activeScheduleTarget({ createIfMissing: true });
          weekdayKeys.forEach(k => {
            target[k] = {
              off: cfg.off,
              start: cfg.start,
              end: cfg.end,
              blocks: cfg.blocks.map(b => ({ ...b })),
            };
          });
        })) return false;
        renderDayTabs();
        toast(`${ui`Horario copiado a Lunes-Viernes ${scope}`.trim()}${skippedNote}`);
      });
    }

    // Pedido del usuario : botón propio "Copiar a Sábado-Domingo", mismo patrón/nivel que "Copiar a Lunes-Viernes" (copyDayToAll)
    export function copyDayToWeekend() {
      if (scheduleViewMode === 'week' && scheduleWeekIsPast(scheduleWeekOffset)) return;
      const midnightOffendersWeekend = blockRowsWithEqualTimes();
      if (midnightOffendersWeekend.length) {
        toast(blockEqualTimesMessage(midnightOffendersWeekend));
        return;
      }
      const cfg = readScheduleFormAsConfig();
      if (!cfg) return;
      const check = validateDayConfig(cfg);
      if (!check.valid) {
        toast(check.errors[0]);
        return;
      }
      const scope = scheduleViewMode === 'week' ? translateText('de esa semana') : '';
      // Los días con contrato no se tocan.
      const weekendKeys = ['sat', 'sun'].filter(key => !(typeof scheduleDayContracted === 'function' && scheduleDayContracted(key)));
      const skippedNote = weekendKeys.length < 2 ? ` ${translateText('Se saltaron los días con contrato.')}` : '';
      if (!weekendKeys.length) { toast(translateText('Para cambiar este horario tienes que romper el contrato.')); return; }
      return reviewScheduleChange(cfg, weekendKeys, () => {
        if (!persistScheduleMutation(() => {
          snapshotHistoricalPlanning();
          const target = activeScheduleTarget({ createIfMissing: true });
          weekendKeys.forEach(k => { target[k] = { off: cfg.off, start: cfg.start, end: cfg.end, blocks: cfg.blocks.map(b => ({ ...b })) }; });
        })) return false;
        renderDayTabs();
        toast(`${ui`Horario copiado a Sábado y Domingo ${scope}`.trim()}${skippedNote}`);
      });
    }
