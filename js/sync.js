import { ui, translateText, translateMarkup, displayLocale } from './i18n.js';
// Sincronización localStorage <-> Supabase.
//
// Premisa: la app NO se toca. Sigue guardando en localStorage en cada acción,
// así que sigue funcionando sin internet. Esta capa se limita a:
//   1. hidratar localStorage desde la nube ANTES de que la app arranque, y
//   2. subir estado/ajustes y solo los cambios de llamadas cuando deja de haber
//      actividad por unos segundos.
//
// La app sigue usando snapshots locales para mantener el modo sin conexión. En
// la nube las llamadas se normalizan y se envían como altas, cambios y bajas.

import { getSupabase } from './supabase-client.js';
import { applySavedColors } from './appearance-colors.js';
import { DATA_SCHEMA_VERSION, SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { normalizeLanguage, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from './language-preference.js';
import { activeCallStore, callStoreBroken } from './call-store.js';
import { activeEventStore, eventStoreBroken, slimStateObject, stateWithEvents, splitIntoMonths, joinMonths, mergeInlineIntoMonths } from './event-store.js';
import { activeRecoveryStore, countsOf } from './recovery-store.js';

export const APP_KEYS = {
  state: 'propio_shift_tracker_state_es_v4',
  calls: 'propio_shift_tracker_calls_es_v4',
  settings: 'propio_shift_tracker_settings_es_v1',
};
const META_KEY = 'propio_sync_meta_v1';
export const RECOVERY_KEY = 'propio_recovery_copies_v1';
const DEBOUNCE_MS = 250;
const MAX_WAIT_MS = 1500; // Bound continuous editing without uploading each keystroke.

let hydrating = false;
let pushTimer = null;
let maxWaitTimer = null;
let retryTimer = null;
let retryAttempts = 0;
let pushing = false;
let listeners = [];
let localPersistenceFailure = null;
const LOCAL_FAILURE_KEY = Symbol.for('propio.localPersistenceFailure');

export function getLocalPersistenceFailure() {
  return typeof window === 'undefined' ? localPersistenceFailure : window[LOCAL_FAILURE_KEY] ?? null;
}

export function reportLocalPersistenceFailure(reason) {
  localPersistenceFailure = reason;
  // Boot and app are separate bundles; share the warning through the document's window.
  if (typeof window !== 'undefined') {
    window[LOCAL_FAILURE_KEY] = reason;
    if (typeof window.dispatchEvent === 'function') window.dispatchEvent(new CustomEvent('propio-local-persistence'));
  }
  emit('local-persistence', { reason });
}
let syncPaused = false;
// Pausa temporal de la subida mientras corre una importación larga (CSV). Boot y app son bundles separados: el
// contador vive en window. Al soltar, si quedó algo sin subir, se sube UNA sola vez. Pasados 10 min se ignora (red de seguridad).
const HOLD_KEY = Symbol.for('propio.syncHold');
const HOLD_MAX_MS = 600000;
function syncHeld() {
  const hold = typeof window === 'undefined' ? null : window[HOLD_KEY];
  return Boolean(hold && hold.n > 0 && Date.now() - hold.since < HOLD_MAX_MS);
}
export function holdSync() {
  const hold = window[HOLD_KEY] || (window[HOLD_KEY] = { n: 0, since: 0 });
  if (!hold.n) hold.since = Date.now();
  hold.n++;
}
export function releaseSync() {
  const hold = window[HOLD_KEY];
  if (!hold || !hold.n) return;
  if (--hold.n === 0) window.dispatchEvent(new CustomEvent('propio-sync-release'));
}
let cloudCallHashes = new Map();
let cloudCallOwner = null;
let cloudCallRevision = null;
// Qué lista de llamadas (almacén + cuántos cambios llevaba) quedó reflejada, completa, en cloudCallHashes tras la última
// subida buena. Sirve para no releer ni comparar las ~78,000 llamadas cuando solo cambió un ajuste. Cualquier bajada de la
// nube, cambio de cuenta o subida a medias deja de coincidir (otro Map, otra revisión) y se vuelve a comparar todo.
let callsAtCloud = null;
// Turnos y pausas por mes (tabla event_months): lo último que se vio en la nube (mes -> huella) y si la nube
// los soporta. null = aún no se sabe y se sube como siempre (state completo); true/false lo dice la nube al bajar.
let cloudMonthHashes = new Map();
let cloudMonthsSupported = null;
const monthStable = new Map(); // mes -> { json, stable }: no se vuelve a calcular la huella de un mes que no cambió
let authenticatedUserId;
let syncEpoch = 0;

function canSync(userId) {
  return authenticatedUserId === undefined || Boolean(cachedToken && authenticatedUserId === userId);
}

function sameSyncContext(userId, epoch, base) {
  const meta = readMeta();
  return syncEpoch === epoch && meta.userId === userId && meta.lastSyncedUpdatedAt === base && canSync(userId);
}

function hasCallBaseline(meta) {
  return cloudCallOwner === meta.userId && cloudCallRevision === meta.lastSyncedUpdatedAt;
}

export function activeAppKeys() {
  return APP_KEYS;
}

// Retira el namespace de pruebas anterior sin modificar snapshots reales.
export function retireLegacyQaStorage() {
  let cleaned = true;
  for (const key of ['propio_qa_session_v1', 'propio_qa_state_v1', 'propio_qa_calls_v1', 'propio_qa_settings_v1']) {
    try {
      if (window.localStorage.getItem(key) !== null) window.localStorage.removeItem(key);
    } catch { cleaned = false; }
  }
  return cleaned;
}

function restoreRawKey(key, value) {
  if (value === null || value === undefined) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, value);
}

// ---------------------------------------------------------------------------
// Metadata local de sincronización
// ---------------------------------------------------------------------------

export function readMeta() {
  try {
    const raw = window.localStorage.getItem(META_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return emptyMeta();
    return { ...emptyMeta(), ...parsed };
  } catch {
    return emptyMeta();
  }
}

function emptyMeta() {
  return {
    userId: null,
    // updated_at que devolvió la nube la última vez que este dispositivo
    // sincronizó. Es la base contra la que se detecta "alguien más escribió".
    lastSyncedUpdatedAt: null,
    // Hay cambios locales sin subir.
    dirty: false,
    deviceId: null,
    lastPushAt: null,
    lastLocalSaveAt: null,
  };
}

function writeMeta(patch, { required = false } = {}) {
  const next = { ...readMeta(), ...patch };
  try {
    window.localStorage.setItem(META_KEY, JSON.stringify(next));
  } catch (error) {
    if (required) throw error;
    /* cuota llena: la app ya avisa por su cuenta */
  }
  return next;
}

export function deviceId() {
  const meta = readMeta();
  if (meta.deviceId) return meta.deviceId;
  const id = `dev_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  writeMeta({ deviceId: id });
  return id;
}

export function deviceLabel() {
  const ua = navigator.userAgent || '';
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  let os = 'Dispositivo';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iPhone/iPad';
  else if (/Mac OS X/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';
  return `${os}${mobile ? translateText(' (móvil)') : ''}`;
}

// ---------------------------------------------------------------------------
// Snapshot local
// ---------------------------------------------------------------------------

function parseKey(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

// Protegidas con typeof: algunas pruebas cargan este archivo sin sus imports.
function callStoreNow() { return typeof activeCallStore === 'function' ? activeCallStore() : null; }
function callStoreBrokenNow() { return typeof callStoreBroken === 'function' ? Boolean(callStoreBroken()) : false; }
// Turnos y pausas por mes en IndexedDB (event-store.js): igual que el de llamadas, con typeof.
function eventStoreNow() { return typeof activeEventStore === 'function' ? activeEventStore() : null; }
function eventStoreBrokenNow() { return typeof eventStoreBroken === 'function' ? Boolean(eventStoreBroken()) : false; }
// Las herramientas de meses vienen de event-store.js; algunas pruebas cargan este archivo sin ellas (typeof, como arriba).
function monthTools() {
  return typeof splitIntoMonths === 'function' && typeof joinMonths === 'function'
    && typeof mergeInlineIntoMonths === 'function' && typeof slimStateObject === 'function'
    ? { splitIntoMonths, joinMonths, mergeInlineIntoMonths, slimStateObject } : null;
}

export function readLocalSnapshot({ skipCalls = false } = {}) {
  // Con el almacén de llamadas dañado jamás se devuelve «cero llamadas»: se subiría como borrado a la nube.
  if (callStoreBrokenNow()) throw new Error('CALL_STORE_UNAVAILABLE');
  // Lo mismo con los turnos y pausas: jamás «cero eventos».
  if (eventStoreBrokenNow()) throw new Error('EVENT_STORE_UNAVAILABLE');
  const store = callStoreNow();
  const events = eventStoreNow();
  const storedState = parseKey(APP_KEYS.state, {});
  // Otra pestaña guardó turnos más nuevos que los que esta tiene en memoria: no se sube una historia vieja encima.
  if (events && typeof events.isBehind === 'function' && events.isBehind(storedState?.eventStore)) throw new Error('EVENT_STORE_STALE');
  return {
    // La nube sigue viendo el state completo: con el almacén, los turnos y pausas se le vuelven a poner.
    state: events ? stateWithEvents(storedState, events) : storedState,
    calls: skipCalls ? null : (store ? store.snapshotCalls() : parseKey(APP_KEYS.calls, [])),
    settings: parseKey(APP_KEYS.settings, {}),
  };
}

// Lo que se sube a la nube. Si la nube soporta los meses: el state va SIN turnos ni pausas y los turnos van aparte, un
// registro por mes, tal como están guardados (sin leer su JSON). Si no: lo de siempre, el state completo.
// reuseCallsAt: si el almacén sigue en ese número de cambios, las llamadas NO se leen (calls: null): ya están reflejadas en
// cloudCallHashes. callsSeq/callsStore dicen de qué lista son las llamadas (null si no hay almacén con contador).
function readSyncSnapshot({ reuseCallsAt = null } = {}) {
  const tools = monthTools();
  const callStore = callStoreNow();
  const callsSeq = callStore && typeof callStore.changeCount === 'function' ? callStore.changeCount() : null;
  const skipCalls = reuseCallsAt !== null && callsSeq !== null && reuseCallsAt === callsSeq;
  const tail = { callsSeq, callsStore: callsSeq === null ? null : callStore };
  if (cloudMonthsSupported !== true || !tools) return { ...readLocalSnapshot({ skipCalls }), months: null, ...tail };
  if (callStoreBrokenNow()) throw new Error('CALL_STORE_UNAVAILABLE');
  if (eventStoreBrokenNow()) throw new Error('EVENT_STORE_UNAVAILABLE');
  const store = callStoreNow();
  const events = eventStoreNow();
  const storedState = parseKey(APP_KEYS.state, {});
  if (events && typeof events.isBehind === 'function' && events.isBehind(storedState?.eventStore)) throw new Error('EVENT_STORE_STALE');
  const months = events && typeof events.monthEntries === 'function'
    ? events.monthEntries()
    : tools.splitIntoMonths(storedState?.events, storedState?.pauseHistory).map(item => [item.month, JSON.stringify(item)]);
  return {
    state: tools.slimStateObject(storedState, null),
    calls: skipCalls ? null : (store ? store.snapshotCalls() : parseKey(APP_KEYS.calls, [])),
    settings: parseKey(APP_KEYS.settings, {}),
    months,
    ...tail,
  };
}

// Todo menos las llamadas: state, ajustes y meses.
function sameSyncParts(a, b) {
  if (!a.months !== !b.months) return false;
  if (!sameSnapshot({ state: a.state, settings: a.settings }, { state: b.state, settings: b.settings })) return false;
  if (!a.months) return true;
  if (a.months.length !== b.months.length) return false;
  return a.months.every((entry, i) => entry[0] === b.months[i][0] && entry[1] === b.months[i][1]);
}

function sameSyncSnapshot(a, b) {
  if (!sameSyncParts(a, b)) return false;
  // Misma lista en memoria (o ninguna leída): no hay nada que comparar.
  return a.calls === b.calls || sameSnapshot({ calls: a.calls }, { calls: b.calls });
}

// Private local copies are shown only to their owner after sign-in. If there
// is no room for a backup, never destroy the source to make room for it.
//
// Las copias viven en IndexedDB (recovery-store.js, sin tope de tamaño): ahí las funciones devuelven
// una promesa y listRecoveryCopies da solo las cabeceras (id, fecha, motivo, conteos); el paquete
// completo se pide con getRecoveryCopy. Sin IndexedDB todo sigue en localStorage y es síncrono.
// Quien llama usa `await`, que sirve con las dos formas.
// Protegida con typeof: algunas pruebas cargan este archivo sin sus imports.
function recoveryStoreNow() { return typeof activeRecoveryStore === 'function' ? activeRecoveryStore() : null; }
const isPromise = value => Boolean(value) && typeof value.then === 'function';

function recoveryCopies() {
  const value = parseKey(RECOVERY_KEY, []);
  return (Array.isArray(value) ? value : []).filter(copy => copy?.userId && copy?.snapshot);
}

function noRoomForCopy(cause) {
  const error = new Error(translateText('No hay espacio para conservar la copia anterior. Exporta tu JSON antes de reemplazar datos o cambiar de cuenta.'));
  error.cause = cause;
  return error;
}

function hashText(text) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// Huella del paquete: dos copias iguales dan la misma. Sirve para no cargar copias pesadas al comparar.
function snapshotFingerprint(snapshot) {
  try {
    return hashText(`${stableJson((snapshot && snapshot.state) ?? {})}|${stableJson(canonicalCalls((snapshot && snapshot.calls) ?? []))}|${stableJson((snapshot && snapshot.settings) ?? {})}`);
  } catch {
    return null;
  }
}

function preserveInStore(store, userId, snapshot, reason, meta) {
  // Lo que depende de ESTE momento se congela antes de esperar nada: si la app cambia mientras se escribe, la copia no cambia.
  const json = JSON.stringify(snapshot);
  const fingerprint = snapshotFingerprint(snapshot);
  const copy = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, userId,
    createdAt: new Date().toISOString(), reason, meta: { ...meta, userId } };
  return (async () => {
    try {
      for (const head of await store.heads(userId)) {
        if (head.reason !== reason || !fingerprint || head.fingerprint !== fingerprint) continue;
        const stored = await store.get(head.id);
        if (stored && sameSnapshot(stored.snapshot, snapshot)) return head.id;
      }
      await store.put({ ...copy, counts: countsOf(snapshot), fingerprint, json });
      return copy.id;
    } catch (cause) {
      throw noRoomForCopy(cause);
    }
  })();
}

export function preserveRecoveryCopy(userId, snapshot = readLocalSnapshot(), reason = 'conflict-local', meta = readMeta()) {
  if (!userId) throw new Error('RECOVERY_OWNER_REQUIRED');
  const store = recoveryStoreNow();
  if (store) return preserveInStore(store, userId, snapshot, reason, meta);
  const copies = recoveryCopies();
  const duplicate = copies.find(copy => copy.userId === userId && copy.reason === reason && sameSnapshot(copy.snapshot, snapshot));
  if (duplicate) return duplicate.id;
  const copy = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, userId,
    createdAt: new Date().toISOString(), reason, snapshot, meta: { ...meta, userId } };
  try { window.localStorage.setItem(RECOVERY_KEY, JSON.stringify([...copies, copy])); }
  catch (cause) { throw noRoomForCopy(cause); }
  return copy.id;
}

// Guarda lo que hay ahora antes de reemplazarlo. Con el almacén grande devuelve una promesa que además
// vuelve a copiar si algo cambió mientras se escribía; sin él todo es síncrono y no devuelve nada.
function keepLocalBeforeReplace(userId, reason, meta) {
  const first = readLocalSnapshot();
  const kept = preserveRecoveryCopy(userId, first, reason, meta);
  if (!isPromise(kept)) return undefined;
  return kept.then(async () => {
    let saved = first;
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = readLocalSnapshot();
      if (sameSnapshot(now, saved)) return;
      await preserveRecoveryCopy(userId, now, reason, meta);
      saved = now;
    }
  });
}

// Cabeceras (id, createdAt, reason, meta, counts) de las copias de una cuenta, de la más vieja a la más nueva.
// En localStorage son las copias completas.
export function listRecoveryCopies(userId) {
  if (authenticatedUserId !== undefined && authenticatedUserId !== userId) return [];
  const store = recoveryStoreNow();
  if (store) return store.heads(userId);
  return recoveryCopies().filter(copy => copy.userId === userId);
}

// La copia completa, con su `snapshot`.
export function getRecoveryCopy(id, userId) {
  if (authenticatedUserId !== undefined && authenticatedUserId !== userId) return null;
  const store = recoveryStoreNow();
  if (store) return store.get(id).then(copy => (copy && copy.userId === userId ? copy : null));
  return recoveryCopies().find(copy => copy.id === id && copy.userId === userId) || null;
}

// Texto corto de lo que trae una copia (llamadas y acciones), con cabecera o con copia completa.
export function describeRecoveryCopy(copy) {
  const counts = copy?.counts || countsOf(copy?.snapshot);
  return describeCounts(counts.calls, counts.events);
}

export function forgetRecoveryCopies(userId) {
  const store = recoveryStoreNow();
  if (store) return store.forget(userId);
  window.localStorage.setItem(RECOVERY_KEY, JSON.stringify(recoveryCopies().filter(copy => copy.userId !== userId)));
}

function retagRecoveryCopies(userId, from, to) {
  const store = recoveryStoreNow();
  if (store) return store.retag(userId, from, to);
  window.localStorage.setItem(RECOVERY_KEY, JSON.stringify(recoveryCopies().map(copy =>
    copy.userId === userId && copy.reason === from ? { ...copy, reason: to } : copy)));
}

async function restoreFromStore(id, userId) {
  const copy = await getRecoveryCopy(id, userId);
  if (!copy || readMeta().userId !== userId) throw new Error('RECOVERY_NOT_AVAILABLE');
  await preserveRecoveryCopy(userId, readLocalSnapshot(), 'before-restore');
  const before = window.localStorage.getItem(META_KEY);
  writeMeta({ dirty: true }, { required: true });
  try { await writeLocalSnapshot(copy.snapshot); }
  catch (error) { restoreRawKey(META_KEY, before); throw error; }
}

export function restoreRecoveryCopy(id, userId) {
  if (recoveryStoreNow()) return restoreFromStore(id, userId);
  const copy = listRecoveryCopies(userId).find(item => item.id === id);
  if (!copy || readMeta().userId !== userId) throw new Error('RECOVERY_NOT_AVAILABLE');
  preserveRecoveryCopy(userId, readLocalSnapshot(), 'before-restore');
  const before = window.localStorage.getItem(META_KEY);
  writeMeta({ dirty: true }, { required: true });
  let written;
  try { written = writeLocalSnapshot(copy.snapshot); }
  catch (error) { restoreRawKey(META_KEY, before); throw error; }
  // Con el almacén grande la escritura es asíncrona: quien llama debe esperar la promesa.
  if (written && typeof written.then === 'function') return written.catch((error) => { restoreRawKey(META_KEY, before); throw error; });
}

// JSONB's text encoding adds a space after structural commas and colons.
// Count UTF-8 and those spaces so client admission agrees with SQL limits.
export function jsonbBytes(value) {
  const text = JSON.stringify(value);
  let quoted = false, escaped = false, spaces = 0;
  for (const char of text) {
    if (escaped) { escaped = false; continue; }
    if (quoted && char === '\\') { escaped = true; continue; }
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === ',' || char === ':')) spaces++;
  }
  return encodeURIComponent(text).replace(/%[0-9A-F]{2}|./g, 'x').length + spaces;
}

export function settingsWithinBudget(settings) { return jsonbBytes(settings) <= 1048576; }

// Tras importar, preparar la subida de ~187,000 llamadas son dos recorridos seguidos (la huella de cada una con stableJson
// y su tamaño con jsonbBytes) y congelaban la pantalla ≈3.5 s. Hacen EXACTAMENTE las mismas cuentas (mismas huellas, mismos
// lotes, mismo orden), pero cada ≈50 ms sueltan el hilo. Nunca sueltan antes de 1,024 elementos: una subida chica termina
// de una vez, SIN promesas, como siempre. callDelta (abajo) sigue síncrono para flushOnExit, que no puede esperar.
const SLICE_MS = 50, SLICE_MIN_ITEMS = 1024;
function makeSlicer() {
  let n = 0, since = Date.now();
  return {
    due: () => ++n >= SLICE_MIN_ITEMS && n % 128 === 0 && !(typeof document !== 'undefined' && document.hidden) && Date.now() - since >= SLICE_MS,
    // scheduler.yield, o un mensaje de MessageChannel (no se frena en pestañas en segundo plano como setTimeout); sin ninguno, sigue de corrido.
    rest: () => (typeof scheduler !== 'undefined' && scheduler.yield ? scheduler.yield() : typeof MessageChannel === 'function'
      ? new Promise(resolve => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); resolve(); }; port2.postMessage(0); })
      : Promise.resolve()).then(() => { n = 0; since = Date.now(); }),
  };
}

// Corre una cuenta escrita como generador (cada `yield` es un respiro). Sin respiros devuelve el resultado directo; con ellos, una promesa.
function runSlices(steps, slicer) {
  const step = steps.next();
  return step.done ? step.value : slicer.rest().then(() => runSlices(steps, slicer));
}

function* callBatchSteps(upserts, deletes, slicer) {
  const batches = []; let batch = { upserts: [], deletes: [] }, bytes = 2;
  for (const call of upserts) {
    const size = jsonbBytes(call) + 2;
    if (size > 4 * 1024 * 1024) throw new Error('CALL_TOO_LARGE');
    if (bytes + size > 4 * 1024 * 1024) { batches.push(batch); batch = { upserts: [], deletes: [] }; bytes = 2; }
    batch.upserts.push(call); bytes += size;
    if (slicer.due()) yield;
  }
  for (const id of deletes) {
    const size = jsonbBytes(id) + 2;
    if (bytes + size > 4 * 1024 * 1024) { batches.push(batch); batch = { upserts: [], deletes: [] }; bytes = 2; }
    batch.deletes.push(id); bytes += size;
    if (slicer.due()) yield;
  }
  if (batch.upserts.length || batch.deletes.length || !batches.length) batches.push(batch);
  return batches;
}

export function localHasData() {
  if (callStoreBrokenNow()) throw new Error('CALL_STORE_UNAVAILABLE');
  if (eventStoreBrokenNow()) throw new Error('EVENT_STORE_UNAVAILABLE');
  const store = callStoreNow();
  // Solo importa si hay algo guardado: el state se lee tal cual está en localStorage (sin sus turnos).
  const snap = { state: parseKey(APP_KEYS.state, {}), calls: store ? [] : parseKey(APP_KEYS.calls, []), settings: parseKey(APP_KEYS.settings, {}) };
  const hasCalls = store ? store.count() > 0 : Array.isArray(snap.calls) && snap.calls.length > 0;
  const hasState = snap.state && Object.keys(snap.state).length > 0;
  const hasSettings = snap.settings && Object.keys(snap.settings).length > 0;
  return Boolean(hasCalls || hasState || hasSettings);
}

function describeCounts(calls, events) {
  const parts = [ui`${calls} llamada${calls === 1 ? '' : 's'}`];
  if (events) parts.push(events === 1 ? ui`${events} acción registrada` : ui`${events} acciones registradas`);
  return parts.join(' · ');
}

export function describeSnapshot(snap) {
  const calls = Array.isArray(snap && snap.calls) ? snap.calls.length : 0;
  const events = Array.isArray(snap && snap.state && snap.state.events)
    ? snap.state.events.length
    : 0;
  return describeCounts(calls, events);
}

// Postgres guarda jsonb con las claves reordenadas, así que un JSON.stringify
// directo nunca coincide con el del navegador aunque el dato sea el mismo.
function stableJson(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        acc[key] = sortKeys(value[key]);
        return acc;
      }, Object.create(null));
  }
  return value;
}

export function sameSnapshot(a, b) {
  try {
    return (
      stableJson((a && a.state) ?? {}) === stableJson((b && b.state) ?? {}) &&
      stableJson(canonicalCalls((a && a.calls) ?? [])) === stableJson(canonicalCalls((b && b.calls) ?? [])) &&
      stableJson((a && a.settings) ?? {}) === stableJson((b && b.settings) ?? {})
    );
  } catch {
    return false;
  }
}

function canonicalCalls(calls) {
  if (!Array.isArray(calls)) return calls;
  const ids = new Set();
  for (const call of calls) {
    if (!call || call.id === undefined || call.id === null || ids.has(String(call.id))) return calls;
    ids.add(String(call.id));
  }
  // Normalized cloud rows arrive by call_id; only this record collection is unordered.
  return [...calls].sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
}

// Escribe sin marcar "sucio": lo usa la hidratación desde la nube, que por
// definición ya está sincronizada.
export function writeLocalSnapshot(snapshot) {
  const events = eventStoreNow();
  if (events) return writeLocalSnapshotWithEvents(snapshot, events);
  const store = callStoreNow();
  // Con el almacén grande devuelve una promesa (las llamadas se escriben en IndexedDB); si no, es síncrona como siempre.
  return store ? writeLocalSnapshotWithStore(snapshot, store) : writeLocalSnapshotLegacy(snapshot);
}

// Con los turnos y pausas en IndexedDB: primero ellos (un solo paso atómico), después el state SIN ellos y con el
// marcador nuevo, y al final las llamadas como siempre. Si algo falla, lo anterior se restaura.
async function writeLocalSnapshotWithEvents(snapshot, events) {
  const state = snapshot.state && typeof snapshot.state === 'object' && !Array.isArray(snapshot.state) ? snapshot.state : {};
  const before = events.snapshot();
  try {
    await events.replaceAll({ events: state.events, pauseHistory: state.pauseHistory }, { writeMarker: () => {} });
  } catch (err) {
    const error = new Error(translateText('No hay espacio local suficiente para descargar tus datos de la nube.'));
    error.cause = err;
    throw error;
  }
  const next = { ...snapshot, state: slimStateObject(state, { idb: 1, rev: events.rev(), n: events.monthCount() }) };
  try {
    const calls = callStoreNow();
    await (calls ? writeLocalSnapshotWithStore(next, calls) : writeLocalSnapshotLegacy(next));
  } catch (err) {
    try { await events.replaceAll(before, { writeMarker: () => {} }); } catch { /* el marcador atrasado se acepta al abrir */ }
    throw err;
  }
}

async function writeLocalSnapshotWithStore(snapshot, store) {
  const keys = [APP_KEYS.state, APP_KEYS.settings];
  const next = {
    [APP_KEYS.state]: JSON.stringify(snapshot.state ?? {}),
    [APP_KEYS.settings]: JSON.stringify(snapshot.settings ?? {}),
  };
  const previous = {};
  keys.forEach((key) => { previous[key] = window.localStorage.getItem(key); });
  // Escribir sin marcar «sucio» solo durante cada escritura, nunca mientras se espera a IndexedDB.
  const quiet = (write) => {
    const was = hydrating;
    hydrating = true;
    try { write(); } finally { hydrating = was; }
  };
  const written = [];
  try {
    quiet(() => { for (const key of keys) { window.localStorage.setItem(key, next[key]); written.push(key); } });
    // Un solo paso atómico: si falla, las llamadas anteriores quedan intactas.
    await store.replaceAll(snapshot.calls ?? [], { writeMarker: (json) => quiet(() => window.localStorage.setItem(APP_KEYS.calls, json)) });
  } catch (err) {
    quiet(() => written.forEach((key) => {
      try {
        if (previous[key] === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, previous[key]);
      } catch {}
    }));
    const error = new Error(translateText('No hay espacio local suficiente para descargar tus datos de la nube.'));
    error.cause = err;
    throw error;
  }
}

function writeLocalSnapshotLegacy(snapshot) {
  const next = {
    [APP_KEYS.state]: JSON.stringify(snapshot.state ?? {}),
    [APP_KEYS.calls]: JSON.stringify(snapshot.calls ?? []),
    [APP_KEYS.settings]: JSON.stringify(snapshot.settings ?? {}),
  };
  const previous = {};
  Object.values(APP_KEYS).forEach((key) => {
    previous[key] = window.localStorage.getItem(key);
  });

  hydrating = true;
  const written = [];
  try {
    Object.entries(next).forEach(([key, value]) => {
      window.localStorage.setItem(key, value);
      written.push(key);
    });
  } catch (err) {
    // No borres claves intactas si el navegador también rechaza su restauración.
    written.forEach((key) => {
      try {
        if (previous[key] === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, previous[key]);
      } catch {}
    });
    const error = new Error(translateText('No hay espacio local suficiente para descargar tus datos de la nube.'));
    error.cause = err;
    throw error;
  } finally {
    hydrating = false;
  }
}

// El tema por defecto de la app es 'auto' (sigue al sistema operativo), así que
// en una computadora configurada en oscuro la app abre oscura aunque el usuario
// nunca haya elegido eso. El producto abre en claro.
//
// Es seguro pisar 'auto' sin preguntar: el único control de tema que existe en
// la interfaz es el switch del sidebar, y ese solo produce 'light' o 'dark'.
// O sea, 'auto' nunca es una elección del usuario — solo es el valor de fábrica.
// Una vez que toque el switch, esta función ya no vuelve a intervenir.
export function applyLightThemeDefault() {
  const settingsKey = activeAppKeys().settings;
  let settings;
  try {
    const raw = window.localStorage.getItem(settingsKey);
    settings = raw ? JSON.parse(raw) : {};
  } catch {
    return;
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {};
  if (settings.theme === 'light' || settings.theme === 'dark') return;

  settings.theme = 'light';
  hydrating = true;
  try {
    window.localStorage.setItem(settingsKey, JSON.stringify(settings));
  } catch {
    /* si no se puede escribir, la app abre en 'auto' — molesto, no roto */
  } finally {
    hydrating = false;
  }
  syncThemeClass();
}

// Abrir rápido (ventanita de la extensión): mientras la app se arma guarda su estado sola
// (normaliza datos). Eso NO son cambios del usuario: si contaran, la ventanita se creería
// "más nueva" que la nube y sus datos viejos pisarían, por ejemplo, un borrado hecho en la web.
export async function withoutDirtyMarking(task) {
  const before = hydrating;
  hydrating = true;
  try { return await task(); } finally { hydrating = before; }
}

// El gate de arranque se dibuja ANTES de que la app corra su applyTheme(), así
// que sin esto se vería navy por medio segundo y después saltaría a claro. Lee
// el mismo settings.theme y pone la clase que la app usaría.
export function syncThemeClass() {
  let theme = 'light';
  let appearance = {};
  try {
    const raw = window.localStorage.getItem(activeAppKeys().settings);
    const parsed = raw ? JSON.parse(raw) : null;
    appearance = parsed || {};
    if (parsed && typeof parsed === 'object' && parsed.theme === 'dark') theme = 'dark';
  } catch {
    /* sin settings legibles, claro */
  }
  const root = document.documentElement;
  root.classList.toggle('theme-dark', theme === 'dark');
  root.classList.toggle('theme-light', theme !== 'dark');
  applySavedColors({ ...appearance, theme }, root);
}

export function applyLoginLanguagePreference() {
  const snapshot = readLocalSnapshot();
  let session;
  try { session = window.sessionStorage; } catch {}
  const pending = readPendingLoginLanguage(session);
  if (pending && snapshot.settings.language !== pending) {
    hydrating = true;
    try {
      window.localStorage.setItem(APP_KEYS.settings, JSON.stringify({ ...snapshot.settings, language: pending }));
    } finally { hydrating = false; }
    snapshot.settings.language = pending;
    writeMeta({ dirty: true });
  }
  saveLanguagePreference(normalizeLanguage(snapshot.settings.language), { storage: window.localStorage });
  if (pending) clearPendingLoginLanguage(session);
}

export function clearLocalAppData() {
  hydrating = true;
  try {
    Object.values(APP_KEYS).forEach((k) => window.localStorage.removeItem(k));
  } finally {
    hydrating = false;
  }
  callStoreNow()?.clear();
  eventStoreNow()?.clear();
}

// ---------------------------------------------------------------------------
// Nube
// ---------------------------------------------------------------------------

export async function fetchCloud(userId) {
  const { data, error } = await getSupabase()
    .from('user_data')
    .select('state, calls, settings, updated_at, device_id, device_label, schema_version')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    cloudCallHashes = new Map();
    cloudMonthHashes = new Map();
    cloudCallOwner = userId;
    cloudCallRevision = new Date(0).toISOString();
    return null;
  }

  const callRows = [];
  const pageSize = 1000;
  for (;;) {
    const { data: page, error: callsError, count } = await getSupabase()
      .from('calls')
      .select('call_id, payload', { count: 'exact' })
      .eq('user_id', userId)
      .order('call_id')
      .range(callRows.length, callRows.length + pageSize - 1);
    if (callsError) {
      // Solo una tabla ausente en la primera página permite el snapshot antiguo.
      if (callRows.length || !['42P01', 'PGRST205'].includes(callsError.code)) throw callsError;
      cloudCallHashes = hashesForCalls(data.calls || []);
      // Una nube de antes de las llamadas por fila tampoco tiene la tabla de meses.
      cloudMonthHashes = new Map();
      cloudMonthsSupported = false;
      cloudCallOwner = userId;
      cloudCallRevision = data.updated_at;
      return data;
    }
    if (!page?.length) {
      if (Number.isFinite(count) && callRows.length < count) throw new Error('Incomplete cloud call history');
      break;
    }
    callRows.push(...page);
    if (Number.isFinite(count) && callRows.length >= count) break;
  }

  // Turnos y pausas por mes: se leen ANTES de confirmar que la fila no cambió, igual que las llamadas.
  let monthRead = null;
  if (monthTools()) {
    const rows = await fetchMonthRows(userId);
    monthRead = rows === null ? { supported: false, payloads: [], hashes: new Map() } : monthPayloadsFrom(rows);
  }

  const { data: latest, error: latestError } = await getSupabase()
    .from('user_data').select('updated_at').eq('user_id', userId).maybeSingle();
  if (latestError) throw latestError;
  if (!latest || latest.updated_at !== data.updated_at) throw new Error('Cloud snapshot changed while loading calls');

  const normalizedCalls = (callRows || []).map((row) => row.payload).filter(Boolean);
  cloudCallHashes = hashesForCalls(normalizedCalls);
  cloudCallOwner = userId;
  cloudCallRevision = data.updated_at;
  const result = { ...data, calls: normalizedCalls };
  if (monthRead) {
    cloudMonthHashes = monthRead.hashes;
    cloudMonthsSupported = monthRead.supported;
    const joined = cloudStateWithMonths(data.state, monthRead);
    if (joined !== data.state) result.state = joined;
    // Lo que hay en la nube, por si entre medio se reinicia el contexto (otra cuenta): adoptCloud lo vuelve a poner.
    Object.defineProperty(result, 'monthSync', { value: { supported: monthRead.supported, hashes: monthRead.hashes }, enumerable: false });
  }
  return result;
}

// Los meses de la nube, de a 12 por pedido (un mes pesa ~50 KB). null = la nube no tiene la tabla (se sigue como antes);
// cualquier otro error se lanza: jamás se baja una historia a medias.
async function fetchMonthRows(userId) {
  const rows = [];
  const pageSize = 12;
  for (;;) {
    const { data: page, error, count } = await getSupabase()
      .from('event_months')
      .select('month, payload', { count: 'exact' })
      .eq('user_id', userId)
      .order('month')
      .range(rows.length, rows.length + pageSize - 1);
    if (error) {
      if (!rows.length && ['42P01', 'PGRST205'].includes(error.code)) return null;
      throw error;
    }
    if (!page?.length) {
      if (Number.isFinite(count) && rows.length < count) throw new Error('Incomplete cloud month history');
      break;
    }
    rows.push(...page);
    if (Number.isFinite(count) && rows.length >= count) break;
  }
  return rows;
}

function monthHash(value) { return hashText(stableJson(value)); }

function monthPayloadsFrom(rows) {
  const payloads = rows
    .filter(row => row && typeof row.month === 'string' && row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload))
    .map(row => ({ ...row.payload, month: row.month }));
  return { supported: true, payloads, hashes: new Map(payloads.map(item => [item.month, monthHash(item)])) };
}

// El state como lo ve la app: sin turnos ni pausas en la nube, se arman con los meses. Si un equipo de versión vieja los
// dejó dentro del state, se unen sin repetir nada (por id). Sin meses en la nube el state queda tal cual llegó.
function cloudStateWithMonths(state, monthRead) {
  const tools = monthTools();
  if (!tools || !monthRead.supported || !monthRead.payloads.length) return state;
  const base = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
  const merged = tools.mergeInlineIntoMonths(monthRead.payloads, { events: base.events, pauseHistory: base.pauseHistory });
  const joined = tools.joinMonths(merged);
  return { ...base, events: joined.events, pauseHistory: joined.pauseHistory };
}

function hashesForCalls(callList) {
  const hashes = new Map();
  (Array.isArray(callList) ? callList : []).forEach((call) => {
    if (call && call.id !== undefined && call.id !== null) hashes.set(String(call.id), stableJson(call));
  });
  return hashes;
}

function callDelta(callList) {
  const current = new Map();
  const upserts = [];
  (Array.isArray(callList) ? callList : []).forEach((call) => {
    if (!call || call.id === undefined || call.id === null) return;
    const id = String(call.id);
    const hash = stableJson(call);
    current.set(id, hash);
    if (cloudCallHashes.get(id) !== hash) upserts.push(call);
  });
  const deletes = [...cloudCallHashes.keys()].filter((id) => !current.has(id));
  return { current, upserts, deletes };
}

// Igual que callDelta (mismas huellas, mismo orden) pero con respiros; compara siempre con la MISMA tabla de la nube.
function* callDeltaSteps(callList, slicer) {
  const cloud = cloudCallHashes, current = new Map(), upserts = [];
  for (const call of Array.isArray(callList) ? callList : []) {
    if (!call || call.id === undefined || call.id === null) continue;
    const id = String(call.id), hash = stableJson(call);
    current.set(id, hash);
    if (cloud.get(id) !== hash) upserts.push(call);
    if (slicer.due()) yield;
  }
  return { current, upserts, deletes: [...cloud.keys()].filter((id) => !current.has(id)) };
}

// Qué meses hay que subir (los que cambiaron frente a lo último visto en la nube) y cuáles de la nube ya no están aquí.
// Solo se borra un mes que ESTE equipo vio en la nube: nunca por no conocerlo.
function monthDelta(entries) {
  const current = new Map();
  const upserts = [];
  for (const [month, json] of entries) {
    let cached = monthStable.get(month);
    if (!cached || cached.json !== json) {
      cached = { json, stable: monthHash(JSON.parse(json)) };
      monthStable.set(month, cached);
    }
    current.set(month, cached.stable);
    if (cloudMonthHashes.get(month) !== cached.stable) upserts.push(JSON.parse(json));
  }
  for (const month of [...monthStable.keys()]) if (!current.has(month)) monthStable.delete(month);
  const deletes = [...cloudMonthHashes.keys()].filter((month) => !current.has(month));
  return { current, upserts, deletes };
}

// Lotes de meses por pedido (≤4 MiB para quedar bajo los 5 MiB del servidor). Un mes más grande que eso es un límite
// de seguridad de un solo pedido, no de historia: el servidor tampoco lo recibiría.
function monthBatches(upserts, deletes) {
  const batches = [];
  let batch = { upserts: [], deletes: [] }, bytes = 2;
  const next = () => { batches.push(batch); batch = { upserts: [], deletes: [] }; bytes = 2; };
  for (const item of upserts) {
    const size = jsonbBytes(item) + 2;
    if (size > 4 * 1024 * 1024) throw new Error('MONTH_TOO_LARGE');
    if (batch.upserts.length && bytes + size > 4 * 1024 * 1024) next();
    batch.upserts.push(item); bytes += size;
  }
  for (const month of deletes) {
    const size = jsonbBytes(month) + 2;
    if ((batch.upserts.length || batch.deletes.length) && bytes + size > 4 * 1024 * 1024) next();
    batch.deletes.push(month); bytes += size;
  }
  if (batch.upserts.length || batch.deletes.length) batches.push(batch);
  return batches;
}

// Todos los envíos de una subida: primero las llamadas y después los meses (cada envío es una sola transacción).
// Devuelve la lista directo (subida chica) o una promesa de ella (con respiros).
function syncBatches(delta, monthDiff, slicer) {
  const join = (callParts) => {
    const batches = callParts.map((batch) => ({ ...batch, monthUpserts: [], monthDeletes: [] }));
    if (!monthDiff) return batches;
    const parts = monthBatches(monthDiff.upserts, monthDiff.deletes);
    if (!parts.length) return batches;
    const last = batches[batches.length - 1];
    if (!last.upserts.length && !last.deletes.length) batches.pop();
    for (const part of parts) batches.push({ upserts: [], deletes: [], monthUpserts: part.upserts, monthDeletes: part.deletes });
    return batches;
  };
  const callParts = runSlices(callBatchSteps(delta.upserts, delta.deletes, slicer), slicer);
  return isPromise(callParts) ? callParts.then(join) : join(callParts);
}

export async function pushSnapshot({ force = false, final = false } = {}) {
  if (syncPaused && !final) return { skipped: true };
  if (!final && syncHeld()) return { skipped: true };
  if (pushing) return { skipped: true };
  const meta = readMeta();
  if (!canSync(meta.userId)) return { skipped: true };
  if (pushTimer) clearTimeout(pushTimer);
  if (maxWaitTimer) clearTimeout(maxWaitTimer);
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  pushTimer = maxWaitTimer = null;
  const epoch = syncEpoch;
  pushing = true;
  try {
    // Tras reabrir sin red no quedan los hashes en memoria; recupéralos antes
    // de calcular bajas, conservando la revisión local para detectar conflictos.
    if (!hasCallBaseline(meta) && meta.lastSyncedUpdatedAt) await fetchCloud(meta.userId);
    if (!sameSyncContext(meta.userId, epoch, meta.lastSyncedUpdatedAt)) return { skipped: true };
    // Si las llamadas no cambiaron desde la última subida buena (solo cambió un ajuste), no se vuelven a leer ni a comparar.
    const reusable = callsAtCloud && callsAtCloud.hashes === cloudCallHashes && callsAtCloud.owner === meta.userId &&
      callsAtCloud.revision === cloudCallRevision && hasCallBaseline(meta) && callsAtCloud.store === callStoreNow();
    const snapshot = readSyncSnapshot({ reuseCallsAt: reusable ? callsAtCloud.seq : null });
    if (!settingsWithinBudget(snapshot.settings)) throw new Error('SETTINGS_TOO_LARGE');
    if (jsonbBytes(snapshot.state) > 2097152) throw new Error('STATE_TOO_LARGE');
    const slicer = makeSlicer();
    let delta = snapshot.calls === null ? { current: cloudCallHashes, upserts: [], deletes: [] } : runSlices(callDeltaSteps(snapshot.calls, slicer), slicer);
    if (isPromise(delta)) delta = await delta;
    const monthDiff = snapshot.months ? monthDelta(snapshot.months) : null;
    let batches = syncBatches(delta, monthDiff, slicer);
    if (isPromise(batches)) batches = await batches;
    let expected = meta.lastSyncedUpdatedAt;
    let data, error, legacy = false;
    for (let index = 0; index < batches.length; index++) {
    const batch = batches[index];
    if (!sameSyncContext(meta.userId, epoch, expected)) return { skipped: true };
    // Con meses, el state nuevo (sin turnos) viaja SOLO en el último envío: si se corta antes, la nube conserva el state
    // anterior con sus turnos adentro y, junto con los meses que ya llegaron, la historia se ve completa.
    const withState = !monthDiff || index === batches.length - 1;
    const params = {
      p_state: withState ? snapshot.state : null,
      p_settings: withState ? snapshot.settings : null,
      p_call_upserts: batch.upserts,
      p_call_deletes: batch.deletes,
      p_expected_updated_at: force && index === 0 ? null : expected,
      p_device_id: deviceId(),
      p_device_label: deviceLabel(),
    };
    if (monthDiff) { params.p_month_upserts = batch.monthUpserts; params.p_month_deletes = batch.monthDeletes; }
    ({ data, error } = await getSupabase().rpc('push_user_data_v2', params));
    if (!sameSyncContext(meta.userId, epoch, expected)) return { skipped: true };
    if (error && ['42883', 'PGRST202'].includes(error.code)) {
      // Sin la función con meses jamás se cae a la vieja con el state sin turnos (se perderían de la nube):
      // se anota que la nube no los soporta y el reintento sube el state completo como siempre.
      if (monthDiff) { cloudMonthsSupported = false; throw new Error('MONTHS_UNSUPPORTED'); }
      legacy = true;
      ({ data, error } = await getSupabase().rpc('push_user_data', {
        p_state: snapshot.state,
        p_calls: snapshot.calls ?? (callStoreNow() ? callStoreNow().snapshotCalls() : parseKey(APP_KEYS.calls, [])),
        p_settings: snapshot.settings,
        p_expected_updated_at: force ? null : meta.lastSyncedUpdatedAt,
        p_device_id: deviceId(),
        p_device_label: deviceLabel(),
      }));
    }
    if (!sameSyncContext(meta.userId, epoch, expected)) return { skipped: true };
    if (error) throw error;

    if (data && data.conflict) {
      emit('conflict', { cloudUpdatedAt: data.updated_at });
      return { conflict: true, updatedAt: data.updated_at };
    }

    if (!data?.updated_at) throw new Error('INVALID_SYNC_RESPONSE');
    expected = data.updated_at;
    writeMeta({ lastSyncedUpdatedAt: expected, dirty: true }, { required: true });
    batch.upserts.forEach(call => cloudCallHashes.set(String(call.id), stableJson(call)));
    batch.deletes.forEach(id => cloudCallHashes.delete(id));
    if (monthDiff) {
      batch.monthUpserts.forEach(item => cloudMonthHashes.set(item.month, monthDiff.current.get(item.month)));
      batch.monthDeletes.forEach(month => cloudMonthHashes.delete(month));
    }
    cloudCallOwner = meta.userId;
    cloudCallRevision = expected;
    if (legacy) break;
    }

    const after = readSyncSnapshot({ reuseCallsAt: snapshot.callsSeq });
    // Con contador, "las llamadas cambiaron" es que el contador se movió; sin él se comparan como siempre.
    const pending = snapshot.callsSeq !== null
      ? after.callsStore !== snapshot.callsStore || after.callsSeq !== snapshot.callsSeq || !sameSyncParts(snapshot, after)
      : !sameSyncSnapshot(snapshot, after);
    writeMeta({
      lastSyncedUpdatedAt: data ? data.updated_at : null,
      dirty: pending,
      lastPushAt: new Date().toISOString(),
    }, { required: true });
    cloudCallHashes = delta.current;
    if (monthDiff) cloudMonthHashes = monthDiff.current;
    cloudCallOwner = meta.userId;
    cloudCallRevision = data ? data.updated_at : null;
    callsAtCloud = !legacy && snapshot.callsSeq !== null
      ? { store: snapshot.callsStore, seq: snapshot.callsSeq, hashes: cloudCallHashes, owner: meta.userId, revision: cloudCallRevision }
      : null;
    emit('pushed', { updatedAt: data ? data.updated_at : null });
    retryAttempts = 0;
    if (pending) markDirty();
    return { ok: true, pending, updatedAt: data ? data.updated_at : null };
  } catch (err) {
    if (syncEpoch !== epoch || readMeta().userId !== meta.userId || !canSync(meta.userId)) return { skipped: true };
    emit('error', { error: err });
    // Retry transient failures without requiring another edit. Keep retries
    // bounded in frequency and never carry them into another account/context.
    if (readMeta().dirty && !getLocalPersistenceFailure() &&
        !['SETTINGS_TOO_LARGE', 'STATE_TOO_LARGE', 'MONTH_TOO_LARGE'].includes(err?.message)) {
      const delay = Math.min(30000, 5000 * 2 ** Math.min(retryAttempts++, 3));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (syncEpoch === epoch && readMeta().userId === meta.userId &&
            canSync(meta.userId) && readMeta().dirty) pushSnapshot();
      }, delay);
    }
    return { error: err };
  } finally {
    pushing = false;
  }
}

// Último intento al cerrar la pestaña. `keepalive` permite que el navegador
// termine la petición aunque la página ya se esté yendo; sendBeacon no sirve
// acá porque no deja mandar la cabecera Authorization.
//
// Ojo: si esta subida llega, la pestaña ya no vive para anotar el updated_at
// nuevo. Esa desincronización la resuelve resolveBoot(), no acá.
function flushOnExit() {
  if (syncPaused) return;
  const meta = readMeta();
  if (!meta.dirty) return;
  if (!canSync(meta.userId) || (meta.lastSyncedUpdatedAt && !hasCallBaseline(meta))) return;
  const token = currentAccessToken();
  if (!token) return;
  const snapshot = readSyncSnapshot();
  const delta = callDelta(snapshot.calls);
  const payload = {
    p_state: snapshot.state, p_settings: snapshot.settings,
    p_call_upserts: delta.upserts, p_call_deletes: delta.deletes,
    p_expected_updated_at: meta.lastSyncedUpdatedAt, p_device_id: deviceId(), p_device_label: deviceLabel(),
  };
  // Con meses el state va sin turnos: los meses que cambiaron viajan en el mismo pedido (todo o nada).
  if (snapshot.months) {
    const monthDiff = monthDelta(snapshot.months);
    payload.p_month_upserts = monthDiff.upserts;
    payload.p_month_deletes = monthDiff.deletes;
  }
  const body = JSON.stringify(payload);
  // Browsers reject keepalive bodies over their shared 64 KiB quota. Leave
  // larger work dirty for normal batched synchronization on the next visit.
  if (jsonbBytes(body) > 60000) return;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/rpc/push_user_data_v2`, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body,
    }).catch(() => {});
  } catch {
    /* la pestaña se está cerrando: no hay a quién avisarle */
  }
}

// Borra mi nota de sesion al cerrar o recargar la pagina. Una llamada normal (`client.rpc`) casi nunca
// llega porque la pagina ya se esta yendo; con `keepalive` el navegador termina el envio solo.
// Mejor esfuerzo: nunca lanza error y devuelve true solo si se alcanzo a mandar.
export function sendSessionLeaveOnExit(instance) {
  if (!instance) return false;
  const token = currentAccessToken();
  if (!token) return false;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/rpc/session_leave`, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ p_instance: instance }),
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

let cachedToken = null;
export function setAccessToken(token, userId) {
  cachedToken = token || null;
  if (arguments.length > 1) {
    const nextUserId = token ? userId : null;
    if (authenticatedUserId !== nextUserId) syncEpoch++;
    authenticatedUserId = nextUserId;
    if (!canSync(readMeta().userId)) {
      if (pushTimer) clearTimeout(pushTimer);
      if (maxWaitTimer) clearTimeout(maxWaitTimer);
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      retryAttempts = 0;
      pushTimer = maxWaitTimer = null;
    }
  }
}
function currentAccessToken() {
  return cachedToken;
}

// ---------------------------------------------------------------------------
// Detección de cambios locales
// ---------------------------------------------------------------------------

const WATCHED = new Set(Object.values(APP_KEYS));
let patched = false;

function patchLocalStorage() {
  if (patched) return;
  patched = true;
  window.addEventListener?.('propio-sync-release', () => { if (!syncPaused && readMeta().dirty) markDirty(); });
  const original = Storage.prototype.setItem;
  // Interceptar setItem evita tener que tocar una sola línea de las ~400
  // llamadas a saveAll/saveStateOnly/saveSettingsOnly que ya existen.
  Storage.prototype.setItem = function patchedSetItem(key, value) {
    original.call(this, key, value);
    if (hydrating) return;
    if (this !== window.localStorage) return;
    if (!WATCHED.has(key)) return;
    markDirty();
  };
}

function markDirty() {
  writeMeta({ dirty: true, lastLocalSaveAt: new Date().toISOString() });
  emit('dirty', {});
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (maxWaitTimer) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    pushSnapshot();
  }, DEBOUNCE_MS);

  if (!maxWaitTimer) {
    maxWaitTimer = setTimeout(() => {
      maxWaitTimer = null;
      if (pushTimer) {
        clearTimeout(pushTimer);
        pushTimer = null;
      }
      pushSnapshot();
    }, MAX_WAIT_MS);
  }
}

// Al volver a ver la pagina: si no hay nada sin subir y la nube tiene una
// version mas nueva (la guardo otro dispositivo), se avisa para que la app
// baje esa version. Con cambios sin subir NO se toca nada: de eso se encarga
// la subida normal (y, si hay conflicto, la pregunta del arranque).
let lastReturnCheck = 0;

// Carga rapida: la ventanita abre con lo guardado en este aparato sin esperar
// a la nube, solo si es la misma cuenta, hay datos y nada esta sin subir.
// Si la revision posterior ve que la nube cambio, deja una marca para que la
// recarga siguiente use el arranque normal (asi no se repite en bucle).
const SLOW_BOOT_KEY = 'propio_slow_boot_once_v1';
export function canOpenFast(userId) {
  try {
    if (window.sessionStorage.getItem(SLOW_BOOT_KEY)) {
      window.sessionStorage.removeItem(SLOW_BOOT_KEY);
      return false;
    }
  } catch { /* sin sessionStorage: arranque normal por seguridad */ return false; }
  const meta = readMeta();
  return Boolean(userId && meta.userId === userId && !meta.dirty && meta.lastSyncedUpdatedAt && localHasData());
}

export async function checkCloudOnReturn({ minGapMs = 5000 } = {}) {
  if (syncPaused) return { skipped: true };
  const meta = readMeta();
  if (pushing || meta.dirty || !meta.lastSyncedUpdatedAt || !canSync(meta.userId)) return { skipped: true };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { skipped: true };
  const nowMs = Date.now();
  if (nowMs - lastReturnCheck < minGapMs) return { skipped: true };
  lastReturnCheck = nowMs;
  const epoch = syncEpoch;
  try {
    const { data, error } = await getSupabase()
      .from('user_data').select('updated_at').eq('user_id', meta.userId).maybeSingle();
    if (error || !data?.updated_at) return { skipped: true };
    const now = readMeta();
    // Si mientras se esperaba la nube hubo cambios locales, cambio la cuenta o
    // empezo una subida, esta revision ya no vale.
    if (pushing || syncEpoch !== epoch || now.userId !== meta.userId || now.dirty) return { skipped: true };
    if (data.updated_at === now.lastSyncedUpdatedAt) return { same: true };
    try { window.sessionStorage.setItem(SLOW_BOOT_KEY, '1'); } catch { /* ignorar */ }
    emit('cloud-changed', { cloudUpdatedAt: data.updated_at });
    return { changed: true, updatedAt: data.updated_at };
  } catch {
    return { skipped: true };
  }
}

export function startAutoSync() {
  patchLocalStorage();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && readMeta().dirty) {
      pushSnapshot();
    }
    if (document.visibilityState === 'visible') checkCloudOnReturn();
  });
  window.addEventListener('focus', () => { checkCloudOnReturn(); });
  window.addEventListener('pagehide', flushOnExit);

  // Al volver de estar sin internet, subir lo que haya quedado pendiente.
  window.addEventListener('online', () => {
    if (readMeta().dirty) pushSnapshot();
  });
}

// ---------------------------------------------------------------------------
// Decisión de arranque
//
// Devuelve QUÉ hacer, no lo hace: quien llama (boot.js) decide si necesita
// preguntarle algo al usuario antes de montar la app.
// ---------------------------------------------------------------------------

export const BOOT = {
  FRESH: 'fresh', // ni local ni nube: arranca vacío
  USE_LOCAL: 'use-local', // solo hay local: se sube tal cual
  USE_CLOUD: 'use-cloud', // solo hay nube, o local está limpio: se baja
  OTHER_ACCOUNT: 'other-account', // el local es de otra cuenta: se descarta sin preguntar
  CONFLICT: 'conflict', // hay dos versiones divergentes: decide el usuario
  FAST: 'fast', // abrir ya con lo local; la nube se revisa despues
};

export async function resolveBoot(userId) {
  retireLegacyQaStorage();
  if (readMeta().userId !== userId || !localHasData()) {
    const pendingHead = (await listRecoveryCopies(userId)).filter(copy => copy.reason === 'account-switch').at(-1);
    const pending = pendingHead ? await getRecoveryCopy(pendingHead.id, userId) : null;
    if (pending) {
      const current = readMeta();
      if (current.userId && current.userId !== userId && current.dirty && localHasData())
        await preserveRecoveryCopy(current.userId, readLocalSnapshot(), 'account-switch', current);
      const previousMeta = window.localStorage.getItem(META_KEY);
      writeMeta({ ...pending.meta, userId, dirty: true }, { required: true });
      try { await writeLocalSnapshot(pending.snapshot); }
      catch (error) { restoreRawKey(META_KEY, previousMeta); throw error; }
      syncEpoch++;
      await retagRecoveryCopies(userId, 'account-switch', 'recovered-account');
    }
  }
  const offlineMeta = readMeta();
  if (navigator.onLine === false && offlineMeta.userId === userId && localHasData()) {
    return { action: BOOT.USE_LOCAL, offline: true };
  }
  let cloud;
  try {
    cloud = await fetchCloud(userId);
  } catch (error) {
    const networkFailure = !error?.code && /^(?:TypeError: )?(?:Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed)$/i.test(error?.message || '');
    // Sin red solo se abre una copia cuyo propietario está identificado.
    // Conservamos su base: desconocer la nube no equivale a una fila vacía.
    if (networkFailure && readMeta().userId === userId && localHasData()) {
      return { action: BOOT.USE_LOCAL, offline: true };
    }
    throw error;
  }
  // Another tab can save or change the local owner while the network is awaited.
  const meta = readMeta();
  const local = localHasData();
  const belongsToSomeoneElse = Boolean(meta.userId && meta.userId !== userId);

  if (belongsToSomeoneElse) {
    return { action: BOOT.OTHER_ACCOUNT, cloud };
  }

  if (!cloud || isEmptyCloud(cloud)) {
    return local ? { action: BOOT.USE_LOCAL, cloud } : { action: BOOT.FRESH, cloud };
  }

  if (!local) {
    return { action: BOOT.USE_CLOUD, cloud };
  }

  const sameBase = meta.lastSyncedUpdatedAt && meta.lastSyncedUpdatedAt === cloud.updated_at;

  if (sameBase) {
    // La nube no cambió desde la última vez que este dispositivo la vio:
    // lo local es la versión más nueva aunque tenga cambios sin subir.
    return { action: BOOT.USE_LOCAL, cloud };
  }

  if (!meta.dirty) {
    // La nube cambió en otro lado y acá no hay nada sin subir: bajar es
    // seguro, no se pierde nada.
    return { action: BOOT.USE_CLOUD, cloud };
  }

  // Una subida al cerrar puede dejar la revisión local antigua aunque el contenido coincida.
  if (sameSnapshot(readLocalSnapshot(), cloud)) {
    return { action: BOOT.USE_CLOUD, cloud };
  }

  const localSnapshot = readLocalSnapshot();
  return {
    action: BOOT.CONFLICT,
    cloud,
    localSnapshot,
    localOwnerId: meta.userId,
    localRevision: meta.lastSyncedUpdatedAt,
    localSavedAt: meta.lastLocalSaveAt || null,
    localSummary: describeSnapshot(localSnapshot),
    cloudSummary: describeSnapshot(cloud),
  };
}

function isEmptyCloud(cloud) {
  const calls = Array.isArray(cloud.calls) ? cloud.calls.length : 0;
  const stateKeys = cloud.state && typeof cloud.state === 'object' ? Object.keys(cloud.state).length : 0;
  const settingsKeys =
    cloud.settings && typeof cloud.settings === 'object' ? Object.keys(cloud.settings).length : 0;
  return calls === 0 && stateKeys === 0 && settingsKeys === 0;
}

export function adoptCloud(cloud, userId) {
  const meta = readMeta();
  if (meta.dirty && meta.userId === userId && !sameSnapshot(readLocalSnapshot(), cloud)) {
    const kept = keepLocalBeforeReplace(userId, 'conflict-local', meta);
    // Con el almacén grande la copia se escribe primero y solo entonces se reemplaza lo local.
    if (kept) return kept.then(() => adoptCloudNow(cloud, userId));
  }
  return adoptCloudNow(cloud, userId);
}

function adoptCloudNow(cloud, userId) {
  const previousMeta = window.localStorage.getItem(META_KEY);
  writeMeta({ userId, lastSyncedUpdatedAt: cloud.updated_at, dirty: false }, { required: true });
  const finish = () => {
    syncEpoch++;
    cloudCallHashes = hashesForCalls(cloud.calls ?? []);
    // Las huellas de los meses de la nube las trae lo que bajó fetchCloud (aquí no se leen otra vez).
    const monthSync = cloud && cloud.monthSync;
    if (monthSync && monthSync.hashes instanceof Map) {
      cloudMonthHashes = monthSync.hashes;
      cloudMonthsSupported = monthSync.supported;
    }
    cloudCallOwner = userId;
    cloudCallRevision = cloud.updated_at;
  };
  let written;
  try {
    written = writeLocalSnapshot({
      state: cloud.state ?? {},
      calls: cloud.calls ?? [],
      settings: cloud.settings ?? {},
    });
  } catch (error) {
    try { restoreRawKey(META_KEY, previousMeta); } catch {}
    throw error;
  }
  // Con el almacén grande hay que esperar (quien llama usa await); sin él todo sigue síncrono.
  if (written && typeof written.then === 'function') {
    return written.then(finish, (error) => {
      try { restoreRawKey(META_KEY, previousMeta); } catch {}
      throw error;
    });
  }
  finish();
}

export function adoptLocal(userId, cloud) {
  const patch = { userId, dirty: true };
  // La copia elegida reemplaza solo la revisión observada, nunca una posterior.
  // Una base imposible protege también el caso de una fila aún inexistente.
  if (arguments.length > 1) patch.lastSyncedUpdatedAt = cloud?.updated_at || new Date(0).toISOString();
  writeMeta(patch, { required: true });
}

export function resetForUser(userId) {
  const meta = readMeta();
  if (userId && meta.userId && meta.userId !== userId && meta.dirty && localHasData()) {
    const kept = keepLocalBeforeReplace(meta.userId, 'account-switch', meta);
    if (kept) return kept.then(() => resetForUserNow(userId));
  }
  return resetForUserNow(userId);
}

function resetForUserNow(userId) {
  syncEpoch++;
  cloudCallHashes = new Map();
  cloudMonthHashes = new Map();
  cloudMonthsSupported = null;
  monthStable.clear();
  cloudCallOwner = null;
  cloudCallRevision = null;
  clearLocalAppData();
  try {
    window.localStorage.removeItem(META_KEY);
    retireLegacyQaStorage();
  } catch {
    /* ignorar */
  }
  writeMeta({ userId, lastSyncedUpdatedAt: null, dirty: false }, { required: true });
}

// ---------------------------------------------------------------------------
// Traspaso de sesion (parte 2b): la sesion que ya estaba abierta deja de escribir en la nube.
// ---------------------------------------------------------------------------

export function isSyncPaused() { return syncPaused; }

// Detiene toda subida y revision de la nube de esta pagina. No cierra la sesion de la cuenta.
export function pauseSync() {
  syncPaused = true;
  for (const timer of [pushTimer, maxWaitTimer, retryTimer]) if (timer) clearTimeout(timer);
  pushTimer = maxWaitTimer = retryTimer = null;
}

// Pausa y, si se pide, sube por ultima vez lo que quedaba. `saved` = no se perdio nada:
// no habia cambios sin subir o la nube confirmo la subida.
export async function settleForTakeover({ push = true, waitMs = 8000 } = {}) {
  pauseSync();
  if (!push) return { saved: !readMeta().dirty };
  const startedAt = Date.now();
  while (pushing && Date.now() - startedAt < waitMs) await new Promise(resolve => setTimeout(resolve, 100));
  if (pushing) return { saved: false };
  if (!readMeta().dirty) return { saved: true };
  try {
    const result = await pushSnapshot({ final: true });
    return { saved: Boolean(result && result.ok && !result.pending) };
  } catch { return { saved: false }; }
}

// Deja lo de este navegador igual a lo de la nube. Si habia cambios sin subir, adoptCloud
// los guarda antes en copias recuperables. Devuelve false si no se pudo leer la nube.
// `canApply`: quien llama puede retirar el permiso (por ejemplo porque se agoto el tiempo y la app ya sigue
// abriendo): una descarga que llega tarde NO debe cambiar lo guardado en medio del arranque.
export async function yieldToCloud(userId, { canApply = () => true } = {}) {
  if (readMeta().userId !== userId) return true;
  try {
    const cloud = await fetchCloud(userId);
    if (!canApply()) return false;
    if (cloud && !isEmptyCloud(cloud)) await adoptCloud(cloud, userId);
    return true;
  } catch { return false; }
}

export { DATA_SCHEMA_VERSION };

// ---------------------------------------------------------------------------
// Eventos (para que boot.js pinte el estado sin acoplarse a esta lógica)
// ---------------------------------------------------------------------------

export function onSync(handler) {
  listeners.push(handler);
  return () => {
    listeners = listeners.filter((h) => h !== handler);
  };
}

function emit(type, payload) {
  // Una sesion en pausa no se recarga ni abre avisos por lo que pase en la nube.
  if (syncPaused && (type === 'conflict' || type === 'cloud-changed')) return;
  listeners.forEach((h) => {
    try {
      h(type, payload);
    } catch {
      /* un listener roto no debe frenar la sincronización */
    }
  });
}
