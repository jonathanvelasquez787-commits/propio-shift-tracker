import { ui, translateText, translateMarkup, displayLocale } from './i18n.js';
// app-main.js inyecta los helpers; app-context.js mantiene el estado compartido.
import { settings, calls } from './app-context.js';
import { configureFinancePlanning, captureFinanceDetails, financeAmountInputHtml, clearFinanceAmountDraft, financeReservationSign, financeInputUsd, financeInputValue } from './finance-planning.js';
import { financeBudgetPeriod, financeReservationPlan, validFinanceSpent } from './finance-plan-model.js';
import { loadDetailViews } from './detail-views-loader.js';

let money, convertedAmountText, iconHtml, escapeHtml, toast, appConfirm, openModal, closeModal, render;
let saveSettingsOnly, makeLocalId, parseMoney, usdCeilFromCurrencyAmount, higherRateBonusForCalls, renderEmojiPicker;
let financeContext;

function financeMutationSnapshot() {
  const root = settings;
  const map = settings.financeCategories;
  const categories = Object.entries(map).map(([id, category]) => ({id, ref:category, value:{...category}, rows:category.rows, items:category.rows.slice()}));
  const custom = settings.customFinanceCategories;
  const customItems = Array.isArray(custom) ? custom.slice() : [];
  const records = categories.flatMap(category => category.items).concat(customItems).map(ref => ({ref, value:{...ref}}));
  return {root, map, categories, custom, customItems, records, auto:settings.financeAutoFill, hasAuto:Object.hasOwn(settings, 'financeAutoFill'),
    distribution:settings.financeLastDistribution,hasDistribution:Object.hasOwn(settings,'financeLastDistribution')};
}

function saveFinanceMutation(snapshot) {
  try { if (saveSettingsOnly({ pastDays: false }) !== false) return true; } catch { /* Restaura también un guardado interrumpido. */ }
  // No restaures un snapshot en una cuenta que el escritor haya reemplazado.
  if (settings !== snapshot.root) return false;
  for (const {ref, value} of snapshot.records) {
    Object.keys(ref).forEach(key => { if (!Object.hasOwn(value, key)) delete ref[key]; });
    Object.assign(ref, value);
  }
  Object.keys(snapshot.map).forEach(key => { delete snapshot.map[key]; });
  for (const category of snapshot.categories) {
    category.rows.splice(0, category.rows.length, ...category.items);
    Object.assign(category.ref, category.value, {rows:category.rows});
    Object.defineProperty(snapshot.map, category.id, {value:category.ref,enumerable:true,writable:true,configurable:true});
  }
  settings.financeCategories = snapshot.map;
  if (Array.isArray(snapshot.custom)) snapshot.custom.splice(0, snapshot.custom.length, ...snapshot.customItems);
  if (snapshot.custom === undefined) delete settings.customFinanceCategories; else settings.customFinanceCategories = snapshot.custom;
  if (snapshot.hasAuto) settings.financeAutoFill = snapshot.auto; else delete settings.financeAutoFill;
  if (snapshot.hasDistribution) settings.financeLastDistribution = snapshot.distribution; else delete settings.financeLastDistribution;
  render();
  toast(translateText('No se aplicó el ajuste de Finanzas porque no se pudo guardar. Tus valores anteriores se conservaron.'), {persistenceFailure:true});
  return false;
}

export function configureFinanceContext(context) {
  financeContext=context;
  financeRowEditor = null;
  financeCategoryEditor = null;
  financeSpentEditor = null;
  ({ money, convertedAmountText, iconHtml, escapeHtml, toast, appConfirm, openModal, closeModal,
    saveSettingsOnly, makeLocalId, parseMoney, usdCeilFromCurrencyAmount, higherRateBonusForCalls,
    renderEmojiPicker, render } = context);
  configureFinancePlanning({ ...context, getExpenseRows: financeGastoRowsSorted, findRow: financeFindRow,
    isMeta: financeRowIsMeta, convertedInline: financeConvertedInline, convertedNote: financeConvertedNote,
    parseAmount: parseAllocationAmount, renderFinanceSection });
}

    export const FINANCE_CATEGORIES = {
      casa:       { label: translateText('Casa'),           icon: 'home',           rgb: '102,226,165' },
      servicios:  { label: translateText('Servicios'),      icon: 'zap',            rgb: '255,209,92'  },
      transporte: { label: translateText('Transporte'),     icon: 'car',            rgb: '125,140,255' },
      comida:     { label: translateText('Comida'),         icon: 'utensils',       rgb: '47,213,255'  },
      deuda:      { label: translateText('Deuda'),          icon: 'creditCard',     rgb: '255,107,114' },
      ahorro:     { label: translateText('Meta de ahorro'), icon: 'piggyBank',      rgb: '139,123,255' },
      otro:       { label: translateText('Otro'),           icon: 'moreHorizontal', rgb: '144,160,190' },
    };

    // Nombre sugerido al elegir categoría en "Agregar gasto" (ver financeApplyNameSuggestion) — es
    // solo un punto de partida editable, no un valor fijo. 'otro' no sugiere nada.
    const FINANCE_NAME_SUGGESTIONS = {
      casa: translateText('Renta'),
      servicios: translateText('Luz'),
      transporte: translateText('Gasolina'),
      comida: translateText('Despensa'),
      deuda: translateText('Préstamo'),
    };

    // Categorías propias (settings.customFinanceCategories) — paleta fija de 8 tonos, los mismos
    // RGB que ya usa FINANCE_CATEGORIES/tokens de tema (good/warn/blue/cyan/bad/purple/pink/teal),
    // para no meter un color nuevo que no case con el resto de la app.
    export const FINANCE_CUSTOM_CATEGORY_PALETTE = ['102,226,165', '255,209,92', '125,140,255', '47,213,255', '255,107,114', '139,123,255', '255,111,143', '88,232,200'];

    // Todas las categorías disponibles para elegir en el modal Agregar gasto/meta: las 7 fijas de
    // FINANCE_CATEGORIES + las que el usuario haya creado, en ese orden.
    function financeAllCategories() {
      const fixed = Object.keys(FINANCE_CATEGORIES).map(id => ({ id, ...FINANCE_CATEGORIES[id] }));
      const custom = (Array.isArray(settings.customFinanceCategories) ? settings.customFinanceCategories : [])
        .map(c => ({ id: c.id, label: c.label, emoji: c.emoji, rgb: c.rgb }));
      return fixed.concat(custom);
    }

    // Definición de una categoría por id (fija o propia) — mismo fallback a "Otro" que ya usaba
    // FINANCE_CATEGORIES[x] || FINANCE_CATEGORIES.otro en todo el archivo.
    function financeCategoryDef(catId) {
      if (FINANCE_CATEGORIES[catId]) return FINANCE_CATEGORIES[catId];
      const custom = (Array.isArray(settings.customFinanceCategories) ? settings.customFinanceCategories : []).find(c => c.id === catId);
      if (custom) return { label: custom.label, emoji: custom.emoji, rgb: custom.rgb };
      return FINANCE_CATEGORIES.otro;
    }

    // Las categorías fijas se dibujan con un ícono de ICON (ver iconHtml); las propias no tienen
    // ícono lucide asignado, así que se dibujan con el emoji que el usuario eligió al crearlas.
    function financeCategoryIconHtml(cat) {
      return cat.emoji ? ui`<span style="font-size:15px; line-height:1;">${escapeHtml(cat.emoji)}</span>` : iconHtml(cat.icon);
    }

    // Una fila es Meta (vs Gasto) según row.kind, que toda fila nueva ya guarda explícito desde que
    // se permitió elegir cualquier categoría para una Meta. Las filas viejas (de antes de esto) no
    // tienen kind — para ellas se respeta el criterio anterior (categoría 'ahorro' = Meta).
    export function financeRowIsMeta(row) {
      return row.kind ? row.kind === 'meta' : row.categoryId === 'ahorro';
    }

    // Selector visual de tarifa (Normal/Bronce/Silver/Gold) en Editar llamada y Agregar llamada
    // manual.

function financeTotalEarningsAllTime() {
  return calls.reduce((sum, c) => sum + parseMoney(c.pay), 0) + higherRateBonusForCalls(calls);
}
function financeTotalAssigned() {
  let total = 0;
  Object.values(settings.financeCategories).forEach(cat => {
    cat.rows.forEach(r => { total += Number(r.assignedAmount) || 0; });
  });
  return total;
}
function financeSpentOutsideRecords() {
  const seen = new Set();
  return (Array.isArray(settings.financeSpentOutside) ? settings.financeSpentOutside : []).filter(record => {
    if (!validFinanceSpent(record) || seen.has(record.id)) return false;
    seen.add(record.id);
    return true;
  });
}
// Los registros borrados con «Borrar» quedan guardados con cleared:true: siguen restando del Disponible,
// pero ya no salen en el renglón ni los toca «Deshacer».
function financeSpentVisibleRecords() {
  return financeSpentOutsideRecords().filter(record => record.cleared !== true);
}
function financeSpentOutsideTotal() {
  return financeSpentOutsideRecords().reduce((sum, record) => sum + record.usd, 0);
}
function financeAvailableBalance() {
  const spent = financeSpentOutsideTotal();
  const available = financeTotalEarningsAllTime() - financeTotalAssigned() - spent;
  // Si se borran llamadas y las ganancias quedan por debajo de lo ya gastado fuera, el Disponible se queda en $0 (nunca negativo).
  return available < 0 && (available >= -0.004 || spent > 0) ? 0 : available;
}

// Todas las categorías con filas guardadas: las 7 fijas + las propias del usuario. Ya no alcanza
// con Object.keys(FINANCE_CATEGORIES) para recorrer settings.financeCategories, porque una
// categoría propia también vive ahí.
function financeAllCategoryIds() {
  return [...new Set([...Object.keys(FINANCE_CATEGORIES),
    ...(Array.isArray(settings.customFinanceCategories) ? settings.customFinanceCategories : []).map(c => c.id),
    ...Object.keys(settings.financeCategories || {})])];
}

// Todas las filas de Gastos (de cualquier categoría, ver financeRowIsMeta) en UNA sola cola
// ordenada por prioridad ascendente — así compiten entre sí en la cascada de "Restante después".
// Las Metas tienen su propia cola aparte (financeMetaRowsSorted).
function financeGastoRowsSorted() {
  const rows = [];
  financeAllCategoryIds().forEach(catId => {
    (settings.financeCategories[catId]?.rows || []).forEach(r => { if (!financeRowIsMeta(r)) rows.push(r); });
  });
  return rows.sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0));
}

function financeMetaRowsSorted() {
  const rows = [];
  financeAllCategoryIds().forEach(catId => {
    (settings.financeCategories[catId]?.rows || []).forEach(r => { if (financeRowIsMeta(r)) rows.push(r); });
  });
  return rows.sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0));
}

export function financeIsRowPagado(row) {
  // manualPaid conserva la exclusión automática de las filas antiguas; el ledger determina los pagos.
  return row.manualPaid === true || financeReservationComplete(row);
}

export function financeReservationComplete(row) {
  const target = Number(row.targetAmount);
  const assigned = Number(row.assignedAmount) || 0;
  return Number.isFinite(target) && target > 0 && Number.isFinite(assigned) && assigned > 0 && assigned >= target - 0.004;
}

// Próximos 3 gastos/metas pendientes (Gastos primero por prioridad, saltando Pagados; si no
// alcanzan el límite, se completa con Metas) — para el preview de "Ganancias de hoy". Sin registro
// nuevo, reutiliza las mismas colas de Finanzas.
function financePendingPreviewItems(limit = 3) {
  const pending = [];
  financeGastoRowsSorted().forEach(r => {
    if (Number(r.targetAmount) > 0 && !financeIsRowPagado(r)) pending.push({ row: r, isMeta: false });
  });
  if (pending.length < limit) {
    financeMetaRowsSorted().forEach(r => {
      if ((Number(r.assignedAmount) || 0) < (Number(r.targetAmount) || 0) - 0.004) {
        pending.push({ row: r, isMeta: true });
      }
    });
  }
  return pending.slice(0, limit);
}

// Totales de los gastos (no metas): lo mismo que la fila "Total gastos" de Finanzas.
export function financeGastosSummary() {
  const rows = financeGastoRowsSorted();
  const target = rows.reduce((sum, r) => sum + (Number(r.targetAmount) || 0), 0);
  const assigned = rows.reduce((sum, r) => sum + (Number(r.assignedAmount) || 0), 0);
  const pending = rows.reduce((sum, r) => sum + Math.max(0, (Number(r.targetAmount) || 0) - (Number(r.assignedAmount) || 0)), 0);
  return { count: rows.filter(r => Number(r.targetAmount) > 0).length, target, assigned, pending };
}

// HTML de una fila de «Ver Finanzas». Con `assignedOverride` pinta lo que la fila mostraría con ese reservado
// (la celebración al colgar lo usa para contar hacia arriba).
function financePreviewRowHtml({ row, isMeta }, assignedOverride) {
  const cat = financeCategoryDef(row.categoryId);
  const target = Number(row.targetAmount) || 0;
  const assigned = assignedOverride != null && Number.isFinite(Number(assignedOverride)) ? Math.max(0, Number(assignedOverride)) : (Number(row.assignedAmount) || 0);
  const pct = target > 0 ? Math.min(100, (assigned / target) * 100) : 0;
  const faltante = Math.max(0, target - assigned);
  const barColor = isMeta ? 'var(--purple)' : 'var(--warn)';
  return ui`
      <div class="fin-preview-row">
        <span class="fin-preview-icon" style="--cat-rgb:${cat.rgb};">${financeCategoryIconHtml(cat)}</span>
        <div class="fin-preview-main">
          <div class="fin-preview-name">${escapeHtml(row.name)}</div>
          <div class="fin-preview-sub">Faltan ${money(faltante)}${financeConvertedInline(faltante)} de ${money(target)}${financeConvertedInline(target)}</div>
          <div class="fin-preview-bar"><div style="width:${pct}%; background:${barColor};"></div></div>
        </div>
        <div class="fin-preview-right">
          <div class="fin-preview-amt">${money(assigned)}</div>
          <div class="fin-preview-amt-label">Reservado${financeConvertedInline(assigned)}</div>
        </div>
      </div>
    `;
}

// La fila de «Ver Finanzas» tal como se vería con `assignedOverride` reservado, para que la celebración
// al colgar copie sus textos y su barra sin repintar la fila de verdad.
export function financePreviewRowView(rowId, assignedOverride) {
  const row = [...financeGastoRowsSorted(), ...financeMetaRowsSorted()].find(r => String(r.id) === String(rowId));
  if (!row) return null;
  const holder = document.createElement('div');
  holder.innerHTML = financePreviewRowHtml({ row, isMeta: financeRowIsMeta(row) }, assignedOverride);
  return { assigned: Number(row.assignedAmount) || 0, el: holder.firstElementChild };
}

export function renderFinancePreview() {
  const box = document.getElementById('financePreviewBox');
  const rowsEl = document.getElementById('financePreviewRows');
  const firstEl = document.getElementById('financePreviewFirst');
  if (!box || !rowsEl) return;
  const items = financePendingPreviewItems(3);
  if (!items.length) { box.style.display = 'none'; return; }
  box.style.display = '';
  const rowHtml = (item) => financePreviewRowHtml(item);
  // La primera fila vive dentro del encabezado (siempre visible); el resto, en el cuerpo plegable.
  if (firstEl) {
    firstEl.innerHTML = rowHtml(items[0]);
    rowsEl.innerHTML = items.slice(1).map(rowHtml).join('');
  } else {
    rowsEl.innerHTML = items.map(rowHtml).join('');
  }
  // Cada fila lleva el id de su registro para que la celebración al colgar sepa cuál iluminar.
  const stamp = (host, list) => host?.querySelectorAll?.(':scope > .fin-preview-row').forEach((el, index) => { if (list[index]?.row && el.dataset) el.dataset.finRowId = String(list[index].row.id); });
  stamp(firstEl, items.slice(0, 1));
  stamp(rowsEl, firstEl ? items.slice(1) : items);
}

let financeActiveTab = 'gastos';
let financeRowModalKind = 'gasto';
let financeEditingRowId = null;
// Categoría propia que se está editando en el panel "+ Nueva categoría" (null = modo alta).
let financeEditingCatId = null;
let financeRowEditor = null;
let financeCategoryEditor = null;
let financeSpentEditor = null;
function financeGuard(target) {
  return {owner:settings, signature:JSON.stringify(target), consumed:false};
}
function financeGuardValid(guard, target) {
  if (!guard || (!guard.consumed && settings === guard.owner && JSON.stringify(target) === guard.signature)) return true;
  toast(translateText('Los datos cambiaron. Vuelve a abrir el formulario o la confirmación.'));
  return false;
}
let financeRowTargetSyncing = false;

// Sincroniza Monto objetivo ($) ↔ Monto objetivo en tu moneda, en cualquier dirección — mismo
// criterio que syncGoals('currency') en Ajustes, aquí simplificado a un solo par de campos (sin
// meta en minutos de por medio).
export function syncFinanceRowTargetFields(source) {
  if (financeRowTargetSyncing) return;
  const usdInput = document.getElementById('financeRowTargetInput');
  const currencyInput = document.getElementById('financeRowTargetCurrencyInput');
  const exchangeRate = Number(settings.exchangeRate);
  if (!usdInput || !currencyInput || !Number.isFinite(exchangeRate) || exchangeRate <= 0) return;
  financeRowTargetSyncing = true;
  if (source === 'usd') {
    const usd = Number(usdInput.value);
    if (Number.isFinite(usd)) currencyInput.value = (usd * exchangeRate).toFixed(2);
  } else {
    const cur = Number(currencyInput.value);
    if (Number.isFinite(cur)) usdInput.value = usdCeilFromCurrencyAmount(cur, exchangeRate).toFixed(2);
  }
  financeRowTargetSyncing = false;
}

export function setFinanceTab(tab) {
  financeActiveTab = tab === 'metas' ? 'metas' : 'gastos';
  const gastosView = document.getElementById('financeGastosView');
  const metasView = document.getElementById('financeMetasView');
  document.querySelectorAll('#financeTabToggle [data-fin-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-fin-tab') === financeActiveTab);
  });
  if (gastosView) gastosView.style.display = financeActiveTab === 'gastos' ? '' : 'none';
  if (metasView) metasView.style.display = financeActiveTab === 'metas' ? '' : 'none';
}

// Texto muted con el equivalente en la moneda secundaria (ej. "≈ L 123.45"), vacío si no hay
// tasa/moneda configurada — mismo `convertedAmountText` que ya usa el resto de la app.
export function financeConvertedNote(usdAmount) {
  const text = convertedAmountText(usdAmount);
  return text ? ui`<div class="fin-row-converted">${escapeHtml(text)}</div>` : '';
}

// Finanzas solo mostraba el equivalente en la moneda secundaria para el monto YA ASIGNADO — el
// objetivo y el restante/ faltante se quedaban solo en dólares.
export function financeConvertedInline(usdAmount) {
  const text = convertedAmountText(usdAmount);
  return text ? ui` <span class="fin-row-converted-inline">(${escapeHtml(text)})</span>` : '';
}

// Misma condición que ya usa convertedAmountText para decidir si hay moneda secundaria configurada
// — extraída aparte para poder mostrar/ ocultar campos de entrada en esa moneda (no solo texto de
// solo lectura).
function financeHasSecondaryCurrency() {
  const rate = Number(settings.exchangeRate);
  const label = String(settings.currencyLabel || '').trim();
  return Number.isFinite(rate) && rate > 0 && !!label;
}

// Arma el HTML de una fila (gasto o meta) — `opts.restanteDespues` solo aplica a gastos (ver
// cascada en renderFinanceSection).
function financePeriodLabel(row) {
  const labels = { weekly: translateText('Por semana'), fortnightly: translateText('Por 2 semanas'), monthly: translateText('Por mes'), onetime: translateText('Una sola vez'), unspecified: translateText('Período sin definir') };
  return labels[financeBudgetPeriod(row)];
}

function financeRowMetric(label, amount, badge = '') {
  let help = label === translateText('Reservado') ? translateText('Dinero de tus ganancias que apartaste para este gasto o meta. Sigue reservado hasta que lo devuelvas al disponible. Reservar no significa pagar ni confirma un depósito bancario.') : '';
  if (help && Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    help += ui` Valor interno: ${financeInputValue(amount)} USD${convertedAmountText(amount) ? ` (${convertedAmountText(amount)})` : ''}. La pantalla redondea a centavos.`;
  }
  return ui`<div class="fin-plan-metric"><span ${help ? `data-fin-help="${escapeHtml(help)}" tabindex="0"` : ''}>${label}</span><strong>${money(amount)}</strong>${financeConvertedNote(amount)}${badge}</div>`;
}

function financeRowHtml(row, opts) {
  const cat = financeCategoryDef(row.categoryId);
  const upDisabled = opts.index === 0 ? 'disabled' : '';
  const downDisabled = opts.index === opts.count - 1 ? 'disabled' : '';
  const target = Number(row.targetAmount) || 0;
  const assigned = Number(row.assignedAmount) || 0;
  const sign = financeReservationSign(row.id);
  const signPillHtml = ui`
    <div class="mc-pill-row" role="group" aria-label="Sumar o restar de la reserva">
      <button class="mc-pill-btn" data-fin-sign-btn data-sign="plus" aria-pressed="${sign === 'plus'}" type="button" data-fin-help="${escapeHtml(translateText('Elige Sumar para apartar el monto escrito: baja el Disponible y sube el Reservado. Después pulsa Aplicar ajuste. No registra un pago.'))}">+ Sumar</button>
      <button class="mc-pill-btn" data-fin-sign-btn data-sign="minus" aria-pressed="${sign === 'minus'}" type="button" data-fin-help="${escapeHtml(translateText('Elige Restar para devolver el monto escrito: baja el Reservado y sube el Disponible. Después pulsa Aplicar ajuste. No elimina pagos ni reduce tus ganancias.'))}">− Restar</button>
    </div>
  `;
  const priorityTitle = translateText('Prioridad del reparto automático: primero Gastos, luego Metas.');
  const priorityHtml = ui`
    <div class="fin-priority">
      <button class="fin-priority-btn" type="button" data-fin-priority-up="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" ${upDisabled} aria-label="Subir prioridad" title="${priorityTitle}">${iconHtml('chevronUp')}</button>
      <span class="fin-priority-num" title="${priorityTitle}">${opts.index + 1}</span>
      <button class="fin-priority-btn" type="button" data-fin-priority-down="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" ${downDisabled} aria-label="Bajar prioridad" title="${priorityTitle}">${iconHtml('chevronDown')}</button>
    </div>
  `;

  const isMeta = opts.isMeta;
  const remaining = Math.max(0, target - assigned);
  const barPct = target > 0 ? Math.min(100, assigned / target * 100) : 0;
  const complete = target > 0 && remaining < 0.005;
  const badge = isMeta ? (complete ? translateText('Cumplida') : assigned > 0 ? translateText('En progreso') : translateText('Sin empezar')) : (complete ? translateText('Cubierto') : assigned > 0 ? translateText('Parcial') : translateText('Sin asignar'));
  const tone = complete ? 'good' : assigned > 0 ? 'warn' : 'bad';
  return ui`
    <div class="fin-row" data-fin-row="${escapeHtml(row.id)}" style="--cat-rgb:${cat.rgb};">
      ${priorityHtml}
      <span class="fin-cat-icon" aria-hidden="true">${financeCategoryIconHtml(cat)}</span>
      <div class="fin-row-main">
        <div class="fin-row-id">
        <div class="fin-row-title">${escapeHtml(row.name)}</div>
        <div class="fin-row-sub">${escapeHtml(cat.label)}${!isMeta ? ui` · ${row.recurring ? translateText('Recurrente') : translateText('Puntual')}` : ''}</div>
        </div>
        <div class="fin-row-meter">
        <div class="fin-row-amt-line"><span><b>${money(assigned)}</b>${financeConvertedInline(assigned)} de ${money(target)}${financeConvertedInline(target)} ${translateText('Reservado')}</span><span class="fin-row-restante-inline">Faltan <b>${money(remaining)}</b>${financeConvertedInline(remaining)}</span></div>
        <div class="fin-progress-track" role="progressbar" aria-label="Progreso de la reserva" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(barPct)}"><div style="width:${barPct}%;background:var(--${complete ? 'good' : 'warn'});"></div></div>
        </div>
      </div>
      <span class="fin-badge tone-${tone}">${badge}</span>
      <div class="fin-row-actions">
        <div class="fin-row-bar">
        ${financeAmountInputHtml(row, 'reservation')}${signPillHtml}
        <button class="fin-mini-btn-primary ${sign === 'minus' ? 'mode-minus' : ''}" type="button" data-fin-apply="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" data-fin-help="${escapeHtml(translateText('Confirma el monto y la opción Sumar o Restar. Sumar usa solo dinero disponible; en gastos no supera el presupuesto. Restar devuelve como máximo lo reservado.'))}">Aplicar</button>
        </div>
        ${!isMeta && assigned > 0 ? ui`<button class="fin-ghost-btn" type="button" data-fin-reset="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" data-fin-help="${escapeHtml(translateText('Devuelve toda la reserva de este gasto al Disponible. Conserva el presupuesto, los pagos registrados y la exclusión del reparto automático.'))}">Liberar reserva</button>` : ''}
        <span class="fin-item-tools"><button class="fin-ghost-btn fin-ghost-btn-icon" type="button" data-fin-edit="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" aria-label="Editar fila" title="Editar fila">${iconHtml('edit')}</button>
        <button class="fin-ghost-btn fin-ghost-btn-icon" type="button" data-fin-delete="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" aria-label="Eliminar fila" title="Eliminar fila">${iconHtml('trash')}</button></span>
      </div>
      ${!isMeta ? ui`<label class="fin-checkbox-label"><input type="checkbox" data-fin-mark-paid="${escapeHtml(row.id)}" data-fin-cat="${escapeHtml(row.categoryId)}" ${row.manualPaid ? 'checked' : ''}/> Omitir reserva automática</label>` : ''}
    </div>
  `;
}

// Fila de total de una lista de Finanzas — mismo patrón visual que.wk-total-row de Resumen semanal,
// sin lenguaje nuevo.
function financeTotalsRowHtml(label, targetTotal, assignedTotal, assignedLabel, pendingTotal = undefined) {
  const remaining = pendingTotal ?? Math.max(0, targetTotal - assignedTotal);
  return ui`
    <div class="wk-total-row" style="margin-bottom: 4px;">
      <div class="wk-total-label">${escapeHtml(label)}</div>
      <div class="wk-total-metrics">
        <div class="wk-total-metric"><span class="wk-total-metric-label">${label === translateText('Total metas') ? translateText('Objetivo') : translateText('Presupuestado')}</span><strong>${money(targetTotal)}</strong>${financeConvertedInline(targetTotal)}</div>
        <div class="wk-total-metric"><span class="wk-total-metric-label">${escapeHtml(assignedLabel)}</span><strong>${money(assignedTotal)}</strong>${financeConvertedInline(assignedTotal)}</div>
        <div class="wk-total-metric"><span class="wk-total-metric-label">Pendiente de reservar</span><strong>${money(remaining)}</strong>${financeConvertedInline(remaining)}</div>
      </div>
    </div>
  `;
}

export function renderFinanceSection() {
  const availableAmtElGuard = document.getElementById('financeAvailableAmt');
  if (!availableAmtElGuard) return;
  captureFinanceDetails();

  const available = financeAvailableBalance();
  const availableAmtEl = availableAmtElGuard;
  availableAmtEl.textContent = money(available);
  const availableConvertedEl = document.getElementById('financeAvailableConverted');
  if (availableConvertedEl) availableConvertedEl.textContent = convertedAmountText(available);
  const spentBtn = document.getElementById('financeSpentBtn');
  if (spentBtn) spentBtn.disabled = !(available > 0.004);
  renderFinanceSpentLine();

  const autoFillInput = document.getElementById('financeAutoFillInput');
  if (autoFillInput) autoFillInput.checked = !!settings.financeAutoFill;

  const gastoRows = financeGastoRowsSorted();
  const nextPending = gastoRows.find(r => Number(r.targetAmount) > 0 && !financeIsRowPagado(r))
    || financeMetaRowsSorted().find(r => (Number(r.assignedAmount) || 0) < (Number(r.targetAmount) || 0) - 0.004);
  const nextPriorityEl = document.getElementById('financeNextPriorityVal');
  if (nextPriorityEl) nextPriorityEl.textContent = nextPending ? nextPending.name : '—';

  const gastoAssignedTotal = gastoRows.reduce((sum, r) => sum + (Number(r.assignedAmount) || 0), 0);

  const gastosTotalRowEl = document.getElementById('financeGastosTotalRow');
  if (gastosTotalRowEl) {
    const gastoTargetTotal = gastoRows.reduce((sum, r) => sum + (Number(r.targetAmount) || 0), 0);
    const gastoPendingTotal = gastoRows.reduce((sum, r) => sum + Math.max(0, (Number(r.targetAmount) || 0) - (Number(r.assignedAmount) || 0)), 0);
    gastosTotalRowEl.innerHTML = gastoRows.length ? financeTotalsRowHtml(translateText('Total gastos'), gastoTargetTotal, gastoAssignedTotal, translateText('Reservado'), gastoPendingTotal) : '';
  }
  const gastosList = document.getElementById('financeGastosList');
  if (gastosList) {
    gastosList.innerHTML = gastoRows.length
      ? gastoRows.map((r, i) => financeRowHtml(r, { index: i, count: gastoRows.length, isMeta: false })).join('')
      : translateMarkup('<div class="note" style="margin:0;">Sin gastos configurados. Usa "+ Agregar gasto" para empezar.</div>');
  }

  const metaRows = financeMetaRowsSorted();
  const metasList = document.getElementById('financeMetasList');
  const metasTotalRow = document.getElementById('financeMetasTotalRow');
  if (metasTotalRow) {
    const metaTargetTotal = metaRows.reduce((sum, r) => sum + (Number(r.targetAmount) || 0), 0);
    const metaAssignedTotal = metaRows.reduce((sum, r) => sum + (Number(r.assignedAmount) || 0), 0);
    const metaPendingTotal = metaRows.reduce((sum, r) => sum + Math.max(0, (Number(r.targetAmount) || 0) - (Number(r.assignedAmount) || 0)), 0);
    metasTotalRow.innerHTML = metaRows.length
      ? financeTotalsRowHtml(translateText('Total metas'), metaTargetTotal, metaAssignedTotal, translateText('Reservado'), metaPendingTotal) : '';
  }
  if (metasList) {
    metasList.innerHTML = metaRows.length
      ? metaRows.map((r, i) => financeRowHtml(r, { index: i, count: metaRows.length, isMeta: true })).join('')
      : translateMarkup('<div class="note" style="margin:0;">Sin metas configuradas. Usa "+ Agregar meta" para empezar.</div>');
  }

  renderFinancePreview();
  updateFinanceTotalsScrollHint();
}

export function financeSwapPriority(catIdIgnored, rowId, direction) {
  // CatIdIgnored: la fila puede vivir en cualquier categoría de su cola — se busca por id en la
  // cola completa (Gastos o Metas), no solo dentro de una categoría.
  const row = financeGastoRowsSorted().find(r => r.id === rowId) || financeMetaRowsSorted().find(r => r.id === rowId);
  if (!row) return;
  const isMeta = financeRowIsMeta(row);
  const list = isMeta ? financeMetaRowsSorted() : financeGastoRowsSorted();
  const idx = list.findIndex(r => r.id === rowId);
  const swapIdx = idx + direction;
  if (idx === -1 || swapIdx < 0 || swapIdx >= list.length) return;
  const a = list[idx];
  const b = list[swapIdx];
  const rowA = settings.financeCategories[a.categoryId].rows.find(r => r.id === a.id);
  const rowB = settings.financeCategories[b.categoryId].rows.find(r => r.id === b.id);
  const previous = financeMutationSnapshot();
  const tmp = rowA.priority;
  rowA.priority = rowB.priority;
  rowB.priority = tmp;
  if (!saveFinanceMutation(previous)) return false;
  renderFinanceSection();
}

export function financeFindRow(catId, rowId) {
  const cat = settings.financeCategories[catId];
  return cat ? cat.rows.find(r => r.id === rowId) : null;
}

// "Asignar" pasa a "Aplicar", con un pill +/- junto al monto que decide el sentido — "+" resta de
// Disponible (mismo tope de siempre: no pasa del objetivo en Gastos, no pasa de lo disponible), "-"
// devuelve dinero ya asignado a Disponible (tope: no puede restar más de lo que la fila ya tiene
// asignado).
export function parseAllocationAmount(value) {
  const text = String(value ?? '').trim();
  let normalized;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) normalized = text.replaceAll(',', '');
  else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(text)) normalized = text.replaceAll('.', '').replace(',', '.');
  else if (/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(text)) normalized = text.replace(',', '.');
  else return NaN;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : NaN;
}

export function financeApplySignedAmount(catId, rowId, rawAmount, sign) {
  const monto = parseAllocationAmount(rawAmount);
  if (!(monto > 0)) {
    toast(translateText('Ingresa un monto mayor a 0'));
    return;
  }
  const row = financeFindRow(catId, rowId);
  if (!row) return;
  const previous = financeMutationSnapshot();

  if (sign === 'minus') {
    const before = Number(row.assignedAmount) || 0;
    const removed = Math.min(monto, before);
    if (removed <= 0) {
      toast(translateText('Esta fila no tiene nada asignado para restar'));
      return;
    }
    row.assignedAmount = before - removed;
    if (!saveFinanceMutation(previous)) return false;
    clearFinanceAmountDraft(rowId);
    render();
    toast(Math.round(removed * 100) < Math.round(monto * 100)
      ? ui`Solo se restaron ${money(removed)}${convertedAmountText(removed) ? ` (${convertedAmountText(removed)})` : ''} de ${money(monto)}${convertedAmountText(monto) ? ` (${convertedAmountText(monto)})` : ''} — la fila no tenía más asignado. El resto no se tocó.`
      : ui`Liberaste ${money(removed)}${convertedAmountText(removed) ? ` (${convertedAmountText(removed)})` : ''} de ${row.name} a Disponible.`);
    return;
  }

  const required = financeRowIsMeta(row) ? monto : Math.min(monto, Math.max(0, Number(row.targetAmount) - (Number(row.assignedAmount) || 0)));
  const available = financeAvailableBalance();
  if (required - available > 1e-9 && Math.round(required * 100) > Math.round(available * 100)) {
    toast(translateText('No tienes suficiente disponible para asignar esa cantidad'));
    return;
  }
  const funded = Math.min(required, Math.max(0, available));
  let appliedAmount = funded;
  if (financeRowIsMeta(row)) {
    row.assignedAmount = (Number(row.assignedAmount) || 0) + funded;
  } else {
    const target = Number(row.targetAmount) || 0;
    const before = Number(row.assignedAmount) || 0;
    row.assignedAmount = Math.min(target, before + funded);
    appliedAmount = row.assignedAmount - before;
  }
  if (!saveFinanceMutation(previous)) return false;
  clearFinanceAmountDraft(rowId);
  render();
  toast(Math.round(appliedAmount * 100) < Math.round(monto * 100)
    ? ui`Solo se asignaron ${money(appliedAmount)}${convertedAmountText(appliedAmount) ? ` (${convertedAmountText(appliedAmount)})` : ''} de ${money(monto)}${convertedAmountText(monto) ? ` (${convertedAmountText(monto)})` : ''} — el gasto ya llegó a su objetivo. El resto sigue en Disponible.`
    : ui`Reservaste ${money(appliedAmount)}${convertedAmountText(appliedAmount) ? ` (${convertedAmountText(appliedAmount)})` : ''} para ${row.name}. No es un pago.`);
}

// Reparte TODO el Disponible actual, solo, en el mismo orden de prioridad que ya usa la cascada de
// "Restante después" — primero Gastos (financeGastoRowsSorted, saltando los ya Pagados), luego
// Metas (financeMetaRowsSorted), sin pasarse del objetivo de cada fila.
function financeTrimAssignmentsToEarnings() {
  const earnings = Math.max(0, financeTotalEarningsAllTime());
  let assigned = financeTotalAssigned();
  let deficit = assigned + financeSpentOutsideTotal() - earnings;
  if (deficit <= 0.004) return false;

  // La cascada llena primero Gastos por prioridad y después Metas. Si las ganancias bajan por una
  // corrección/borrado, se deshace en orden inverso para conservar primero lo más prioritario.
  const reverseAllocationOrder = [
    ...financeGastoRowsSorted(),
    ...financeMetaRowsSorted(),
  ].reverse();

  let changed = false;
  for (const row of reverseAllocationOrder) {
    if (deficit <= 0.004) break;
    const before = Math.max(0, Number(row.assignedAmount) || 0);
    if (before <= 0) continue;
    const removed = Math.min(before, deficit);
    row.assignedAmount = Math.max(0, before - removed);
    deficit -= removed;
    changed = true;
  }
  return changed;
}

function financeFillAvailableByPriority() {
  if (!settings.financeAutoFill) return false;
  const queue = [...financeGastoRowsSorted().filter(r => !financeIsRowPagado(r)), ...financeMetaRowsSorted()];
  const plan=financeReservationPlan(queue,financeAvailableBalance(),financeRowIsMeta);
  plan.forEach(item=>{item.row.assignedAmount=item.nextAssigned;});
  return plan.length>0;
}

export function financeReconcileAssignmentsToEarnings({ refill = true } = {}) {
  const rows=[...financeGastoRowsSorted(),...financeMetaRowsSorted()],before=new Map(rows.map(row=>[row.id,Number(row.assignedAmount)||0]));
  const trimmed = financeTrimAssignmentsToEarnings();
  const filled = refill ? financeFillAvailableByPriority() : false;
  if(trimmed||filled)settings.financeLastDistribution={at:new Date().toISOString(),items:rows.map(row=>({id:row.id,name:row.name,amount:(Number(row.assignedAmount)||0)-before.get(row.id)})).filter(item=>Math.abs(item.amount)>1e-9)};
  return trimmed || filled;
}

export function financeRunAutoFillCascade() {
  // Aunque auto-fill esté apagado, nunca permitimos que lo ya asignado exceda las ganancias
  // reales después de editar/borrar/corregir llamadas.
  return financeReconcileAssignmentsToEarnings();
}

// Checkbox "Asignar disponible automáticamente" (ver #financeAutoFillInput en el HTML) — al
// activarlo, reparte de inmediato cualquier Disponible que ya hubiera quedado sin asignar de antes.
export function updateFinanceAutoFillSetting(checked) {
  const previous = financeMutationSnapshot();
  settings.financeAutoFill = !!checked;
  const changed = settings.financeAutoFill && financeRunAutoFillCascade();
  if (!saveFinanceMutation(previous)) return false;
  render();
  if (settings.financeAutoFill) {
    toast(changed
      ? translateText('Asignación automática activada — tu Disponible ya se repartió en orden de prioridad')
      : translateText('Asignación automática activada — se repartirá con tu próxima llamada guardada'));
  } else {
    toast(translateText('Asignación automática desactivada — vuelve a ser manual'));
  }
}

// Dinero que ya se gastó fuera de la app: baja el Disponible sin tocar llamadas, ganancias ni reservas.
function renderFinanceSpentLine() {
  const line = document.getElementById('financeSpentLine');
  if (!line) return;
  const records = financeSpentVisibleRecords();
  const total = records.reduce((sum, record) => sum + record.usd, 0);
  const converted = convertedAmountText(total) ? ` (${convertedAmountText(total)})` : '';
  const html = records.length
    ? ui`Gastado fuera de la app: <strong>${money(total)}</strong>${converted} <span class="fin-spent-sep">·</span> <span class="fin-spent-actions"><button class="fin-spent-undo" id="financeSpentUndoBtn" type="button">Deshacer</button> <span class="fin-spent-sep">·</span> <button class="fin-spent-undo" id="financeSpentClearBtn" type="button">Borrar</button></span>`
    : '';
  line.hidden = !records.length;
  if (line.dataset?.sig !== html) {
    line.innerHTML = html;
    if (line.dataset) line.dataset.sig = html;
  }
}

function financeSpentPreviewText(usd) {
  const converted = Number.isFinite(usd) && usd > 0 ? convertedAmountText(usd) : '';
  return [converted, `${translateText('Disponible ahora:')} ${money(financeAvailableBalance())}`].filter(Boolean).join(' · ');
}

export function updateFinanceSpentPreview() {
  const input = document.getElementById('financeSpentAmountInput');
  const note = document.getElementById('financeSpentNote');
  if (!input || !note) return;
  note.textContent = financeSpentPreviewText(parseAllocationAmount(input.value));
}

export function openFinanceSpentModal() {
  const available = financeAvailableBalance();
  if (!(available > 0.004)) { toast(translateText('No hay Disponible para quitar')); return false; }
  financeSpentEditor = { owner: settings };
  document.getElementById('financeSpentAmountInput').value = (Math.round(available * 100) / 100).toFixed(2);
  updateFinanceSpentPreview();
  openModal('financeSpentModal');
  return true;
}

function financeSaveSpentOutside(next, failureText) {
  const previous = settings.financeSpentOutside;
  const owner = settings;
  settings.financeSpentOutside = next;
  if (saveSettingsOnly({ pastDays: false }) === false) {
    if (settings === owner) { if (previous === undefined) delete settings.financeSpentOutside; else settings.financeSpentOutside = previous; }
    toast(failureText, {persistenceFailure:true});
    return false;
  }
  return true;
}

export function saveFinanceSpentModal() {
  const editor = financeSpentEditor;
  if (!editor || editor.owner !== settings) { financeSpentEditor = null; closeModal('financeSpentModal'); return false; }
  const parsed = parseAllocationAmount(document.getElementById('financeSpentAmountInput').value);
  const usd = Math.round(parsed * 100) / 100;
  if (!(usd > 0) || usd > 1e9) { toast(translateText('Ingresa un monto mayor a 0')); return false; }
  const available = financeAvailableBalance();
  if (Math.round(usd * 100) > Math.round(available * 100)) {
    toast(ui`Solo tienes ${money(Math.max(0, available))} en Disponible.`);
    return false;
  }
  const record = { id: makeLocalId(), usd, at: new Date().toISOString() };
  if (!financeSaveSpentOutside([...financeSpentOutsideRecords(), record], translateText('No se quitó del Disponible porque no se pudo guardar.'))) return false;
  financeSpentEditor = null;
  closeModal('financeSpentModal');
  render();
  toast(ui`Quitaste ${money(usd)}${convertedAmountText(usd) ? ` (${convertedAmountText(usd)})` : ''} del Disponible.`);
  return true;
}

export function financeUndoSpentOutside() {
  const records = financeSpentOutsideRecords();
  const visible = financeSpentVisibleRecords();
  const last = visible.at(-1);
  if (!last) return false;
  if (!financeSaveSpentOutside(records.filter(record => record !== last), translateText('No se deshizo porque no se pudo guardar.'))) return false;
  render();
  toast(ui`Se deshizo: ${money(last.usd)}${convertedAmountText(last.usd) ? ` (${convertedAmountText(last.usd)})` : ''} vuelve al Disponible.`);
  return true;
}

// «Borrar»: el renglón se va para siempre y el dinero NO vuelve a Disponible (los registros quedan marcados).
export function financeClearSpentOutside() {
  const owner = settings;
  const shown = financeSpentVisibleRecords();
  if (!shown.length) return false;
  const total = shown.reduce((sum, record) => sum + record.usd, 0);
  const converted = convertedAmountText(total) ? ` (${convertedAmountText(total)})` : '';
  const ids = new Set(shown.map(record => record.id));
  appConfirm(ui`El renglón desaparece y los ${money(total)}${converted} no vuelven a Disponible. Tus llamadas y ganancias no cambian. No se puede deshacer.`, () => {
    if (settings !== owner) return false;
    const records = financeSpentOutsideRecords();
    if (!records.some(record => ids.has(record.id) && record.cleared !== true)) return false;
    const next = records.map(record => ids.has(record.id) && record.cleared !== true ? { ...record, cleared: true } : record);
    if (!financeSaveSpentOutside(next, translateText('No se borró porque no se pudo guardar.'))) return false;
    render();
    return true;
  });
  const heading = document.getElementById('confirmModalTitle');
  if (heading) heading.textContent = translateText('¿Borrar este dinero?');
  const okBtn = document.getElementById('confirmModalOkBtn');
  if (okBtn) okBtn.innerHTML = `${iconHtml('check')} ${escapeHtml(translateText('Sí, borrar'))}`;
  return true;
}

export function financeResetRow(catId, rowId) {
  const row = financeFindRow(catId, rowId);
  if (!row) return;
  const previous = row.assignedAmount;
  row.assignedAmount = 0;
  if (saveSettingsOnly({ pastDays: false }) === false) {
    row.assignedAmount = previous; render();
    toast(translateText('No se liberó la reserva porque no se pudo guardar.'), {persistenceFailure:true}); return false;
  }
  clearFinanceAmountDraft(rowId);
  render();
  toast(translateText('Reserva liberada. Los pagos registrados se conservan.'));
}

export async function reviewFinanceAction(kind,catId,rowId,checked=true) {
  if(kind==='auto'&&!checked)return updateFinanceAutoFillSetting(false);
  const owner=settings,view=await loadDetailViews({retry:true});
  if(settings!==owner)return false;
  if(!view){toast(translateText('No se pudo cargar el detalle. Cerrá y abrí esta sección para reintentar.'));return false;}
  const context={ui,translateText,escapeHtml,money,convertedInline:financeConvertedInline,appConfirm,toast,openModal,displayLocale,
    signature:()=>JSON.stringify([settings.financeCategories,settings.financeAutoFill,settings.financePayments,settings.financeSpentOutside,financeTotalEarningsAllTime()]),
    valid:()=>settings===owner&&financeContext.canPersistLocalChanges()};
  if(kind==='inspect')return view.openFinanceDistribution(context,{report:settings.financeLastDistribution});
  if(kind==='reset'){
    const row=financeFindRow(catId,rowId);if(!row)return false;
    return view.confirmFinanceAction(context,{kind,name:row.name,reserved:Number(row.assignedAmount)||0,period:financePeriodLabel(row),recurring:!!row.recurring,
      paymentCount:(Array.isArray(settings.financePayments)?settings.financePayments:[]).filter(payment=>payment.rowId===rowId).length,
      automatic:!!settings.financeAutoFill&&!row.manualPaid,isMeta:financeRowIsMeta(row)},()=>financeResetRow(catId,rowId));
  }
  const queue=[...financeGastoRowsSorted().filter(row=>!financeIsRowPagado(row)),...financeMetaRowsSorted()];
  return view.confirmFinanceAction(context,{kind:'auto',available:financeAvailableBalance(),plan:financeReservationPlan(queue,financeAvailableBalance(),financeRowIsMeta)},()=>updateFinanceAutoFillSetting(true));
}

export function financeToggleManualPaid(catId, rowId, checked) {
  const row = financeFindRow(catId, rowId);
  if (!row) return;
  const previous = row.manualPaid;
  row.manualPaid = !!checked;
  if (saveSettingsOnly({ pastDays: false }) === false) {
    if (previous === undefined) delete row.manualPaid; else row.manualPaid = previous;
    render(); toast(translateText('No se cambió la exclusión automática porque no se pudo guardar.'), {persistenceFailure:true}); return false;
  }
  render();
}

export function financeDeleteRow(catId, rowId) {
  const row = financeFindRow(catId, rowId);
  if (!row) return;
  const guard = financeGuard({id:row.id, name:row.name});
  appConfirm(ui`¿Eliminar "${row.name}"? Esta acción no se puede deshacer.`, () => {
    const current = financeAllCategoryIds().map(id => financeFindRow(id, rowId)).find(Boolean);
    if (!financeGuardValid(guard, current && {id:current.id, name:current.name})) return false;
    guard.consumed = true;
    if (!current) return;
    const previous = financeMutationSnapshot();
    const cat = settings.financeCategories[current.categoryId];
    cat.rows = cat.rows.filter(r => r.id !== rowId);
    if (!saveFinanceMutation(previous)) return false;
    render();
    toast('Fila eliminada');
  });
}

// Punto de partida editable en #financeRowNameInput al elegir categoría — nunca pisa un nombre que
// el usuario ya haya escrito a mano (solo actúa si el campo está vacío o todavía tiene la última
// sugerencia sin tocar).
let financeRowNameSuggested = '';

function financeApplyNameSuggestion(categoryId) {
  const nameInput = document.getElementById('financeRowNameInput');
  if (!nameInput) return;
  const suggestion = FINANCE_NAME_SUGGESTIONS[categoryId] || '';
  const current = nameInput.value.trim();
  if (current === '' || current === financeRowNameSuggested) {
    nameInput.value = suggestion;
    financeRowNameSuggested = suggestion;
  }
}

export function openFinanceRowModal(kind, existingRow = null) {
  financeRowEditor = financeGuard(existingRow);
  financeRowModalKind = kind === 'meta' ? 'meta' : 'gasto';
  financeEditingRowId = existingRow ? existingRow.id : null;
  const title = document.getElementById('financeRowModalTitle');
  const subtitle = document.getElementById('financeRowModalSubtitle');
  const typeField = document.getElementById('financeRowTypeField');
  const nameInput = document.getElementById('financeRowNameInput');
  const categoryInput = document.getElementById('financeRowCategoryInput');
  const typeInput = document.getElementById('financeRowTypeInput');
  const targetInput = document.getElementById('financeRowTargetInput');
  const isMeta = financeRowModalKind === 'meta';
  if (nameInput) nameInput.value = existingRow ? existingRow.name : '';
  const defaultCatId = isMeta ? 'ahorro' : 'casa';
  if (categoryInput) categoryInput.value = existingRow ? existingRow.categoryId : defaultCatId;
  closeFinanceNewCatPanel();
  renderFinanceCategoryChips(categoryInput ? categoryInput.value : defaultCatId);
  // Fila nueva (no meta): arranca vacío y se llena con la sugerencia de la categoría por default.
  // Fila existente: financeRowNameSuggested queda vacío para que cambiar la categoría al editar
  // nunca reemplace un nombre real ya guardado.
  financeRowNameSuggested = '';
  if (!existingRow && !isMeta && categoryInput) financeApplyNameSuggestion(categoryInput.value);
  if (typeInput) typeInput.value = existingRow ? (existingRow.recurring ? 'recurring' : 'onetime') : 'recurring';
  if (targetInput) targetInput.value = existingRow ? existingRow.targetAmount : '';
  const targetCurrencyField = document.getElementById('financeRowTargetCurrencyField');
  const targetCurrencyLabelEl = document.getElementById('financeRowTargetCurrencyLabel');
  const targetCurrencyInput = document.getElementById('financeRowTargetCurrencyInput');
  const currencyLabelTrim = String(settings.currencyLabel || '').trim();
  const exchangeRate = Number(settings.exchangeRate);
  const hasCurrency = financeHasSecondaryCurrency();
  if (targetCurrencyField) targetCurrencyField.style.display = hasCurrency ? '' : 'none';
  if (hasCurrency) {
    if (targetCurrencyLabelEl) targetCurrencyLabelEl.textContent = ui`Monto objetivo en ${currencyLabelTrim}`;
    if (targetCurrencyInput) targetCurrencyInput.value = existingRow ? (Number(existingRow.targetAmount || 0) * exchangeRate).toFixed(2) : '';
  } else if (targetCurrencyInput) {
    targetCurrencyInput.value = '';
  }
  if (title) title.textContent = existingRow ? (isMeta ? translateText('Editar meta') : translateText('Editar gasto')) : (isMeta ? translateText('Agregar meta') : translateText('Agregar gasto'));
  if (subtitle) {
    subtitle.textContent = existingRow
      ? translateText('Corrige nombre, categoría o monto objetivo. Para mover dinero, abre «Apartar o devolver dinero» en la fila.')
      : translateText('Se agrega al final de la cola de prioridad — puedes reordenarla después con las flechas ↑/↓.');
  }
  // La categoría ya no se esconde en Metas: "Meta de ahorro" es una categoría más entre las que se
  // puede elegir, no un caso aparte forzado a 'ahorro'.
  if (typeField) typeField.style.display = isMeta ? 'none' : '';
  openModal('financeRowModal');
}

// Grilla de categorías del modal Agregar gasto/meta: chips (ícono/emoji + nombre) por cada
// categoría fija + propia, más el chip final "+ Nueva categoría".
function renderFinanceCategoryChips(selectedId) {
  const grid = document.getElementById('financeRowCategoryChips');
  if (!grid) return;
  const customIds = new Set(
    (Array.isArray(settings.customFinanceCategories) ? settings.customFinanceCategories : []).map(c => c.id)
  );
  const cats = financeAllCategories();
  grid.innerHTML = cats.map(cat => {
    const chipBtn = ui`
      <button type="button" class="fin-cat-chip ${cat.id === selectedId ? 'selected' : ''}" data-fin-cat-chip="${escapeHtml(cat.id)}" style="--cat-rgb:${cat.rgb};">
        <span class="fin-cat-chip-icon">${financeCategoryIconHtml(cat)}</span>
        <span class="fin-cat-chip-label">${escapeHtml(cat.label)}</span>
      </button>`;
    // Solo las categorías propias se pueden editar/borrar — las 7 fijas de FINANCE_CATEGORIES no.
    if (!customIds.has(cat.id)) return chipBtn;
    return ui`
      <div class="fin-cat-chip-wrap">
        ${chipBtn}
        <button type="button" class="tbl-icon-btn" data-fin-cat-edit="${escapeHtml(cat.id)}" aria-label="Editar categoría" title="Editar categoría">${iconHtml('edit')}</button>
        <button type="button" class="tbl-icon-btn bad" data-fin-cat-delete="${escapeHtml(cat.id)}" aria-label="Borrar categoría" title="Borrar categoría">${iconHtml('trash')}</button>
      </div>`;
  }).join('') + ui`
    <button type="button" class="fin-cat-chip fin-cat-chip-new" id="financeRowNewCatToggle">
      <span class="fin-cat-chip-icon">${iconHtml('plus')}</span>
      <span class="fin-cat-chip-label">Nueva categoría</span>
    </button>
  `;
}

export function selectFinanceCategoryChip(catId) {
  const categoryInput = document.getElementById('financeRowCategoryInput');
  if (categoryInput) categoryInput.value = catId;
  document.querySelectorAll('#financeRowCategoryChips [data-fin-cat-chip]').forEach(btn => {
    btn.classList.toggle('selected', btn.getAttribute('data-fin-cat-chip') === catId);
  });
  if (financeRowModalKind !== 'meta') financeApplyNameSuggestion(catId);
}

// Sin catId: modo alta (panel vacío). Con catId: modo edición, precarga nombre/emoji/color de esa
// categoría propia y financeEditingCatId queda seteado hasta que se guarda o se cancela.
export function openFinanceNewCatPanel(catId = null) {
  const panel = document.getElementById('financeRowNewCatPanel');
  if (!panel) return;
  const nameInput = document.getElementById('financeNewCatNameInput');
  const emojiInput = document.getElementById('financeNewCatEmojiInput');
  const colorInput = document.getElementById('financeNewCatColorInput');
  const title = document.getElementById('financeNewCatPanelTitle');
  const btnLabel = document.getElementById('createFinCatBtnLabel');
  const existing = catId
    ? (Array.isArray(settings.customFinanceCategories) ? settings.customFinanceCategories : []).find(c => c.id === catId)
    : null;
  financeEditingCatId = existing ? existing.id : null;
  financeCategoryEditor = financeGuard(existing || null);
  if (title) title.textContent = existing ? translateText('Editar categoría') : translateText('Nueva categoría');
  if (btnLabel) btnLabel.textContent = existing ? translateText('Guardar cambios') : translateText('Crear categoría');
  if (nameInput) nameInput.value = existing ? existing.label : '';
  const defaultEmoji = existing ? existing.emoji : '🏷️';
  if (emojiInput) emojiInput.value = defaultEmoji;
  const defaultColor = existing && FINANCE_CUSTOM_CATEGORY_PALETTE.includes(existing.rgb) ? existing.rgb : FINANCE_CUSTOM_CATEGORY_PALETTE[0];
  if (colorInput) colorInput.value = defaultColor;
  renderEmojiPicker('emojiPickerNewFinCat', defaultEmoji);
  renderFinanceColorSwatches(defaultColor);
  panel.classList.add('open');
  if (nameInput) setTimeout(() => nameInput.focus(), 40);
}

export function closeFinanceNewCatPanel() {
  const panel = document.getElementById('financeRowNewCatPanel');
  if (panel) panel.classList.remove('open');
  financeEditingCatId = null;
}

function renderFinanceColorSwatches(selected) {
  const row = document.getElementById('financeNewCatColorRow');
  if (!row) return;
  row.innerHTML = FINANCE_CUSTOM_CATEGORY_PALETTE.map(rgb => ui`
    <button type="button" class="fin-cat-color-swatch ${rgb === selected ? 'selected' : ''}" data-fin-cat-color="${rgb}" style="--sw-rgb:${rgb};" aria-label="Elegir este color"></button>
  `).join('');
}

// Crea o edita una categoría propia según financeEditingCatId (seteado por openFinanceNewCatPanel).
// Alta: la agrega, la selecciona en la grilla y crea settings.financeCategories[id] vacío.
// Edición: actualiza label/emoji/rgb en el mismo objeto — no toca settings.financeCategories[id]
// (las filas ya guardadas en esa categoría siguen ahí, solo cambia cómo se ve la categoría).
export function createFinanceCategory() {
  const current = financeEditingCatId ? settings.customFinanceCategories?.find(c => c.id === financeEditingCatId) : null;
  if (!financeGuardValid(financeCategoryEditor, current)) return false;
  const nameInput = document.getElementById('financeNewCatNameInput');
  const emojiInput = document.getElementById('financeNewCatEmojiInput');
  const colorInput = document.getElementById('financeNewCatColorInput');
  const label = String(nameInput?.value || '').trim().slice(0, 24);
  if (!label) {
    toast(translateText('Ponle un nombre a la categoría'));
    return;
  }
  const emoji = String(emojiInput?.value || '').trim() || '🏷️';
  const rgb = FINANCE_CUSTOM_CATEGORY_PALETTE.includes(colorInput?.value) ? colorInput.value : FINANCE_CUSTOM_CATEGORY_PALETTE[0];
  const previous = financeMutationSnapshot();
  if (!Array.isArray(settings.customFinanceCategories)) settings.customFinanceCategories = [];

  if (financeEditingCatId) {
    const existing = settings.customFinanceCategories.find(c => c.id === financeEditingCatId);
    if (!existing) { closeFinanceNewCatPanel(); return; }
    existing.label = label;
    existing.emoji = emoji;
    existing.rgb = rgb;
    const editedId = existing.id;
    if (!saveFinanceMutation(previous)) return false;
    if (financeCategoryEditor) financeCategoryEditor.consumed = true;
    closeFinanceNewCatPanel();
    renderFinanceCategoryChips(editedId);
    selectFinanceCategoryChip(editedId);
    renderFinanceSection();
    toast(ui`Categoría "${label}" actualizada`);
    return;
  }

  const id = `custom_${makeLocalId()}`;
  settings.customFinanceCategories.push({ id, label, emoji, rgb });
  settings.financeCategories[id] = { rows: [] };
  if (!saveFinanceMutation(previous)) return false;
  if (financeCategoryEditor) financeCategoryEditor.consumed = true;
  closeFinanceNewCatPanel();
  renderFinanceCategoryChips(id);
  selectFinanceCategoryChip(id);
  toast(ui`Categoría "${label}" creada`);
}

// Borra una categoría propia. Sus filas (si tenía) no se pierden: pasan a "Otro", igual fija para
// Gastos y Metas gracias a financeRowIsMeta(). Si la categoría borrada era la seleccionada en el
// modal abierto, la selección pasa a "Otro" también.
export function financeDeleteCategory(catId) {
  const cat = (Array.isArray(settings.customFinanceCategories) ? settings.customFinanceCategories : []).find(c => c.id === catId);
  if (!cat) return;
  const catRows = settings.financeCategories[catId] ? settings.financeCategories[catId].rows : [];
  const rowCount = catRows.length;
  const guard = financeGuard(cat);
  const warning = rowCount > 0
    ? ui` Sus ${rowCount} fila(s) no se borran: pasan a la categoría "Otro".`
    : '';
  appConfirm(ui`¿Borrar la categoría "${cat.label}"?${warning} Esta acción no se puede deshacer.`, () => {
    const currentCategory = settings.customFinanceCategories.find(category => category.id === catId);
    if (!financeGuardValid(guard, currentCategory)) return false;
    guard.consumed = true;
    if (!currentCategory) return;
    const currentRows = settings.financeCategories[catId]?.rows || [];
    const previous = financeMutationSnapshot();
    if (settings.financeCategories[catId]) {
      currentRows.forEach(row => { row.categoryId = 'otro'; });
      if (!settings.financeCategories.otro) settings.financeCategories.otro = { rows: [] };
      settings.financeCategories.otro.rows.push(...currentRows);
      delete settings.financeCategories[catId];
    }
    settings.customFinanceCategories = settings.customFinanceCategories.filter(c => c.id !== catId);
    if (!saveFinanceMutation(previous)) return false;
    if (financeEditingCatId === catId) closeFinanceNewCatPanel();
    const categoryInput = document.getElementById('financeRowCategoryInput');
    const wasSelected = categoryInput && categoryInput.value === catId;
    const nextSelected = wasSelected ? 'otro' : (categoryInput ? categoryInput.value : 'otro');
    if (categoryInput) categoryInput.value = nextSelected;
    renderFinanceCategoryChips(nextSelected);
    renderFinanceSection();
    toast(ui`Categoría "${cat.label}" borrada`);
  });
}

export function saveFinanceRowModal() {
  const current = financeEditingRowId ? Object.values(settings.financeCategories).flatMap(category => category.rows).find(row => row.id === financeEditingRowId) : null;
  if (!financeGuardValid(financeRowEditor, current)) return false;
  const nameInput = document.getElementById('financeRowNameInput');
  const categoryInput = document.getElementById('financeRowCategoryInput');
  const typeInput = document.getElementById('financeRowTypeInput');
  const targetInput = document.getElementById('financeRowTargetInput');
  const targetCurrencyInput = document.getElementById('financeRowTargetCurrencyInput');
  const name = String(nameInput?.value || '').trim();
  // Blindaje: si el campo "Monto objetivo en tu moneda" tiene un valor válido, se recalcula el
  // objetivo en $ a partir de ahí en vez de confiar ciegamente en el campo oculto ya sincronizado
  // por syncFinanceRowTargetFields — cubre el caso donde ese 'input' de sincronización no llegó a
  // disparar antes de "Guardar" (autocompletado del navegador, pegado rápido, etc.), que dejaba el
  // objetivo guardado con el valor viejo aunque se viera el campo en moneda secundaria ya
  // actualizado en pantalla.
  if (financeHasSecondaryCurrency() && targetCurrencyInput) {
    const curVal = Number(targetCurrencyInput.value);
    const exchangeRate = Number(settings.exchangeRate);
    const usdVal = Number(targetInput.value);
    const currencyIsSourceOfTruth = !Number.isFinite(usdVal) || Number(targetCurrencyInput.value) !== Number((usdVal * exchangeRate).toFixed(2));
    if (currencyIsSourceOfTruth && Number.isFinite(curVal) && curVal > 0 && Number.isFinite(exchangeRate) && exchangeRate > 0) {
      targetInput.value = usdCeilFromCurrencyAmount(curVal, exchangeRate).toFixed(2);
    }
  }
  const rawTarget = Number(targetInput?.value);
  const original = financeEditingRowId ? Object.values(settings.financeCategories).flatMap(category => category.rows).find(row => row.id === financeEditingRowId) : null;
  const unchanged = original && rawTarget === Number(original.targetAmount);
  const target = unchanged ? rawTarget : financeInputUsd(rawTarget);
  if (!name) {
    toast(translateText('Ponle un nombre a la fila'));
    return;
  }
  if (!Number.isFinite(rawTarget) || rawTarget <= 0 || (!unchanged && rawTarget < .01) || rawTarget > 1e9) {
    toast(translateText('Usa un monto objetivo de al menos un centavo y de hasta mil millones de dólares.'));
    return;
  }
  const isMeta = financeRowModalKind === 'meta';
  const chosenCatId = String(categoryInput?.value || '');
  const catId = financeAllCategories().some(c => c.id === chosenCatId) ? chosenCatId : (isMeta ? 'ahorro' : 'otro');
  const previous = financeMutationSnapshot();

  if (financeEditingRowId) {
    // Una fila puede vivir en cualquier categoría (fija o propia) — ya no se restringe la búsqueda
    // según sea Gasto o Meta, porque una Meta ya no está atada a la categoría 'ahorro'.
    let foundCatId = null, foundRow = null;
    financeAllCategoryIds().forEach(cId => {
      const r = (settings.financeCategories[cId]?.rows || []).find(row => row.id === financeEditingRowId);
      if (r) { foundCatId = cId; foundRow = r; }
    });
    if (!foundRow) {
      toast(translateText('No se encontró la fila a editar'));
      closeModal('financeRowModal');
      financeEditingRowId = null;
      return;
    }

    // El modal ya no edita el monto asignado (eso vive en el pill +/- de la fila, ver
    // financeApplySignedAmount) — si el objetivo se editó por debajo de lo ya asignado, se recorta
    // para no dejar un Gasto por encima de su propio objetivo.
    const oldAssigned = Number(foundRow.assignedAmount) || 0;
    const clampedAssigned = isMeta ? oldAssigned : Math.min(oldAssigned, target);

    foundRow.name = name;
    foundRow.targetAmount = target;
    foundRow.assignedAmount = clampedAssigned;
    // Se guarda explícito en cada edición (incluida una fila vieja sin este campo, ver
    // financeRowIsMeta) para que el tipo ya no dependa de su categoría.
    foundRow.kind = isMeta ? 'meta' : 'gasto';
    if (!isMeta) {
      foundRow.recurring = (typeInput?.value || 'recurring') === 'recurring';
    }
    if (catId !== foundCatId) {
      settings.financeCategories[foundCatId].rows = settings.financeCategories[foundCatId].rows.filter(r => r.id !== foundRow.id);
      foundRow.categoryId = catId;
      settings.financeCategories[catId].rows.push(foundRow);
    }
    financeRunAutoFillCascade();
    if (!saveFinanceMutation(previous)) return false;
    if (financeRowEditor) financeRowEditor.consumed = true;
    closeModal('financeRowModal');
    render();
    toast(isMeta ? translateText('Meta actualizada') : translateText('Gasto actualizado'));
    financeEditingRowId = null;
    return;
  }

  const cat = settings.financeCategories[catId];
  // La cola de prioridad es GLOBAL (todas las categorías de Gastos combinadas, ver
  // financeGastoRowsSorted) — el máximo debe salir de ahí, no de `cat.rows` (solo esta categoría),
  // o dos filas de categorías distintas pueden terminar con el mismo número de prioridad.
  const priorityQueue = isMeta ? financeMetaRowsSorted() : financeGastoRowsSorted();
  const maxPriority = priorityQueue.reduce((max, r) => Math.max(max, Number(r.priority) || 0), 0);
  const row = {
    id: makeLocalId(),
    name,
    categoryId: catId,
    kind: isMeta ? 'meta' : 'gasto',
    targetAmount: target,
    assignedAmount: 0,
    priority: maxPriority + 1,
  };
  if (!isMeta) {
    row.recurring = (typeInput?.value || 'recurring') === 'recurring';
    row.manualPaid = false;
  }
  cat.rows.push(row);
  // La fila nueva entra al final de su cola (prioridad más baja) — si ya había Disponible sin
  // asignar de antes, solo le toca lo que sobre después de las filas con más prioridad.
  financeRunAutoFillCascade();
  if (!saveFinanceMutation(previous)) return false;
  if (financeRowEditor) financeRowEditor.consumed = true;
  closeModal('financeRowModal');
  render();
  toast(isMeta ? translateText('Meta agregada') : translateText('Gasto agregado'));
}

// Mismo criterio que updateChipsScrollHint, aplicado a las filas de Totales de Finanzas
// (#pageFinance.wk-total-metrics) — puede haber 2 a la vez (Gastos y Metas), se revisan todas.
export function updateFinanceTotalsScrollHint() {
  document.querySelectorAll('#pageFinance .wk-total-metrics').forEach(el => {
    const overflows = el.scrollWidth > el.clientWidth + 1;
    el.classList.toggle('is-scrollable', overflows);
  });
}
