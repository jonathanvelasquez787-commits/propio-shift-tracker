// Llamadas en IndexedDB, sin el tope de ~5 MB de localStorage.
//
// - Cada llamada es un registro { id, o (posición), json }; guardar escribe solo lo que cambió.
// - localStorage conserva únicamente un marcador { idb: 1, rev, n } en la clave de las llamadas:
//   cambia en cada guardado (otras pestañas lo notan) y dice cuántas llamadas debe haber.
// - El marcador se escribe DESPUÉS de confirmar la escritura en IndexedDB. Si se corta entre una
//   cosa y la otra, al abrir se acepta lo confirmado.
// - Sin IndexedDB todo sigue como antes (modo 'legacy'). Con marcador pero base ilegible el modo es
//   'broken': jamás se devuelven «cero llamadas» (se subirían como borrado a la nube).
//
// boot.js y app-main.js son bundles separados: cada uno trae su copia de este módulo, así que el
// almacén en uso se comparte por una clave global del navegador.

const DB_NAME = 'propio-calls-v1';
const DB_VERSION = 1;
const CALLS = 'calls';
const META = 'meta';
const META_ID = 'state';
const OPEN_TIMEOUT_MS = 8000;
const SLOT = Symbol.for('propio.callStore');

function shared() {
  const root = globalThis;
  if (!root[SLOT]) root[SLOT] = { store: null, broken: false };
  return root[SLOT];
}

export function activeCallStore() { return shared().store; }
export function callStoreBroken() { return shared().broken; }

let revCounter = 0;
function newRev() {
  revCounter += 1;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${revCounter}`;
}

function markerJson(rev, n) { return JSON.stringify({ idb: 1, rev, n }); }

function parseMarker(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value) && value.idb === 1
      && typeof value.rev === 'string' && Number.isInteger(value.n) && value.n >= 0) return value;
  } catch { /* no es un marcador */ }
  return null;
}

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
      if (!db.objectStoreNames.contains(CALLS)) db.createObjectStore(CALLS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
    };
    request.onsuccess = () => done(resolve, request.result);
    request.onerror = () => done(reject, request.error || new Error('IDB_OPEN_FAILED'));
    request.onblocked = () => done(reject, new Error('IDB_BLOCKED'));
  });
}

async function readAll(db) {
  const tx = db.transaction([CALLS, META], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const [records, meta] = await Promise.all([wrap(tx.objectStore(CALLS).getAll()), wrap(tx.objectStore(META).get(META_ID))]);
  await done;
  records.sort((a, b) => a.o - b.o);
  return { records, meta: meta || null };
}

// Una sola transacción: todo o nada.
async function writeTransaction(db, { full, puts, deletes, rev, n }) {
  const tx = db.transaction([CALLS, META], 'readwrite');
  const done = finished(tx);
  done.catch(() => {});
  try {
    const calls = tx.objectStore(CALLS);
    if (full) calls.clear();
    for (const record of puts) calls.put(record);
    for (const id of deletes) calls.delete(id);
    tx.objectStore(META).put({ id: META_ID, rev, n });
  } catch (error) {
    try { tx.abort(); } catch { /* ya terminó */ }
    await done.catch(() => {});
    throw error;
  }
  await done;
}

// Clave estable de cada llamada: su id; repetidos o sin id reciben una clave propia para no perderlas.
function keyFor(call, position, seen) {
  const hasId = call && typeof call === 'object' && call.id !== undefined && call.id !== null && call.id !== '';
  const base = hasId ? String(call.id) : `~${position}`;
  const times = seen.get(base) || 0;
  seen.set(base, times + 1);
  return times ? `${base}\u0001${times}` : base;
}

function toJson(call) {
  return JSON.stringify(call === undefined ? null : call);
}

function recordsFrom(list) {
  const seen = new Map();
  return list.map((call, position) => ({ id: keyFor(call, position, seen), o: position, json: toJson(call) }));
}

// Comprueba lo escrito contra lo que debía quedar, registro por registro.
function sameRecords(stored, expected) {
  if (stored.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (stored[i].id !== expected[i].id || stored[i].o !== expected[i].o || stored[i].json !== expected[i].json) return false;
  }
  return true;
}

async function migrateFromLocalStorage(db, storage, key, firstRaw) {
  let raw = firstRaw;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('LEGACY_CALLS_NOT_AN_ARRAY');
    const records = recordsFrom(parsed);
    const rev = newRev();
    await writeTransaction(db, { full: true, puts: records, deletes: [], rev, n: records.length });
    const check = await readAll(db);
    if (!check.meta || check.meta.rev !== rev || check.meta.n !== records.length || !sameRecords(check.records, records)) {
      throw new Error('MIGRATION_MISMATCH');
    }
    // Otra pestaña pudo cambiar las llamadas mientras se copiaba: se vuelve a empezar.
    const again = storage.getItem(key);
    if (again !== raw) { raw = again; if (typeof raw !== 'string') throw new Error('LEGACY_CALLS_REMOVED'); continue; }
    // Solo ahora, con todo comprobado, el marcador reemplaza a las llamadas viejas.
    storage.setItem(key, markerJson(rev, records.length));
    return { records, rev };
  }
  throw new Error('MIGRATION_RACE');
}

async function loadVerified(db, storage, key, marker) {
  const { records, meta } = await readAll(db);
  if (!meta || records.length !== meta.n) throw new Error('CALL_STORE_INCONSISTENT');
  if (records.some((record, i) => record.o !== i || typeof record.json !== 'string')) throw new Error('CALL_STORE_INCONSISTENT');
  if (marker.n > 0 && records.length === 0) throw new Error('CALL_STORE_EMPTY');
  if (marker.rev === meta.rev && marker.n !== meta.n) throw new Error('CALL_STORE_INCONSISTENT');
  // Cierre entre la escritura confirmada y el marcador: lo confirmado manda.
  if (marker.rev !== meta.rev) { try { storage.setItem(key, markerJson(meta.rev, meta.n)); } catch { /* se corrige en el próximo guardado */ } }
  return { records, rev: meta.rev };
}

function createStore(db, loaded) {
  let index = new Map();
  let order = [];
  loaded.records.forEach((record) => { index.set(record.id, { o: record.o, json: record.json }); order.push(record.id); });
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

  function stageJob(calls, options) {
    const list = Array.isArray(calls) ? calls : [];
    const full = needsFull || options.full === true;
    const seen = new Map();
    const nextOrder = new Array(list.length);
    const puts = [];
    for (let i = 0; i < list.length; i++) {
      const id = keyFor(list[i], i, seen);
      const json = toJson(list[i]);
      nextOrder[i] = id;
      const previous = index.get(id);
      if (full || !previous || previous.json !== json || previous.o !== i) puts.push({ id, o: i, json });
    }
    const keep = new Set(nextOrder);
    const deletes = full ? [] : order.filter(id => !keep.has(id));
    if (!full && !puts.length && !deletes.length) return null;
    const previousIndex = index;
    const previousOrder = order;
    if (full) index = new Map();
    puts.forEach(record => index.set(record.id, { o: record.o, json: record.json }));
    deletes.forEach(id => index.delete(id));
    order = nextOrder;
    needsFull = false;
    const job = { full, puts, deletes, rev: newRev(), n: list.length, writeMarker: options.writeMarker || null,
      writeMarkerNow: options.marker !== false, waiter: options.waiter || null,
      previousIndex, previousOrder, restoreOnFailure: options.restoreOnFailure === true };
    queue.push(job);
    pump();
    return job;
  }

  function writeMarker(job, rev, n) {
    const write = job.writeMarker || hooks.writeMarker;
    if (!write) return;
    try { write(markerJson(rev, n)); } catch { /* el marcador es chico; si falla se corrige en el próximo guardado */ }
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
          if (job.restoreOnFailure) { index = job.previousIndex; order = job.previousOrder; }
          dropped.forEach(item => item.waiter?.reject(error));
          if (!job.waiter && !failureReported) {
            failureReported = true;
            try { hooks.onFailure?.(error); } catch { /* nada */ }
          }
          break;
        }
        queue.shift();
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
    count() { return order.length; },
    snapshotCalls() { return order.map(id => JSON.parse(index.get(id).json)); },
    setHooks(next) { hooks = { writeMarker: next?.writeMarker || null, onFailure: next?.onFailure || null }; },
    // Compara con lo último anotado y encola solo lo que cambió. Devuelve al instante.
    stage(calls, options = {}) {
      stageJob(calls, { full: options.full === true });
      return true;
    },
    // Para bajar datos de la nube: reemplaza todo en un solo paso y espera a que quede escrito (o lanza error).
    async replaceAll(calls, options = {}) {
      await store.whenIdle();
      await new Promise((resolve, reject) => {
        stageJob(calls, { full: true, writeMarker: options.writeMarker, restoreOnFailure: true, waiter: { resolve, reject } });
      });
    },
    // Al cerrar sesión o cambiar de cuenta: se vacía sin dejar marcador.
    clear() { stageJob([], { full: true, marker: false }); },
    whenIdle() {
      if (!running && !queue.length) return Promise.resolve();
      return new Promise(resolve => idleWaiters.push(resolve));
    },
  };
  db.onversionchange = () => { try { db.close(); } catch { /* nada */ } };
  return store;
}

export async function initCallStore({ key, idb = globalThis.indexedDB, storage = globalThis.localStorage } = {}) {
  const slot = shared();
  const finish = (result) => { slot.store = result.store || null; slot.broken = result.mode === 'broken'; return result; };
  slot.store = null;
  slot.broken = false;
  let raw;
  try { raw = storage.getItem(key); } catch { return finish({ mode: 'legacy' }); }
  let marker = parseMarker(raw);
  if (!idb) return finish({ mode: marker ? 'broken' : 'legacy' });
  let db;
  try { db = await openDb(idb); } catch (error) { return finish({ mode: marker ? 'broken' : 'legacy', error }); }
  try {
    if (!marker && typeof raw === 'string') {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      if (!Array.isArray(parsed)) { db.close(); return finish({ mode: 'legacy' }); }
      try {
        const loaded = await migrateFromLocalStorage(db, storage, key, raw);
        return finish({ mode: 'idb', store: createStore(db, loaded) });
      } catch (error) {
        // Si otra pestaña terminó la migración mientras tanto, se usa su resultado; si no, todo queda como estaba.
        marker = parseMarker(storage.getItem(key));
        if (!marker) { try { db.close(); } catch { /* nada */ } return finish({ mode: 'legacy', error }); }
      }
    }
    if (marker) return finish({ mode: 'idb', store: createStore(db, await loadVerified(db, storage, key, marker)) });
    // Sin llamadas guardadas: lo que haya quedado en la base sin marcador es de una cuenta ya cerrada.
    const stale = await readAll(db);
    if (stale.records.length || stale.meta) await writeTransaction(db, { full: true, puts: [], deletes: [], rev: newRev(), n: 0 });
    return finish({ mode: 'idb', store: createStore(db, { records: [], rev: null }) });
  } catch (error) {
    try { db.close(); } catch { /* nada */ }
    return finish({ mode: marker ? 'broken' : 'legacy', error });
  }
}
