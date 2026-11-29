// Despues de entrar con Google en la app de la extension: si la extension ya esta vinculada y el worker
// no tiene sesion propia, abre UNA vez la ventana de Google del worker. Si algo falla o se cancela, no pasa
// nada: queda el boton "Conectar sesion del worker" del cuadro de la extension. Nunca lanza errores.
const NEEDS_SESSION = new Set(['none', 'expired']);

export async function offerWorkerSessionAfterLogin(chromeApi = globalThis.chrome) {
  const send = chromeApi?.runtime?.sendMessage;
  if (typeof send !== 'function') return { offered: false, reason: 'no-extension' };
  try {
    const state = await send.call(chromeApi.runtime, { kind: 'status' });
    if (!state || state.ok === false) return { offered: false, reason: 'no-status' };
    if (!state.paired) return { offered: false, reason: 'not-paired' };
    const ws = state.workerSession && typeof state.workerSession === 'object' ? state.workerSession.state : 'none';
    if (!NEEDS_SESSION.has(ws)) return { offered: false, reason: 'already-connected' };
    const result = await send.call(chromeApi.runtime, { kind: 'worker-session-signin' });
    return result?.ok ? { offered: true, connected: true } : { offered: true, connected: false, reason: result?.reason || 'failed' };
  } catch {
    return { offered: false, reason: 'error' };
  }
}
