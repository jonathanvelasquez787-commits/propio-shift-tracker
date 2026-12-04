// Traspaso de sesion (parte 2b de "una sola sesion a la vez"): el aviso y la pausa.
// Une las piezas de session-handoff.js con la pantalla de arranque:
//  - Al abrir, si hay otra sesion abierta en otro lugar, pregunta antes de abrir.
//  - "Abrir aqui" pide el traspaso, espera unos segundos a que la otra suba su ultimo estado y abre.
//  - La sesion que ya estaba abierta mira cada pocos segundos; al ver el pedido sube lo que tenia,
//    avisa que ya puede abrir la otra y se recarga en una pantalla de pausa (sin la app montada).
// Reglas que no se rompen:
//  - Si la nube falla o tarda, se abre normal: nunca se bloquea a la persona por esto.
//  - NUNCA se cierra la sesion de la cuenta (podria tumbar al worker de la extension).
//  - Una sesion en pausa no sube nada, no contesta "lista" a la extension y no tiene la app corriendo.
//  - Lo que la sesion pausada no alcanzo a subir queda en copias recuperables, nunca se pierde ni pisa la nube.
import { translateText, ui } from './i18n.js';
import { findOtherSessions, announcePresence, dropNotes, requestTakeover, ackTakeover, waitForTakeoverAck, createTakeoverWatcher, createTakeoverNudge } from './session-handoff.js';
import { getSessionNote } from './session-note.js';
import { settleForTakeover, yieldToCloud, deviceId, deviceLabel } from './sync.js';

export const PAUSE_MARK_KEY = 'propio_session_paused_v1';
// Topes de tiempo de "Abrir aqui": pase lo que pase en la nube, la ventanita abre. Normalmente tarda ~3 s.
export const TAKEOVER_TOTAL_LIMIT_MS = 20000;
export const YIELD_LIMIT_MS = 5000;
// Una sesion viva renueva su nota cada 10 s. Si la mas reciente tiene mas de STALE_NOTE_SECONDS, nadie esta
// contestando alli (pagina cerrada sin avisar, pestana dormida): preguntarle a la persona no sirve de nada.
// Se pide el traspaso sola y se espera poco (STALE_WAIT_MS) la confirmacion de una sesion dormida que despierte.
export const STALE_NOTE_SECONDS = 20;
export const STALE_WAIT_MS = 6000;

// Letra chica de la pregunta: de que sesion es la nota y hace cuanto dio señal (la mas reciente).
export function describeOtherSession(others, otherKind) {
  const row = others.filter(r => r.kind === otherKind).sort((a, b) => a.ageSeconds - b.ageSeconds)[0];
  if (!row) return '';
  const seconds = Math.max(0, Math.round(row.ageSeconds));
  const when = seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
  const label = String(row.label || '').trim().slice(0, 40);
  return label ? ui`Última señal de esa sesión (${label}): hace ${when}.` : ui`Última señal de esa sesión: hace ${when}.`;
}

export function currentSessionKind() {
  return typeof location !== 'undefined' && location.protocol === 'chrome-extension:' ? 'extension' : 'web';
}

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Marca de "esta pagina quedo en pausa". Vive en el almacenamiento del navegador para que
// sobreviva a recargas y a cerrar/abrir la ventanita.
export function readPauseMark(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage.getItem(PAUSE_MARK_KEY) || 'null');
    return value && typeof value === 'object' ? { saved: value.saved !== false, resume: value.resume === true } : null;
  } catch { return null; }
}
export function writePauseMark(mark, storage = globalThis.localStorage) {
  try { storage.setItem(PAUSE_MARK_KEY, JSON.stringify({ saved: mark.saved !== false, resume: mark.resume === true })); return true; }
  catch { return false; }
}
export function clearPauseMark(storage = globalThis.localStorage) {
  try { storage.removeItem(PAUSE_MARK_KEY); } catch { /* sin almacenamiento: no hay marca que borrar */ }
}

// Pantallas (se dibujan dentro del gate de arranque, antes de montar la app).
export function createGateScreens({ body = () => document.getElementById('bootGateBody') } = {}) {
  const put = (html) => { const el = body(); if (el) el.innerHTML = html; return el; };
  const listen = (id, handler) => { const el = document.getElementById(id); if (el) el.addEventListener('click', handler); };
  function prompt({ otherKind, onHere, onCancel, cancelled = false, detail = '' }) {
    const text = cancelled
      ? translateText('Propio sigue abierto en la otra sesión. Aquí no se abrirá hasta que toques Abrir aquí.')
      : otherKind === 'web'
        ? translateText('Tienes Propio abierto en la web. Si abres aquí, la web subirá su último estado y se pausará. Esperaremos unos segundos a que termine.')
        : translateText('Tienes Propio abierto en la herramienta. Si abres aquí, la herramienta subirá su último estado y se pausará. Esperaremos unos segundos a que termine.');
    const title = cancelled ? translateText('Propio no se abrió aquí') : translateText('Ya hay una sesión abierta');
    put(`
    <div class="boot-card" id="sessionSwitchCard" data-state="${cancelled ? 'cancelled' : 'prompt'}">
      <div class="boot-card-title">${escapeHtml(title)}</div>
      <p class="boot-card-text">${escapeHtml(text)}</p>
      ${detail && !cancelled ? `<p class="boot-card-hint" id="sessionSwitchDetail">${escapeHtml(detail)}</p>` : ''}
      <div class="boot-card-actions">
        <button class="mc-btn-primary cyan" id="sessionSwitchHere" type="button">${escapeHtml(translateText('Abrir aquí'))}</button>
        ${cancelled ? '' : `<button class="boot-btn-quiet" id="sessionSwitchCancel" type="button">${escapeHtml(translateText('Cancelar'))}</button>`}
      </div>
    </div>`);
    listen('sessionSwitchHere', onHere);
    listen('sessionSwitchCancel', onCancel);
  }
  function waiting() {
    put(`
    <span class="boot-spinner" aria-hidden="true"></span>
    <span class="boot-text" id="bootGateText">${escapeHtml(translateText('Esperando a que la otra sesión guarde…'))}</span>`);
  }
  function paused({ saved, onBack }) {
    const text = saved
      ? translateText('Esta sesión quedó en pausa. Tus datos ya están guardados. Si vuelves aquí, la otra sesión se pausará.')
      : translateText('Esta sesión quedó en pausa. Lo que no alcanzó a subirse quedó en copias recuperables. Si vuelves aquí, la otra sesión se pausará.');
    put(`
    <div class="boot-card" id="sessionSwitchCard" data-state="paused">
      <div class="boot-card-title">${escapeHtml(translateText('Abriste Propio en otro lugar'))}</div>
      <p class="boot-card-text">${escapeHtml(text)}</p>
      <p class="boot-card-hint">${escapeHtml(translateText('Las llamadas esperan en la cola hasta que una sesión las reciba.'))}</p>
      <div class="boot-card-actions">
        <button class="mc-btn-primary cyan" id="sessionSwitchBack" type="button">${escapeHtml(translateText('Volver aquí'))}</button>
      </div>
    </div>`);
    listen('sessionSwitchBack', onBack);
  }
  return { prompt, waiting, paused };
}

export function createSessionSwitch({
  getClient, getDeviceId = deviceId, getLabel = deviceLabel, kind = currentSessionKind(),
  readMark = readPauseMark, writeMark = writePauseMark, clearMark = clearPauseMark,
  screens = createGateScreens(), settle = settleForTakeover, yieldCloud = yieldToCloud, announce = announcePresence,
  leaveNote = async () => { const note = getSessionNote(); if (note) await note.stop(); }, dropOld = dropNotes,
  reload = () => window.location.reload(), closeWindow = () => { try { window.close(); } catch { /* nada */ } },
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
  setTimer, clearTimer, takeoverLimitMs = TAKEOVER_TOTAL_LIMIT_MS, yieldLimitMs = YIELD_LIMIT_MS,
}) {
  const startTimer = setTimer || ((fn, ms) => setTimeout(fn, ms));
  const stopTimer = clearTimer || (id => clearTimeout(id));
  // Espera `promise` como mucho `ms`. Si se acaba el tiempo (o falla) devuelve `fallback` y avisa con `onTimeout`.
  function within(promise, ms, fallback, onTimeout = () => {}) {
    return new Promise((resolve) => {
      const id = startTimer(() => { try { onTimeout(); } catch { /* nada */ } resolve(fallback); }, ms);
      Promise.resolve(promise).then((value) => { stopTimer(id); resolve(value); }, () => { stopTimer(id); resolve(fallback); });
    });
  }
  // Antes de montar la app. Devuelve 'open' (seguir con el arranque) o 'stay' (se queda la pantalla).
  async function gate(userId, { onHandoff = () => {} } = {}) {
    const mark = readMark();
    const peek = await findOtherSessions({ getClient, deviceId: getDeviceId(), kind });
    const others = peek.ok ? peek.others : [];

    if (mark && !mark.resume && others.length) {
      screens.paused({ saved: mark.saved, onBack: () => { writeMark({ saved: mark.saved, resume: true }); reload(); } });
      return 'stay';
    }

    async function finish(allowed = () => true) {
      // Esta pagina tenia datos viejos de cuando se pauso: se baja lo de la nube (lo sin subir queda en copias).
      // Con tope: si la nube no contesta se abre igual (la marca queda para intentarlo otra vez) y una descarga
      // tardia ya no puede cambiar nada.
      if (mark) {
        let expired = false;
        const done = await within((async () => yieldCloud(userId, { canApply: () => !expired && allowed() }))(),
          yieldLimitMs, false, () => { expired = true; });
        if (done === true) clearMark();
      }
      return 'open';
    }

    if (!others.length) return finish();

    async function takeOver({ waitMs } = {}) {
      try { onHandoff(); } catch { /* el aviso nunca frena el traspaso */ }
      screens.waiting();
      let expired = false;
      const steps = (async () => {
        // Primero la nota de "estoy aqui", para que la otra sesion me vea al recargarse en pausa.
        await announce({ getClient, deviceId: getDeviceId(), label: getLabel(), kind });
        if (expired) return 'open';
        const asked = await requestTakeover({ getClient, deviceId: getDeviceId(), label: getLabel(), kind });
        if (asked && !expired) {
          const result = await waitForTakeoverAck({ getClient, deviceId: getDeviceId(), kind, sleep, now,
            ...(waitMs ? { limitMs: waitMs } : {}) });
          // Nadie confirmo: esas notas eran de paginas que ya no estan. Se borran para que no enganen despues.
          if (result === 'timeout' && !expired) await dropOld({ getClient, instances: others.map(row => row.instance) });
        }
        if (expired) return 'open';
        return finish(() => !expired);
      })();
      // Tope total: si algun paso se cuelga, se abre igual. Lo que llegue tarde ya no hace nada.
      return within(steps, takeoverLimitMs, 'open', () => { expired = true; });
    }

    if (mark && mark.resume) return takeOver();

    // Todas las notas son viejas: no hay nadie vivo a quien avisar. Sin pregunta falsa.
    if (Math.min(...others.map(row => row.ageSeconds)) > STALE_NOTE_SECONDS) return takeOver({ waitMs: STALE_WAIT_MS });

    const otherKind = others.some(row => row.kind === 'web') ? 'web' : 'extension';
    const detail = describeOtherSession(others, otherKind);
    return new Promise((resolve) => {
      let busy = false;
      const here = () => { if (busy) return; busy = true; resolve(takeOver()); };
      const cancel = () => {
        screens.prompt({ otherKind, onHere: here, cancelled: true });
        if (kind === 'extension') closeWindow();
      };
      screens.prompt({ otherKind, onHere: here, onCancel: cancel, detail });
    });
  }

  // Ya con la app abierta: mira si alguien pidio el traspaso. `onBeforePause` apaga lo de la extension.
  // Con `userId`, ademas escucha el aviso de Realtime: solo adelanta la revision (poke); el pedido
  // real se sigue leyendo de la nube, y la revision cada 5 s queda como respaldo si Realtime falla.
  function watch({ startedAt, onBeforePause = () => {}, userId = null }) {
    let nudge = null;
    const watcher = createTakeoverWatcher({
      getClient, deviceId: getDeviceId(), kind, startedAt, now,
      ...(setTimer ? { setTimer, clearTimer } : {}),
      onTakeover: ({ late }) => { if (nudge) nudge.stop(); void pause({ late, onBeforePause }); },
    });
    if (userId) nudge = createTakeoverNudge({ getClient, userId, onNudge: () => watcher.poke() });
    watcher.start();
    if (nudge) {
      nudge.start();
      try { if (typeof window !== 'undefined') window.addEventListener('pagehide', () => nudge.stop(), { once: true }); } catch { /* nada */ }
    }
    return { start: watcher.start, isRunning: watcher.isRunning, poke: watcher.poke,
      stop() { watcher.stop(); if (nudge) nudge.stop(); } };
  }

  async function pause({ late, onBeforePause }) {
    try { onBeforePause(); } catch { /* seguir pausando aunque falle */ }
    let saved = false;
    try {
      // Pedido viejo (la pagina estuvo dormida): no se sube nada, solo se pausa.
      const result = await settle({ push: !late });
      saved = result.saved === true;
      if (!late && saved) await ackTakeover({ getClient });
    } catch { saved = false; }
    // Borrar la nota ANTES de recargar: al recargarse la pagina el mensaje de salida casi nunca llega.
    try { await Promise.race([Promise.resolve(leaveNote()).catch(() => {}), sleep(2500)]); } catch { /* seguir */ }
    writeMark({ saved, resume: false });
    reload();
  }

  return { gate, watch, pause };
}

let singleton = null;
function instance(getClient) { return singleton || (singleton = createSessionSwitch({ getClient })); }

export function resolveSessionGate({ getClient, userId, onHandoff }) { return instance(getClient).gate(userId, { onHandoff }); }
export function startSessionPause({ getClient, startedAt, onBeforePause, userId }) { return instance(getClient).watch({ startedAt, onBeforePause, userId }); }
