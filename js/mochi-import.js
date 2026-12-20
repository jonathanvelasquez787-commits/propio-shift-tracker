import { ui, translateText, displayLocale } from './i18n.js';
import { decodeCsvBytes } from './mochi-csv.js';


const moneyNumber = value => {
  const number = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(number) ? number : 0;
};
const dayOf = callDate => {
  const [month, day, year] = String(callDate).split('/').map(Number);
  return new Date(year, month - 1, day);
};
const list = items => {
  try { return new Intl.ListFormat(displayLocale(), { style: 'long', type: 'conjunction' }).format(items); } catch { return items.join(', '); }
};

// Lo que muestra la vista previa, calculado con lo que importCalls aceptaría de verdad (simulacro sin guardar).
export function mochiPreviewModel(plan) {
  const fresh = plan.accepted.filter(item => !item.replacementKind).map(item => item.call);
  const diagnostics = plan.diagnostics || [];
  const days = fresh.map(call => dayOf(call.callDate)).sort((a, b) => a - b);
  return {
    count: fresh.length,
    replaced: plan.accepted.length - fresh.length,
    minutes: Math.round(fresh.reduce((sum, call) => sum + (Number(call.durationMin) || 0), 0)),
    pay: Math.round(fresh.reduce((sum, call) => sum + moneyNumber(call.pay), 0) * 100) / 100,
    bonus: Math.round(fresh.reduce((sum, call) => sum + (call.frozenHigherRateBonus?.amount || 0), 0) * 100) / 100,
    dayCount: new Set(fresh.map(call => call.callDate)).size,
    first: days[0] || null,
    last: days[days.length - 1] || null,
    repeated: plan.skippedDuplicates.length + diagnostics.filter(item => item.reason === 'duplicate-input').length,
    overlapped: plan.skippedOverlaps.length,
    future: plan.futureRows.length,
    unreadable: diagnostics.filter(item => item.reason !== 'duplicate-input').length,
  };
}

export function mochiCountText(count) {
  return count === 0 ? translateText('Ninguna llamada nueva') : count === 1 ? ui`${count} llamada nueva` : ui`${count} llamadas nuevas`;
}

export function mochiRangeText(model) {
  if (!model.first) return '';
  const format = (date, year) => new Intl.DateTimeFormat(displayLocale(), { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) }).format(date);
  const dayText = model.dayCount === 1 ? ui`${model.dayCount} día` : ui`${model.dayCount} días`;
  const range = model.first.getTime() === model.last.getTime()
    ? format(model.last, true)
    : `${format(model.first, model.first.getFullYear() !== model.last.getFullYear())} – ${format(model.last, true)}`;
  return `${range} · ${dayText}`;
}

export function mochiDurationText(minutes) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? ui`${hours} h ${rest} min` : ui`${rest} min`;
}

export function mochiSkipsText(model) {
  const parts = [];
  if (model.repeated) parts.push(model.repeated === 1 ? ui`${model.repeated} repetida` : ui`${model.repeated} repetidas`);
  if (model.overlapped) parts.push(model.overlapped === 1 ? ui`${model.overlapped} que se traslapa` : ui`${model.overlapped} que se traslapan`);
  if (model.future) parts.push(model.future === 1 ? ui`${model.future} futura` : ui`${model.future} futuras`);
  if (model.unreadable) parts.push(model.unreadable === 1 ? ui`${model.unreadable} ilegible` : ui`${model.unreadable} ilegibles`);
  if (!parts.length) return '';
  const total = model.repeated + model.overlapped + model.future + model.unreadable;
  return total === 1 ? ui`Se omite ${list(parts)}.` : ui`Se omiten ${list(parts)}.`;
}

// Porcentaje que se muestra mientras trabaja: de 0 a 99 (el 100 % no se enseña: al terminar la pantalla se cierra sola).
export function mochiProgressPercent(done, total) {
  if (!(total > 0) || !(done > 0)) return 0;
  return Math.max(0, Math.min(99, Math.floor(done / total * 100)));
}

// Barra al guardar (de 0 a 99, nunca retrocede): leer las filas llega hasta 40 %, el aviso del trozo que no se parte
// («Guardando… un momento») es 45 % y el recálculo por días va de 45 a 99 %.
export function mochiSaveProgress(step) {
  const done = Number(step?.done) || 0, total = Number(step?.total) || 0;
  if (step?.phase === 'save') return { percent: 45, kind: 'save' };
  if (step?.phase === 'days') return { percent: total > 0 ? Math.min(99, 45 + Math.round(54 * Math.max(0, Math.min(done, total)) / total)) : 45, kind: 'days' };
  return { percent: total > 0 ? Math.max(0, Math.min(40, Math.floor(40 * Math.max(0, done) / total))) : 0, kind: 'rows' };
}

// Deja que el navegador pinte antes de seguir con un trabajo largo.
const nextFrame = () => new Promise(resolve => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => setTimeout(resolve, 0)) : setTimeout(resolve, 0)));

export function initMochiImport(doc, api) {
  const el = id => doc.getElementById(id);
  const card = doc.querySelector('#callsModal .modal-card');
  const file = el('mochiCsvFile'), pickRow = el('mochiPick'), pickBtn = el('mochiPickBtn');
  const preview = el('mochiPreview'), actions = el('mochiActions'), importBtn = el('mochiImportBtn'), cancelBtn = el('mochiCancelBtn');
  const fileName = el('mochiFileName'), countLine = el('mochiCount'), rangeLine = el('mochiRange'), totalsLine = el('mochiTotals');
  const skipsLine = el('mochiSkips'), replacedLine = el('mochiReplaced');
  const bonusLine = el('mochiBonus');
  if (!card || !file || !pickRow || !pickBtn || !preview || !actions || !importBtn || !cancelBtn || !fileName || !countLine || !rangeLine || !totalsLine || !skipsLine || !replacedLine || !bonusLine) return null;
  // Aviso de progreso (opcional: si la pantalla no trae estos elementos todo funciona igual, sin barra).
  const checking = el('mochiChecking'), checkingName = el('mochiCheckingName'), checkingBar = el('mochiCheckingBar'), checkingPct = el('mochiCheckingPct');
  const checkingFill = el('mochiCheckingFill'), checkingCount = el('mochiCheckingCount'), checkingCancel = el('mochiCheckingCancel');
  const saving = el('mochiSaving'), savingBar = el('mochiSavingBar'), savingPct = el('mochiSavingPct'), savingFill = el('mochiSavingFill'), savingCount = el('mochiSavingCount');
  let rows = null, busy = false, cancelled = false;
  const number = value => { try { return Number(value).toLocaleString(displayLocale()); } catch { return String(value); } };
  function paint(parts, step, view) {
    const percent = view ? view.percent : mochiProgressPercent(step?.done, step?.total);
    if (parts.pct) parts.pct.textContent = `${percent} %`;
    if (parts.fill) parts.fill.style.width = `${percent}%`;
    if (parts.bar) parts.bar.setAttribute('aria-valuenow', String(percent));
    if (parts.count) {
      const done = number(Math.min(step?.done || 0, step?.total || 0)), of = number(step?.total || 0);
      parts.count.textContent = view?.kind === 'save' ? translateText('Guardando… un momento') : view?.kind === 'days' ? ui`Guardando: ${done} de ${of} días` : ui`${done} de ${of} filas`;
    }
    return percent;
  }
  const checkingParts = { pct: checkingPct, fill: checkingFill, bar: checkingBar, count: checkingCount };
  const savingParts = { pct: savingPct, fill: savingFill, bar: savingBar, count: savingCount };
  function showChecking(name, on) {
    if (!checking) return;
    checking.hidden = !on;
    pickRow.hidden = on || card.classList.contains('mochi-previewing');
    if (on) { if (checkingName) checkingName.textContent = name; paint(checkingParts, { done: 0, total: 0 }); }
    if (checkingCancel) checkingCancel.disabled = !on;
  }
  function showSaving(on) {
    if (!saving) return;
    saving.hidden = !on;
    if (on) paint(savingParts, { done: 0, total: 0 });
  }

  const setLine = (node, text) => { node.textContent = text; node.hidden = !text; };
  function setPreviewing(on) {
    card.classList.toggle('mochi-previewing', on);
    preview.hidden = !on; actions.hidden = !on; pickRow.hidden = on;
  }
  function reset() {
    rows = null; busy = false; cancelled = false; file.value = '';
    showChecking('', false); showSaving(false);
    importBtn.disabled = false; cancelBtn.disabled = false;
    setPreviewing(false);
  }
  function show(name, plan) {
    const model = mochiPreviewModel(plan);
    const total = model.count + model.replaced;
    fileName.textContent = name;
    setLine(countLine, mochiCountText(model.count));
    setLine(rangeLine, model.count ? mochiRangeText(model) : '');
    setLine(totalsLine, model.count ? `${mochiDurationText(model.minutes)} · ${api.money(model.pay + model.bonus)}` : '');
    const bonusText = `$${model.bonus.toFixed(2)}`;
    setLine(bonusLine, model.bonus ? ui`Incluye ${bonusText} de Higher Rate.` : '');
    setLine(skipsLine, mochiSkipsText(model));
    setLine(replacedLine, !model.replaced ? '' : model.replaced === 1 ? translateText('Se actualiza 1 llamada en vivo.') : ui`Se actualizan ${model.replaced} llamadas en vivo.`);
    importBtn.textContent = total === 1 ? ui`Importar ${total} llamada` : total ? ui`Importar ${total} llamadas` : translateText('Importar');
    importBtn.disabled = !total;
    setPreviewing(true);
  }

  pickBtn.addEventListener('click', () => { if (!busy) file.click(); });
  cancelBtn.addEventListener('click', () => { if (!busy) reset(); });
  if (checkingCancel) checkingCancel.addEventListener('click', () => { cancelled = true; checkingCancel.disabled = true; });
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    if (!chosen || busy) return;
    busy = true; cancelled = false;
    try {
      // Primero se pinta «Revisando…» y después se lee el archivo: leerlo y armar las filas también tarda con miles de líneas.
      showChecking(chosen.name, true);
      if (checking) await nextFrame();
      let parsed = api.parse(decodeCsvBytes(await chosen.arrayBuffer())), base = 0;
      if (typeof parsed?.next === 'function') {
        // Lectura por trozos (leer las líneas y armar las filas: 0-30 % de la barra); cada ~80 ms deja pintar y atender «Cancelar». El simulacro va de 30 a 98 %.
        base = 30;
        const steps = parsed;
        parsed = null;
        for (let until = Date.now() + 80; !cancelled;) {
          const next = steps.next();
          if (next.done) { parsed = next.value; break; }
          const [part, done, total] = next.value;
          paint(checkingParts, { done, total }, { percent: Math.floor(15 * (part + done / total)), kind: 'rows' });
          if (Date.now() >= until) { await nextFrame(); until = Date.now() + 80; }
        }
      }
      if (cancelled) return;
      if (parsed.missing.length) { api.toast(ui`No reconozco este CSV. Faltan las columnas: ${parsed.missing.join(', ')}.`); return; }
      if (!parsed.rows.length) { api.toast(translateText('No encontré llamadas válidas en este archivo.')); return; }
      const plan = await api.plan(parsed.rows, step => { paint(checkingParts, step, base ? { percent: base + Math.floor(mochiProgressPercent(step?.done, step?.total) * .69), kind: 'rows' } : undefined); return !cancelled; });
      if (!plan || cancelled) return;
      rows = parsed.rows;
      showChecking('', false);
      show(chosen.name, plan);
    } catch {
      api.toast(translateText('No se pudo leer el archivo.'));
    } finally {
      showChecking('', false);
      busy = false; cancelled = false; file.value = '';
    }
  });
  importBtn.addEventListener('click', async () => {
    if (busy || !rows) return;
    busy = true; importBtn.disabled = true; cancelBtn.disabled = true;
    const label = importBtn.textContent;
    importBtn.textContent = translateText('Importando…');
    showSaving(true);
    // Con miles de filas importar tarda un momento: se deja pintar el aviso antes.
    await nextFrame();
    // Si no hay espacio se avisa ANTES de empezar y no se cambia nada (el archivo sigue en la vista previa).
    let enough = true;
    try { if (api.room) enough = (await api.room(rows)) !== false; } catch { enough = true; }
    if (!enough) {
      api.toast(translateText('No hay espacio suficiente para importar. No se cambió nada.'));
      busy = false; showSaving(false); importBtn.textContent = label; importBtn.disabled = false; cancelBtn.disabled = false;
      return;
    }
    let result, shown = 0;
    try {
      result = await api.commit(rows, step => {
        const view = mochiSaveProgress(step);
        shown = Math.max(shown, view.percent);
        const percent = paint(savingParts, step, { ...view, percent: shown });
        importBtn.textContent = ui`Importando… ${percent} %`;
      });
    } catch { result = false; }
    busy = false;
    if (result === false) {
      showSaving(false); importBtn.textContent = label; importBtn.disabled = false; cancelBtn.disabled = false;
      return;
    }
    reset();
  });
  return { reset };
}
