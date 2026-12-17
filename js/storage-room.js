// ¿Hay espacio antes de importar? Si no, se avisa y NO se toca nada.
//
// Dos medidas, porque el navegador guarda en dos lugares:
// - localStorage (tope de ~5 MB): se prueba escribiendo de verdad una clave temporal del tamaño que
//   haría falta y borrándola enseguida.
// - IndexedDB / disco: navigator.storage.estimate() dice cuánto queda (si el navegador no lo sabe
//   decir, se intenta como siempre: lo que no se puede medir no bloquea).
// Las cuentas son una estimación con margen; el guardado real sigue siendo todo o nada.

const PROBE_KEY = 'propio_space_probe';
const LOCAL_MARGIN = 64 * 1024; // lo que pueden crecer state y ajustes con un importe
const DISK_MARGIN = 1024 * 1024;
const CALL_BYTES = 700; // una llamada guardada: ~0.5 KB de JSON más su registro

function jsonLength(value) {
  try { return JSON.stringify(value)?.length ?? 0; } catch { return 0; }
}

function isQuotaError(error) {
  return error?.name === 'QuotaExceededError' || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || error?.code === 22 || error?.code === 1014;
}

// Solo dice «no» ante un error de cuota; cualquier otro fallo se deja pasar al guardado normal.
function localStorageHas(storage, chars) {
  try {
    storage.setItem(PROBE_KEY, 'x'.repeat(Math.ceil(chars)));
  } catch (error) {
    return !isQuotaError(error);
  } finally {
    try { storage.removeItem(PROBE_KEY); } catch { /* nada */ }
  }
  return true;
}

async function diskHas(nav, bytes) {
  try {
    if (typeof nav?.storage?.estimate !== 'function') return true;
    const { quota, usage } = await nav.storage.estimate();
    if (!Number.isFinite(quota) || !Number.isFinite(usage) || quota <= 0) return true;
    return quota - usage >= bytes;
  } catch {
    return true;
  }
}

export async function roomFor({ localBytes = 0, diskBytes = 0 } = {}, { storage = globalThis.localStorage, nav = globalThis.navigator } = {}) {
  if (localBytes > 0 && storage && !localStorageHas(storage, localBytes)) return false;
  if (diskBytes > 0 && !(await diskHas(nav, diskBytes))) return false;
  return true;
}

// Importar llamadas sueltas (CSV de Mochi): solo entran llamadas nuevas.
export function callsRoomNeeds(rows, { callsInLocalStorage = false } = {}) {
  const bytes = jsonLength(rows);
  return callsInLocalStorage
    ? { localBytes: bytes + LOCAL_MARGIN, diskBytes: 0 }
    : { localBytes: LOCAL_MARGIN, diskBytes: bytes * 2 + DISK_MARGIN };
}

// Reemplazar todo con un respaldo: entra el paquete nuevo y se guarda una copia de lo de ahora.
export function replaceRoomNeeds(incoming, current, { callsInLocalStorage = false } = {}) {
  const incomingCalls = jsonLength(incoming?.calls);
  const incomingSmall = jsonLength(incoming?.state) + jsonLength(incoming?.settings);
  const currentSmall = jsonLength(current?.state) + jsonLength(current?.settings);
  const currentCalls = (Array.isArray(current?.calls) ? current.calls.length : 0) * CALL_BYTES;
  const growth = Math.max(0, incomingSmall - currentSmall) + LOCAL_MARGIN;
  if (callsInLocalStorage) return { localBytes: growth + Math.max(0, incomingCalls - currentCalls), diskBytes: 0 };
  return { localBytes: growth, diskBytes: (incomingCalls + currentCalls + incomingSmall + currentSmall) * 1.5 + DISK_MARGIN };
}

export const hasRoomForCalls = (rows, options, env) => roomFor(callsRoomNeeds(rows, options), env);
export const hasRoomToReplace = (incoming, current, options, env) => roomFor(replaceRoomNeeds(incoming, current, options), env);
