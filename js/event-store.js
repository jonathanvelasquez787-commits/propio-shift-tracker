// Turnos y pausas (state.events y state.pauseHistory) en IndexedDB, UN registro por mes.
//
// - Un mes es { month: 'AAAA-MM', events: [...], pauseHistory: [...] }, la misma forma que guarda el
//   servidor en public.event_months. El mes se toma de la fecha UTC del evento (ts) o de la pausa
//   (startedAt): así dos equipos reparten igual el mismo registro. Lo que no tiene fecha válida va al
//   mes '1970-01' (nunca se pierde nada).
// - Guardar escribe solo los meses que cambiaron. La base 'propio-events-v1' lleva un registro
//   {id: 'AAAA-MM', json} por mes y un registro meta {rev, n} con cuántos meses debe haber.
// - El marcador {idb: 1, rev, n} lo guarda quien llama (la app lo pondrá dentro de su state en
//   localStorage) DESPUÉS de confirmar la escritura. Si se corta entre una cosa y la otra, al abrir
//   se acepta lo confirmado (markerStale).
// - Sin IndexedDB, o si la migración no se puede comprobar, todo sigue como antes (modo 'legacy'):
//   los turnos y pausas se quedan donde estaban. Con marcador pero base ilegible el modo es 'broken':
//   jamás se devuelven «cero eventos» (se subirían como borrado a la nube).
//
// boot.js y app-main.js son bundles separados: el almacén en uso se comparte por una clave global.

const DB_NAME = 'propio-events-v1';
const DB_VERSION = 1;
const MONTHS = 'months';
const META = 'meta';
const META_ID = 'state';
const OPEN_TIMEOUT_MS = 8000;
const SLOT = Symbol.for('propio.eventStore');

export const UNDATED_MONTH = '1970-01';

function shared() {
  const root = globalThis;
  if (!root[SLOT]) root[SLOT] = { store: null, broken: false };
  return root[SLOT];
}

export function activeEventStore() { return shared().store; }
export function eventStoreBroken() { return shared().broken; }

// ---------- Meses (funciones puras) ----------

export function monthOfTimestamp(value) {
  let date = null;
  if (typeof value === 'number' && Number.isFinite(value)) date = new Date(value);
  else if (typeof value === 'string' && value) date = new Date(value);
  if (!date || Number.isNaN(date.getTime())) return UNDATED_MONTH;
  const year = date.getUTCFullYear();
  if (year < 1970 || year > 9999) return UNDATED_MONTH;
  return `${String(year).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthOfEvent(event) {
  return monthOfTimestamp(event && typeof event === 'object' ? event.ts : undefined);
}

export function monthOfPause(pause) {
  return monthOfTimestamp(pause && typeof pause === 'object' ? pause.startedAt : undefined);
}

function byMonth(a, b) { return a.month < b.month ? -1 : (a.month > b.month ? 1 : 0); }

// Reparte los dos arreglos por mes, respetando el orden de cada uno dentro de su mes.
export function splitIntoMonths(events, pauseHistory) {
  const buckets = new Map();
  const bucket = (month) => {
    let found = buckets.get(month);
    if (!found) { found = { month, events: [], pauseHistory: [] }; buckets.set(month, found); }
    return found;
  };
  if (Array.isArray(events)) for (const event of events) bucket(monthOfEvent(event)).events.push(event);
  if (Array.isArray(pauseHistory)) for (const pause of pauseHistory) bucket(monthOfPause(pause)).pauseHistory.push(pause);
  return [...buckets.values()].sort(byMonth);
}

// Los eventos van del mes más nuevo al más viejo (setEvent los pone al frente); las pausas, del más viejo al más nuevo.
export function joinMonths(months) {
  const list = (Array.isArray(months) ? months : []).filter(item => item && typeof item === 'object').sort(byMonth);
  const events = [];
  const pauseHistory = [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (Array.isArray(list[i].events)) for (const event of list[i].events) events.push(event);
  }
  for (const item of list) {
    if (Array.isArray(item.pauseHistory)) for (const pause of item.pauseHistory) pauseHistory.push(pause);
  }
  return { events, pauseHistory };
}

// Une los meses que baja la nube con los turnos y pausas que un equipo de versión vieja dejó DENTRO del state.
// Lo que ya está en algún mes (mismo id) se queda tal cual; lo que falta se agrega al mes que le toca. Nunca borra.
// En los meses que reciben algo se vuelve a ordenar por fecha (eventos del más nuevo al más viejo, pausas del más
// viejo al más nuevo, con orden estable); los demás meses quedan exactamente como llegaron.
export function mergeInlineIntoMonths(months, inline) {
  const list = (Array.isArray(months) ? months : []).filter(item => item && typeof item === 'object').map(item => ({
    month: item.month,
    events: Array.isArray(item.events) ? [...item.events] : [],
    pauseHistory: Array.isArray(item.pauseHistory) ? [...item.pauseHistory] : [],
  }));
  const inlineEvents = inline && Array.isArray(inline.events) ? inline.events : [];
  const inlinePauses = inline && Array.isArray(inline.pauseHistory) ? inline.pauseHistory : [];
  const byId = new Map(list.map(item => [item.month, item]));
  const bucket = (month) => {
    let found = byId.get(month);
    if (!found) { found = { month, events: [], pauseHistory: [] }; byId.set(month, found); list.push(found); }
    return found;
  };
  const keyOf = (value) => (value.id !== undefined && value.id !== null ? `id:${value.id}` : `json:${JSON.stringify(value)}`);
  const seenEvents = new Set();
  const seenPauses = new Set();
  for (const item of list) {
    for (const event of item.events) if (event && typeof event === 'object') seenEvents.add(keyOf(event));
    for (const pause of item.pauseHistory) if (pause && typeof pause === 'object') seenPauses.add(keyOf(pause));
  }
  const touchedEvents = new Set();
  const touchedPauses = new Set();
  for (const event of inlineEvents) {
    if (!event || typeof event !== 'object') continue;
    const key = keyOf(event);
    if (seenEvents.has(key)) continue;
    seenEvents.add(key);
    const target = bucket(monthOfEvent(event));
    target.events.push(event);
    touchedEvents.add(target.month);
  }
  for (const pause of inlinePauses) {
    if (!pause || typeof pause !== 'object') continue;
    const key = keyOf(pause);
    if (seenPauses.has(key)) continue;
    seenPauses.add(key);
    const target = bucket(monthOfPause(pause));
    target.pauseHistory.push(pause);
    touchedPauses.add(target.month);
  }
  const time = (value) => { const parsed = Date.parse(value); return Number.isNaN(parsed) ? 0 : parsed; };
  for (const month of touchedEvents) byId.get(month).events.sort((a, b) => time(b.ts) - time(a.ts));
  for (const month of touchedPauses) byId.get(month).pauseHistory.sort((a, b) => time(a.startedAt) - time(b.startedAt));
  return list.sort(byMonth);
}

// ---------- Marcador ----------

let revCounter = 0;
function newRev() {
  revCounter += 1;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${revCounter}`;
}

export function eventMarkerJson(rev, n) { return JSON.stringify({ idb: 1, rev, n }); }

export function parseEventMarker(value) {
  let parsed = value;
  if (typeof value === 'string') { try { parsed = JSON.parse(value); } catch { return null; } }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.idb === 1
    && typeof parsed.rev === 'string' && Number.isInteger(parsed.n) && parsed.n >= 0) return { idb: 1, rev: parsed.rev, n: parsed.n };
  return null;
}

// ---------- IndexedDB ----------

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IDB_REQUEST_FAILED'));
  });
}

function finished(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB_TX_FAILED'));
    tx.onabort = () => reject(tx.error || new Error('IDB_TX_ABORTED'));
  });
}

function openDb(idb) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IDB_OPEN_TIMEOUT')), OPEN_TIMEOUT_MS);
    const done = (fn, value) => { clearTimeout(timer); fn(value); };
    let request;
    try { request = idb.open(DB_NAME, DB_VERSION); } catch (error) { done(reject, error); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MONTHS)) db.createObjectStore(MONTHS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
    };
    request.onsuccess = () => done(resolve, request.result);
    request.onerror = () => done(reject, request.error || new Error('IDB_OPEN_FAILED'));
    request.onblocked = () => done(reject, new Error('IDB_BLOCKED'));
  });
}

async function readAll(db) {
  const tx = db.transaction([MONTHS, META], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const [records, meta] = await Promise.all([wrap(tx.objectStore(MONTHS).getAll()), wrap(tx.objectStore(META).get(META_ID))]);
  await done;
  records.sort((a, b) => (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)));
  return { records, meta: meta || null };
}

// Una sola transacción: todo o nada.
async function writeTransaction(db, { full, puts, deletes, rev, n }) {
  const tx = db.transaction([MONTHS, META], 'readwrite');
  const done = finished(tx);
  done.catch(() => {});
  try {
    const months = tx.objectStore(MONTHS);
    if (full) months.clear();
    for (const record of puts) months.put(record);
    for (const id of deletes) months.delete(id);
    tx.objectStore(META).put({ id: META_ID, rev, n });
  } catch (error) {
    try { tx.abort(); } catch { /* ya terminó */ }
    await done.catch(() => {});
    throw error;
  }
  await done;
}

function recordsFrom(months) {
  return months.map(item => ({ id: item.month, json: JSON.stringify(item) }));
}

// Comprueba lo escrito contra lo que debía quedar, mes por mes.
function sameRecords(stored, expected) {
  if (stored.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (stored[i].id !== expected[i].id || stored[i].json !== expected[i].json) return false;
  }
  return true;
}

async function migrate(db, legacy) {
  const records = recordsFrom(splitIntoMonths(legacy.events, legacy.pauseHistory));
  const rev = newRev();
  await writeTransaction(db, { full: true, puts: records, deletes: [], rev, n: records.length });
  const check = await readAll(db);
  if (!check.meta || check.meta.rev !== rev || check.meta.n !== records.length || !sameRecords(check.records, records)) {
    throw new Error('EVENT_MIGRATION_MISMATCH');
  }
  return { records, rev, n: records.length };
}

async function loadVerified(db, marker) {
  const { records, meta } = await readAll(db);
  if (!meta || records.length !== meta.n) throw new Error('EVENT_STORE_INCONSISTENT');
  if (records.some(record => typeof record.json !== 'string')) throw new Error('EVENT_STORE_INCONSISTENT');
  // Cada mes debe ser un JSON con su mes y sus dos listas: un JSON válido de otra forma (por ejemplo {}) se
  // leería como «sin historia» y se subiría a la nube como borrado.
  for (const record of records) {
    let item;
    try { item = JSON.parse(record.json); } catch { throw new Error('EVENT_STORE_INCONSISTENT'); }
    if (!isPlainObject(item) || item.month !== record.id || !Array.isArray(item.events) || !Array.isArray(item.pauseHistory)) {
      throw new Error('EVENT_STORE_INCONSISTENT');
    }
  }
  if (marker.n > 0 && records.length === 0) throw new Error('EVENT_STORE_EMPTY');
  if (marker.rev === meta.rev && marker.n !== meta.n) throw new Error('EVENT_STORE_INCONSISTENT');
  // Cierre entre la escritura confirmada y el marcador: lo confirmado manda y quien llama corrige el marcador.
  return { records, rev: meta.rev, n: meta.n, markerStale: marker.rev !== meta.rev };
}

function createStore(db, loaded) {
  let index = new Map();
  loaded.records.forEach(record => index.set(record.id, record.json));
  let currentRev = loaded.rev || null;
  let needsFull = false;
  let running = false;
  let failureReported = false;
  let hooks = { writeMarker: null, onFailure: null };
  const queue = [];
  const idleWaiters = [];

  function settleIdle() {
    if (running || queue.length) return;
    idleWaiters.splice(0).forEach(resolve => resolve());
  }

  function stageJob(data, options) {
    const months = splitIntoMonths(data && data.events, data && data.pauseHistory);
    const full = needsFull || options.full === true;
    const puts = [];
    const keep = new Set();
    for (const item of months) {
      const json = JSON.stringify(item);
      keep.add(item.month);
      if (full || index.get(item.month) !== json) puts.push({ id: item.month, json });
    }
    const deletes = full ? [] : [...index.keys()].filter(id => !keep.has(id));
    if (!full && !puts.length && !deletes.length) return null;
    const previousIndex = index;
    if (full) index = new Map();
    puts.forEach(record => index.set(record.id, record.json));
    deletes.forEach(id => index.delete(id));
    needsFull = false;
    const job = { full, puts, deletes, rev: newRev(), n: months.length, writeMarker: options.writeMarker || null,
      writeMarkerNow: options.marker !== false, waiter: options.waiter || null,
      previousIndex, restoreOnFailure: options.restoreOnFailure === true };
    queue.push(job);
    pump();
    return job;
  }

  function writeMarker(job, rev, n) {
    const write = job.writeMarker || hooks.writeMarker;
    if (!write) return;
    try { write(eventMarkerJson(rev, n)); } catch { /* el marcador es chico; si falla se corrige en el próximo guardado */ }
  }

  function pump() {
    if (running || !queue.length) return;
    running = true;
    runQueue();
  }

  async function runQueue() {
    let last = null;
    try {
      while (queue.length) {
        const job = queue[0];
        try {
          await writeTransaction(db, job);
        } catch (error) {
          // Lo que seguía en la cola se calculó sobre un estado que no llegó a guardarse: se descarta.
          const dropped = queue.splice(0, queue.length);
          needsFull = !job.restoreOnFailure;
          if (job.restoreOnFailure) index = job.previousIndex;
          dropped.forEach(item => item.waiter?.reject(error));
          if (!job.waiter && !failureReported) {
            failureReported = true;
            try { hooks.onFailure?.(error); } catch { /* nada */ }
          }
          break;
        }
        queue.shift();
        currentRev = job.rev;
        failureReported = false;
        if (job.writeMarker && job.writeMarkerNow) writeMarker(job, job.rev, job.n);
        else if (job.writeMarkerNow) last = job;
        job.waiter?.resolve();
      }
      // Un solo marcador al vaciar la cola: el del último guardado confirmado.
      if (last) writeMarker(last, last.rev, last.n);
    } finally {
      running = false;
      settleIdle();
      if (queue.length) pump();
    }
  }

  const store = {
    mode: 'idb',
    rev() { return currentRev; },
    monthCount() { return index.size; },
    // true si otra pestaña confirmó un guardado más nuevo que el que esta conoce (su marcador en localStorage
    // ya no coincide con el último que esta confirmó). Con guardados en curso no se compara: el marcador va detrás.
    isBehind(marker) {
      if (running || queue.length) return false;
      const parsed = parseEventMarker(marker);
      return !!parsed && parsed.rev !== currentRev;
    },
    // Lo guardado, ya en la forma que lee la app: { events, pauseHistory }.
    snapshot() { return joinMonths([...index.values()].map(json => JSON.parse(json))); },
    // Lo guardado tal cual, mes por mes y sin leer el JSON: [[mes, json], …] del más viejo al más nuevo.
    // Es lo que usa la subida a la nube para mandar solo los meses que cambiaron.
    monthEntries() { return [...index.entries()].sort((a, b) => (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0))); },
    setHooks(next) { hooks = { writeMarker: next?.writeMarker || null, onFailure: next?.onFailure || null }; },
    // Compara con lo último anotado y encola solo los meses que cambiaron. Devuelve al instante.
    stage(data, options = {}) {
      stageJob(data, { full: options.full === true });
      return true;
    },
    // Para bajar datos de la nube: reemplaza todo en un solo paso y espera a que quede escrito (o lanza error).
    async replaceAll(data, options = {}) {
      await store.whenIdle();
      await new Promise((resolve, reject) => {
        stageJob(data, { full: true, writeMarker: options.writeMarker, restoreOnFailure: true, waiter: { resolve, reject } });
      });
    },
    // Al cerrar sesión o cambiar de cuenta: se vacía sin dejar marcador.
    clear() { stageJob({ events: [], pauseHistory: [] }, { full: true, marker: false }); },
    whenIdle() {
      if (!running && !queue.length) return Promise.resolve();
      return new Promise(resolve => idleWaiters.push(resolve));
    },
  };
  db.onversionchange = () => { try { db.close(); } catch { /* nada */ } };
  return store;
}

// marker: lo que la app guardó la vez anterior (objeto o texto) o null.
// legacy: { events, pauseHistory } que todavía viven en state, solo para migrarlos la primera vez.
// Si devuelve migrated:true, quien llama escribe el marcador (rev, n) y quita los arreglos de state
// únicamente después de comprobar que state no cambió mientras tanto.
export async function initEventStore({ idb = globalThis.indexedDB, marker = null, legacy = null } = {}) {
  const slot = shared();
  const finish = (result) => { slot.store = result.store || null; slot.broken = result.mode === 'broken'; return result; };
  slot.store = null;
  slot.broken = false;
  const parsed = parseEventMarker(marker);
  if (!idb) return finish({ mode: parsed ? 'broken' : 'legacy' });
  let db;
  try { db = await openDb(idb); } catch (error) { return finish({ mode: parsed ? 'broken' : 'legacy', error }); }
  try {
    if (parsed) {
      const loaded = await loadVerified(db, parsed);
      return finish({ mode: 'idb', store: createStore(db, loaded), rev: loaded.rev, n: loaded.n, markerStale: loaded.markerStale });
    }
    const hasLegacy = !!legacy && ((Array.isArray(legacy.events) && legacy.events.length) || (Array.isArray(legacy.pauseHistory) && legacy.pauseHistory.length));
    if (hasLegacy) {
      const loaded = await migrate(db, legacy);
      return finish({ mode: 'idb', store: createStore(db, loaded), rev: loaded.rev, n: loaded.n, migrated: true });
    }
    // Sin marcador y sin nada que migrar: lo que haya quedado en la base es de una cuenta ya cerrada.
    const stale = await readAll(db);
    if (stale.records.length || stale.meta) await writeTransaction(db, { full: true, puts: [], deletes: [], rev: newRev(), n: 0 });
    return finish({ mode: 'idb', store: createStore(db, { records: [], rev: null }), rev: null, n: 0 });
  } catch (error) {
    try { db.close(); } catch { /* nada */ }
    return finish({ mode: parsed ? 'broken' : 'legacy', error });
  }
}

// ---------- El state en localStorage ----------
//
// Con el almacén en uso, localStorage guarda el state SIN events ni pauseHistory y, al final, el marcador
// de la última escritura confirmada: {"...","eventStore":{"idb":1,"rev":"…","n":12}}. Sin almacén (modo
// 'legacy') el state sigue completo, como siempre.

export const STATE_MARKER_FIELD = 'eventStore';
const MARKER_TAIL = new RegExp(`,"${STATE_MARKER_FIELD}":\\{[^{}]*\\}\\}$`);

function isPlainObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

// El state que va a localStorage: sin turnos ni pausas, con el marcador al final (si hay uno).
export function slimStateObject(state, marker) {
  const copy = isPlainObject(state) ? { ...state } : {};
  delete copy.events;
  delete copy.pauseHistory;
  delete copy[STATE_MARKER_FIELD];
  const parsed = parseEventMarker(marker);
  if (parsed) copy[STATE_MARKER_FIELD] = parsed;
  return copy;
}

export function slimStateJson(state, marker) { return JSON.stringify(slimStateObject(state, marker)); }

// Cambia solo el marcador de un state ya guardado, sin armarlo otra vez. null si el texto no sirve.
export function patchStateMarker(raw, markerText) {
  const marker = parseEventMarker(markerText);
  if (!marker || typeof raw !== 'string') return null;
  const match = MARKER_TAIL.exec(raw);
  if (match) return `${raw.slice(0, match.index)},"${STATE_MARKER_FIELD}":${eventMarkerJson(marker.rev, marker.n)}}`;
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    delete parsed[STATE_MARKER_FIELD];
    parsed[STATE_MARKER_FIELD] = marker;
    return JSON.stringify(parsed);
  } catch { return null; }
}

// Marcador que trae un state leído de localStorage (null si no trae).
export function markerOfStoredState(parsed) {
  return isPlainObject(parsed) ? parseEventMarker(parsed[STATE_MARKER_FIELD]) : null;
}

// El state que lee la app: lo guardado en localStorage más los turnos y pausas del almacén.
// Sin almacén se devuelve igual, solo sin el marcador.
export function stateWithEvents(parsed, store) {
  if (!isPlainObject(parsed)) return parsed;
  const rest = { ...parsed };
  delete rest[STATE_MARKER_FIELD];
  return store ? { ...rest, ...store.snapshot() } : rest;
}

// Arranque: lee el state de localStorage, abre el almacén y deja localStorage en su forma final: state sin turnos
// ni pausas y con el marcador al día. Pasa en tres casos: primera vez (migración), marcador atrasado, o arreglos
// inline que trae un state con marcador (solo los escribe una pestaña vieja: esos son los más nuevos y se copian).
// Solo reescribe si nadie cambió el state mientras tanto; si cambió, vuelve a copiar lo que dejó (3 intentos).
// Devuelve lo mismo que initEventStore. Se llama antes de mirar cualquier dato local (como el almacén de llamadas).
export async function openEventStoreForState({ key, idb = globalThis.indexedDB, storage = globalThis.localStorage } = {}) {
  let raw;
  try { raw = storage.getItem(key); } catch { return initEventStore({ idb: null }); }
  const read = (text) => {
    if (typeof text !== 'string') return null;
    try { const parsed = JSON.parse(text); return isPlainObject(parsed) ? parsed : null; } catch { return null; }
  };
  const arraysOf = (obj) => ({ events: obj.events, pauseHistory: obj.pauseHistory });
  const hasArrays = (obj) => Array.isArray(obj.events) || Array.isArray(obj.pauseHistory);
  let obj = read(raw);
  const result = await initEventStore({ idb, marker: markerOfStoredState(obj), legacy: obj ? arraysOf(obj) : null });
  if (result.mode !== 'idb' || !obj || !result.store) return result;
  const store = result.store;
  const slot = shared();
  const giveUp = (error) => {
    // Sin poder dejar todo en IndexedDB: todo vuelve a quedar en state, sin marcador, como antes.
    slot.store = null;
    slot.broken = false;
    try {
      const latest = read(storage.getItem(key));
      if (latest && latest[STATE_MARKER_FIELD] !== undefined) {
        delete latest[STATE_MARKER_FIELD];
        storage.setItem(key, JSON.stringify(latest));
      }
    } catch { /* nada */ }
    return { mode: 'legacy', error };
  };
  let pending = result.migrated !== true && hasArrays(obj);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!pending && !result.migrated && !result.markerStale && !hasArrays(obj)) return result;
    if (pending) {
      try { await store.replaceAll(arraysOf(obj), { writeMarker: () => {} }); } catch (error) { return giveUp(error); }
      pending = false;
    }
    if (!store.rev()) return result;
    let current;
    try { current = storage.getItem(key); } catch { return result; }
    if (current === raw) {
      try { storage.setItem(key, slimStateJson(obj, { idb: 1, rev: store.rev(), n: store.monthCount() })); } catch { /* el marcador se corrige en el próximo guardado */ }
      return result;
    }
    // Otra pestaña cambió el state mientras se copiaba: se copia otra vez lo que dejó.
    raw = current;
    obj = read(raw);
    if (!obj) return result;
    pending = hasArrays(obj);
    if (!pending) return result;
  }
  return giveUp(new Error('EVENT_MIGRATION_RACE'));
}
