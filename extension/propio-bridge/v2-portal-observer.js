// Portal V2: turno, llamadas, disponibilidad e historial. Los únicos clics son Go online, Go offline, el
// Continue del cuadro de micrófono y cámara, y el calendario y las páginas de «Traer de Propio»;
// nunca Accept ni Reject. Al worker salen clasificaciones fijas y las filas del historial (fecha,
// hora, minutos y pago): nunca nombres, números de intérprete ni texto libre de la página.
import { readV2Call, createV2CallFollower } from './v2-call-reader.js';
import { readV2History } from './v2-history-reader.js';
import { collectV2Range } from './v2-history-fetch.js';

const WELCOME = /^welcome back,\s+.{1,180}\s*\(\d{1,12}\)$/i;
const clean = element => String(element?.textContent || '').replace(/\s+/g, ' ').trim();

// El saludo son tres <span> hermanos: hay que unirlos con espacios. No se filtra por visibilidad:
// los diálogos del V2 pueden marcar el resto de la página como oculto sin que la sesión cambie.
function greeted(document) {
  return [...document.querySelectorAll('span')].some(span => /^welcome back,$/i.test(clean(span)) &&
    WELCOME.test([...span.parentElement.children].map(clean).join(' ')));
}

export function readV2Observation(document, pathname) {
  const route = String(pathname || '').toLowerCase().replace(/\/+$/, '');
  if (route === '/login') return { session: 'logged-out', offline: false };
  const job = /^\/job\/./.test(route);
  const session = job || ((route === '/portal' || route === '/settings') && greeted(document)) ? 'authenticated' : 'unknown';
  const rows = [...document.querySelectorAll('[role="status"] [role="grid"][aria-label="Interpreter status"] [role="row"]')];
  return { session, offline: !job && rows.length > 0 && rows.every(row => row.getAttribute('aria-label') === 'Offline') };
}

function usable(element) {
  if (element.disabled || element.getAttribute('aria-disabled') === 'true' || element.hidden ||
      element.closest('[hidden],[aria-hidden="true"],[inert]') || !element.getClientRects().length) return false;
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}
// Un solo botón con ese texto; si hay dos o ninguno, no se toca nada.
function only(buttons, pattern) {
  const found = [...buttons].filter(button => pattern.test(clean(button)) && usable(button));
  return found.length === 1 ? found[0] : null;
}
export function readV2Buttons(document, pathname) {
  const none = { start: null, stop: null };
  try {
    if (!/^\/(portal|settings)\/?$/i.test(String(pathname || ''))) return none;
    const states = [...document.querySelectorAll('[role="status"] [role="grid"][aria-label="Interpreter status"] [role="row"]')]
      .map(row => row.getAttribute('aria-label'));
    if (!states.length) return none;
    const buttons = document.querySelectorAll('button');
    return { start: states.every(state => state === 'Offline') ? only(buttons, /^go online$/i) : null,
      stop: states.every(state => state === 'Online' || state === 'Wrap up') ? only(buttons, /^go offline$/i) : null };
  } catch { return none; }
}
// Del cuadro solo se vio «Continue … camera»: nunca uno que diga seguir sin cámara o micrófono.
export function v2ContinueButton(document) {
  try {
    const buttons = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')]
      .flatMap(dialog => [...dialog.querySelectorAll('button')]);
    return only(buttons, /^continue\b(?!.*\b(without|no)\b).*\bcamera$/i);
  } catch { return null; }
}

export function createV2Observer({ document, location, send, documentId, now = () => Date.now(), trustedClick = event => event.isTrusted, collector = collectV2Range }) {
  let stopped = false, candidate = null, candidateAt = 0, offlineAt = null, pendingSignal = null;
  const calls = createV2CallFollower({ now });
  let wish = null, continueUntil = 0, rang = false, onlineAt = null;
  async function sendWish() {
    const intent = wish;
    if (!intent) return;
    try {
      const result = await send({ kind: 'portal-manual-availability', documentId, action: intent.action });
      if (result?.ok && wish === intent) wish = null;
    } catch { /* Se reintenta con la siguiente lectura. */ }
  }
  // Lo que él pulsa a mano manda: Go offline pausa y Go online reanuda.
  function click(event) {
    if (!trustedClick(event)) return;
    const button = event.target?.closest?.('button'), label = button ? clean(button).toLowerCase() : '';
    if (label !== 'go online' && label !== 'go offline') return;
    continueUntil = 0; rang = false;
    wish = { action: label === 'go offline' ? 'stop' : 'start' };
    void sendWish();
  }
  // Sonó, no se contestó y quedó Offline: no se lo vuelve a poner Online.
  function followRinging(call, reading, time) {
    if (call === 'incoming') { rang = true; onlineAt = null; return; }
    if (call === 'connected' || reading.session === 'logged-out' || /^\/job\//i.test(location.pathname)) rang = false;
    if (!rang) return;
    if (reading.offline) {
      if (time - offlineAt >= 750) { wish = { action: 'stop' }; rang = false; }
    } else if (readV2Buttons(document, location.pathname).stop) {
      onlineAt ??= time;
      if (time - onlineAt >= 5000) rang = false;
    } else onlineAt = null;
  }
  let historyKey = '', historyAt = 0, historySent = '', fetching = false;
  // Mientras corre, la lectura automática se pausa: las filas de otras fechas no se importan solas.
  async function collect({ from, to }) {
    // Con el cuadro de Go online a medias tampoco empieza: primero se pulsa su Continue.
    if (stopped || fetching || (continueUntil > now() && v2ContinueButton(document))) return { ok: false, reason: 'portal-busy' };
    fetching = true;
    try { return await collector({ document, location, from, to }); }
    finally { fetching = false; historyKey = ''; }
  }
  // La tabla a la vista, ya quieta y una sola vez. Sin permiso del worker se olvida lo enviado.
  async function history(enabled, time) {
    let found = null;
    try { if (enabled && /^\/portal\/?$/i.test(location.pathname)) found = readV2History(document, time); } catch { /* El turno se sigue detectando. */ }
    const key = found?.count ? JSON.stringify(found) : '';
    if (!enabled) historySent = '';
    if (key !== historyKey) { historyKey = key; historyAt = time; return; }
    if (!key || key === historySent || time - historyAt < 750) return;
    for (let i = 0; i < Math.max(1, found.records.length); i += 100) {
      const result = await send({ kind: 'portal-history', documentId, count: found.count, invalid: found.invalid, coverage: 'page', records: found.records.slice(i, i + 100) });
      if (!result?.ok) return;
    }
    historySent = key;
  }
  // Si la lectura de llamadas falla, el turno se sigue detectando.
  const readCall = () => { try { return readV2Call(document, location.pathname); } catch { return 'unknown'; } };
  async function sample() {
    if (stopped) return;
    const reading = readV2Observation(document, location.pathname), time = now();
    // "Offline" es lo que deja actuar en el V1: tiene que sostenerse. Cualquier otro estado avisa enseguida.
    offlineAt = reading.offline ? offlineAt ?? time : null;
    const call = reading.session === 'logged-out' ? 'unknown' : readCall();
    if (reading.session === 'logged-out') { calls.reset(); pendingSignal = null; }
    else pendingSignal = calls.push(call, location.pathname) || pendingSignal;
    followRinging(call, reading, time);
    if (!fetching && continueUntil > time && reading.session === 'authenticated' && call !== 'incoming' && call !== 'connected') {
      const next = v2ContinueButton(document);
      if (next) { continueUntil = 0; next.click(); }
    }
    if (reading.session !== candidate) { candidate = reading.session; candidateAt = time; return; }
    if (time - candidateAt < 750) return;
    try {
      const signal = pendingSignal, offline = offlineAt !== null && time - offlineAt >= 750;
      const idle = reading.session === 'authenticated' && call === 'idle';
      const buttons = readV2Buttons(document, location.pathname);
      const canStart = idle && offline && !wish && !rang && Boolean(buttons.start);
      const available = idle && Boolean(buttons.stop);
      const result = await send({ kind: 'portal-observation', documentId, observedAt: new Date(time).toISOString(),
        session: reading.session, call, offline, ...(canStart ? { canStart } : {}), ...(available ? { available } : {}), ...(signal ? { signal } : {}) });
      // La señal se repite hasta que el worker puede usarla: con la sesión sin reconocer la descarta.
      if (result?.ok && reading.session === 'authenticated' && pendingSignal === signal) pendingSignal = null;
      if (wish) await sendWish();
      else await act(result, result?.prepare === true && canStart ? 'start' : result?.stopCalls === true && available ? 'stop' : null, time);
      if (!fetching) await history(result?.historyEnabled === true, time);
      return result;
    } catch (error) {
      if (/extension context invalidated/i.test(String(error?.message))) stop();
    }
  }
  async function act(result, action, requestedAt) {
    const recent = () => now() >= requestedAt && now() - requestedAt <= 3000;
    if (fetching || !action || !result.commandId || !recent() || !(Date.parse(result.authorizationUntil) > now())) return;
    const confirmed = await send({ kind: 'confirm-automation-action', documentId, commandId: result.commandId });
    if (stopped || fetching || wish || !confirmed?.ok || !recent() || !(Date.parse(confirmed.authorizationUntil) > now()) || readCall() !== 'idle') return;
    const button = readV2Buttons(document, location.pathname)[action];
    if (!button) return;
    continueUntil = action === 'start' ? now() + 20000 : 0;
    button.click();
  }
  function stop() { stopped = true; document.removeEventListener?.('click', click, true); }
  document.addEventListener?.('click', click, true);
  return { sample, stop, collect, isStopped: () => stopped };
}
