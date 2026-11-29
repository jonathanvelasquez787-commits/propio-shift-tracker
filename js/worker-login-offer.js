// Despues de entrar con Google en la app de la extension: si la extension ya esta vinculada y el worker
// no tiene sesion propia, abre UNA vez la ventana de Google del worker. Si algo falla o se cancela, no pasa
// nada: queda el boton "Conectar sesion del worker" del cuadro de la extension. Nunca lanza errores.
const NEEDS_SESSION = new Set(['none', 'expired']);

// ¿Hace falta el segundo inicio de sesion? Solo si la extension esta vinculada y el worker no tiene sesion.
export async function workerSessionNeeded(chromeApi = globalThis.chrome) {
  const send = chromeApi?.runtime?.sendMessage;
  if (typeof send !== 'function') return { needed: false, reason: 'no-extension' };
  try {
    const state = await send.call(chromeApi.runtime, { kind: 'status' });
    if (!state || state.ok === false) return { needed: false, reason: 'no-status' };
    if (!state.paired) return { needed: false, reason: 'not-paired' };
    const ws = state.workerSession && typeof state.workerSession === 'object' ? state.workerSession.state : 'none';
    return NEEDS_SESSION.has(ws) ? { needed: true } : { needed: false, reason: 'already-connected' };
  } catch {
    return { needed: false, reason: 'error' };
  }
}

// onOffer se llama justo antes de abrir la ventana del worker (para encender el "paso 2" en pantalla).
export async function offerWorkerSessionAfterLogin(chromeApi = globalThis.chrome, onOffer = null) {
  const check = await workerSessionNeeded(chromeApi);
  if (!check.needed) return { offered: false, reason: check.reason };
  try {
    if (typeof onOffer === 'function') { try { onOffer(); } catch { /* solo es visual */ } }
    const result = await chromeApi.runtime.sendMessage({ kind: 'worker-session-signin' });
    return result?.ok ? { offered: true, connected: true } : { offered: true, connected: false, reason: result?.reason || 'failed' };
  } catch {
    return { offered: false, reason: 'error' };
  }
}
