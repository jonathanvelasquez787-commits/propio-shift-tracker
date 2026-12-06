import { ui, translateText } from './i18n.js';
import { isoDayToUs } from './propio-history-range.js';
import { portalRecordsText } from './propio-history-records.js';

export function callsFetchMessage(reason) {
  switch (reason) {
    case 'no-portal':
    case 'no-history': return translateText('Abrí el historial de llamadas en Propio, con tu sesión iniciada, y tocá Traer otra vez.');
    case 'no-date-fields': return translateText('No encontré los campos de fecha en Propio. Ponelos vos en el historial y tocá Traer otra vez.');
    case 'dates-not-applied': return translateText('Propio no aceptó las fechas. Ponelas vos en el historial de Propio y tocá Traer otra vez.');
    case 'active-portal-call': return translateText('Hay una llamada en curso en Propio. Esperá a que termine.');
    case 'account-needed': return translateText('Conectá la extensión con tu cuenta antes de traer llamadas.');
    case 'invalid-range': return translateText('Elegí fechas válidas: Desde no puede ser después de Hasta.');
    case 'future-range': return translateText('Elegí fechas que ya pasaron.');
    case 'portal-busy': return translateText('Propio está ocupado. Probá en unos segundos.');
    case 'user-interrupted': return translateText('Se canceló porque tocaste Propio mientras se leía. No se importó nada.');
    case 'timeout': return translateText('Propio tardó demasiado. No se importó nada.');
    case 'scan-failed': return translateText('No se pudo leer todo el historial de Propio. No se importó nada; probá otra vez.');
    default: return translateText('No se pudo traer desde Propio. No se importó nada.');
  }
}

// Deja «Hasta» en el día de hoy (hora local) cada vez que se abre Pegar Llamadas; «Desde» no se toca.
export function fillCallsFetchToday(doc = globalThis.document, now = new Date()) {
  const box = doc?.getElementById('callsFetchBox'), toInput = doc?.getElementById('callsFetchToInput');
  if (!box || box.hidden || !toInput) return;
  const pad = value => String(value).padStart(2, '0');
  toInput.value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function initCallsFetch(doc = globalThis.document, chromeApi = globalThis.chrome, loc = globalThis.location) {
  if (!doc || !loc || loc.protocol !== 'chrome-extension:' || !chromeApi?.runtime?.sendMessage) return null;
  const box = doc.getElementById('callsFetchBox'), fromInput = doc.getElementById('callsFetchFromInput'), toInput = doc.getElementById('callsFetchToInput');
  const button = doc.getElementById('callsFetchBtn'), status = doc.getElementById('callsFetchStatus');
  const pasteBox = doc.getElementById('callInput'), importButton = doc.getElementById('importBtn');
  if (!box || !fromInput || !toInput || !button || !status || !pasteBox || !importButton) return null;
  box.hidden = false;
  let busy = false;
  const say = text => { status.textContent = text; status.hidden = !text; };
  async function run() {
    if (busy) return;
    const first = fromInput.value || toInput.value, last = toInput.value || fromInput.value;
    if (!first) { say(translateText('Elegí una fecha o un rango de fechas.')); return; }
    const from = isoDayToUs(first), to = isoDayToUs(last);
    if (!from || !to) { say(callsFetchMessage('invalid-range')); return; }
    if (pasteBox.value.trim()) { say(translateText('Primero importá o limpiá lo que pegaste arriba.')); return; }
    busy = true; button.disabled = true;
    say(translateText('Trayendo llamadas de Propio… No toques Propio mientras tanto.'));
    let result;
    try { result = await chromeApi.runtime.sendMessage({ kind: 'fetch-propio-history', from, to }); } catch { result = null; }
    busy = false; button.disabled = false;
    if (!result?.ok) { say(callsFetchMessage(result?.reason)); return; }
    if (!result.records.length) {
      const [shownFrom, shownTo] = Array.isArray(result.shown) ? result.shown : [];
      say(ui`No vi llamadas de esas fechas. Propio mostraba ${Number(result.total) || 0} fila(s) con «${shownFrom || '—'}» → «${shownTo || '—'}». Revisá que Propio muestre esas fechas y probá otra vez.`);
      return;
    }
    const other = result.outside > 0 ? ui` (${result.outside} de otras fechas no se importaron)` : '';
    say(ui`Propio devolvió ${result.records.length} llamada(s).${other}`);
    pasteBox.value = portalRecordsText(result.records);
    importButton.click();
  }
  button.addEventListener('click', run);
  return { run };
}
