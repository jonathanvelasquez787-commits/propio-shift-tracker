// Llamadas en IndexedDB, sin el tope de ~5 MB de localStorage.
//
// - Las llamadas se guardan POR MES: cada registro del almacén 'months' es { id: 'AAAA-MM', json: texto del arreglo de
//   llamadas de ese tramo }. El costo de IndexedDB es por número de registros, no por peso: abrir con años de historial
//   lee ~120 registros en vez de decenas de miles, y guardar reescribe solo los meses que cambiaron.
// - 'meta' ({ id: 'state' }) lleva rev, n (cuántas llamadas hay) y runs: [[clave, cuenta], …], el orden EXACTO de la lista
//   (un tramo son llamadas SEGUIDAS del mismo mes; si el mes reaparece más adelante la clave lleva ~2, ~3…).
// - localStorage conserva únicamente un marcador { idb: 1, rev, n } en la clave de las llamadas: cambia en cada guardado
//   (otras pestañas lo notan) y dice cuántas llamadas debe haber. Conserva la MISMA forma de siempre: una ventana vieja
//   que lo lea debe seguir reconociéndolo como marcador.
// - El marcador se escribe DESPUÉS de confirmar la escritura en IndexedDB. Si se corta entre una cosa y la otra, al abrir
//   se acepta lo confirmado.
// - Pestaña atrasada: cada guardado comprueba, dentro de su misma transacción, que 'meta' siga en la rev que esta pestaña
//   confirmó; si otra pestaña guardó antes, aborta (CALL_STORE_STALE) y sus guardados siguientes también abortan hasta que baje datos de la nube o recargue.
// - Migración: la base 'propio-calls-v1' pasa a la versión 2 (almacén nuevo 'months'). Lo guardado una llamada por
//   registro en 'calls' se copia a 'months' en dos fases (se comprueba lo escrito y solo entonces 'meta' cambia de
//   formato) y NO se borra. Si la migración falla se sigue con el almacén de siempre (createRecordStore).
// - Sin IndexedDB todo sigue como antes (modo 'legacy'). Con marcador pero base ilegible el modo es 'broken': jamás se
//   devuelven «cero llamadas» (se subirían como borrado a la nube).
//
// boot.js y app-main.js son bundles separados: cada uno trae su copia de este módulo, así que el
// almacén en uso se comparte por una clave global del navegador.

import { monthOfTimestamp } from './event-store.js';

const DB_NAME = 'propio-calls-v1';
const DB_VERSION = 2;
const CALLS = 'calls';
const MONTHS = 'months';
const META = 'meta';
const META_ID = 'state';
const PENDING_ID = 'months-pending';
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
      for (const name of [CALLS, MONTHS, META]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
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

// ---------- Formato por mes ----------

const MONTH_PREFIX = /^\d{4}-(?:0[1-9]|1[0-2])/;

// Mes de una llamada: el AAAA-MM de su startISO (UTC cuando lleva «Z»). Sin fecha válida: '1970-01', como los turnos.
// Es solo una forma de agrupar: lo único que importa es que la misma llamada dé siempre el mismo mes.
export function monthOfCall(call) {
  const iso = call && typeof call === 'object' ? call.startISO : undefined;
  if (typeof iso === 'string') {
    const hit = MONTH_PREFIX.exec(iso);
    if (hit && Number(hit[0].slice(0, 4)) >= 1970) return hit[0];
  }
  return monthOfTimestamp(iso);
}

// Parte la lista en tramos de llamadas SEGUIDAS del mismo mes. Devuelve el orden (runs) y el texto de cada tramo.
// jsonFor permite reusar el texto ya guardado de cada llamada (migración).
function buildRuns(list, jsonFor = toJson) {
  const runs = [];
  const texts = new Map();
  const seen = new Map();
  let month = null;
  let items = null;
  const flush = () => { if (items) texts.set(runs[runs.length - 1][0], `[${items.join(',')}]`); };
  for (let i = 0; i < list.length; i++) {
    const current = monthOfCall(list[i]);
    if (current !== month) {
      flush();
      const times = (seen.get(current) || 0) + 1;
      seen.set(current, times);
      runs.push([times > 1 ? `${current}~${times}` : current, 0]);
      month = current;
      items = [];
    }
    runs[runs.length - 1][1] += 1;
    items.push(jsonFor(list[i], i));
  }
  flush();
  return { runs, texts };
}

function sameRuns(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  return true;
}

function putsOf(texts) {
  return [...texts].map(([id, json]) => ({ id, json }));
}

// Comprueba lo leído: están TODOS los tramos de meta.runs, no sobra ninguno, cada texto es un arreglo con la cuenta anotada
// y la suma es meta.n.
function checkedMonths(records, meta) {
  const bad = () => new Error('CALL_STORE_INCONSISTENT');
  if (!meta || !Array.isArray(meta.runs) || !Number.isInteger(meta.n) || meta.n < 0 || typeof meta.rev !== 'string') throw bad();
  const texts = new Map(records.map(record => [record.id, record.json]));
  if (texts.size !== records.length || texts.size !== meta.runs.length) throw bad();
  let total = 0;
  const runs = [];
  for (const run of meta.runs) {
    const key = Array.isArray(run) ? run[0] : undefined;
    const count = Array.isArray(run) ? run[1] : undefined;
    const text = texts.get(key);
    if (typeof key !== 'string' || !Number.isInteger(count) || count < 0 || typeof text !== 'string') throw bad();
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw bad(); }
    if (!Array.isArray(parsed) || parsed.length !== count) throw bad();
    total += count;
    runs.push([key, count]);
  }
  if (total !== meta.n) throw bad();
  return { runs, texts, rev: meta.rev, n: meta.n };
}

function sameMonths(a, b) {
  if (a.n !== b.n || !sameRuns(a.runs, b.runs)) return false;
  for (const [key] of a.runs) if (a.texts.get(key) !== b.texts.get(key)) return false;
  return true;
}

async function readMeta(db) {
  const tx = db.transaction([META], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const meta = await wrap(tx.objectStore(META).get(META_ID));
  await done;
  return meta || null;
}

async function readMonths(db, metaId = META_ID) {
  const tx = db.transaction([MONTHS, META], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const [records, meta] = await Promise.all([wrap(tx.objectStore(MONTHS).getAll()), wrap(tx.objectStore(META).get(metaId))]);
  await done;
  return checkedMonths(records, meta || null);
}

// Restos de una cuenta ya cerrada (en cualquiera de los dos formatos).
async function hasLeftovers(db) {
  const tx = db.transaction([CALLS, MONTHS, META], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const [calls, months, meta] = await Promise.all([wrap(tx.objectStore(CALLS).getAll()), wrap(tx.objectStore(MONTHS).getAll()), wrap(tx.objectStore(META).get(META_ID))]);
  await done;
  return calls.length > 0 || months.length > 0 || Boolean(meta);
}

// Una sola transacción: todo o nada. Un guardado normal (sin full) lleva expectRev: dentro de la misma transacción se lee
// meta y, si otra pestaña ya guardó (rev distinta), se aborta sin escribir nada. Una escritura full (bajar de la nube,
// cerrar sesión, migrar) vacía también el almacén viejo 'calls' salvo con keepLegacy (la migración no lo toca).
// expectLegacyRev (solo la fase 1 de la migración): dentro de la misma transacción 'meta' debe seguir siendo el del almacén
// viejo, con esa rev y sin 'runs'. Si otra pestaña ya migró (o guardó en el viejo) se aborta ANTES de tocar 'months':
// una copia atrasada jamás se escribe encima de los meses que otra pestaña ya migró y editó (MIGRATION_RACE).
async function writeMonths(db, { full, puts, deletes, rev, n, runs, expectRev, expectLegacyRev, metaId = META_ID, keepLegacy = false }) {
  const tx = db.transaction([MONTHS, META, CALLS], 'readwrite');
  const done = finished(tx);
  done.catch(() => {});
  let stale = false;
  let raced = false;
  const abort = () => { try { tx.abort(); } catch { /* ya terminó */ } };
  try {
    const months = tx.objectStore(MONTHS);
    const meta = tx.objectStore(META);
    const apply = () => {
      if (full) {
        months.clear();
        if (!keepLegacy) tx.objectStore(CALLS).clear();
      }
      for (const record of puts) months.put(record);
      for (const id of deletes) months.delete(id);
      meta.put({ id: metaId, rev, n, runs });
    };
    if (expectLegacyRev !== undefined) {
      const request = meta.get(META_ID);
      request.onsuccess = () => {
        const current = request.result;
        if (!current || current.rev !== expectLegacyRev || Array.isArray(current.runs)) { raced = true; abort(); return; }
        try { apply(); } catch { abort(); }
      };
    } else if (full || expectRev === undefined) {
      apply();
    } else {
      const request = meta.get(META_ID);
      request.onsuccess = () => {
        const current = request.result;
        if (current ? current.rev !== expectRev : expectRev !== null) { stale = true; abort(); return; }
        try { apply(); } catch { abort(); }
      };
    }
  } catch (error) {
    abort();
    await done.catch(() => {});
    throw error;
  }
  try { await done; } catch (error) { throw raced ? new Error('MIGRATION_RACE') : stale ? new Error('CALL_STORE_STALE') : error; }
}

// Segunda fase de la migración: con lo copiado ya comprobado, 'meta' pasa al formato nuevo. Se aborta si otra pestaña
// guardó en el almacén viejo (rev distinta) o ya migró mientras tanto.
async function commitMigration(db, built, fromRev) {
  const tx = db.transaction([META], 'readwrite');
  const done = finished(tx);
  done.catch(() => {});
  let raced = false;
  try {
    const meta = tx.objectStore(META);
    const request = meta.get(META_ID);
    request.onsuccess = () => {
      const current = request.result;
      if (!current || current.rev !== fromRev || Array.isArray(current.runs)) { raced = true; try { tx.abort(); } catch { /* ya terminó */ } return; }
      meta.put({ id: META_ID, rev: built.rev, n: built.n, runs: built.runs });
      meta.delete(PENDING_ID);
    };
  } catch (error) {
    try { tx.abort(); } catch { /* ya terminó */ }
    await done.catch(() => {});
    throw error;
  }
  try { await done; } catch (error) { throw raced ? new Error('MIGRATION_RACE') : error; }
}

// Sin marcador y con las llamadas viejas en localStorage: se copian directo al formato nuevo.
async function migrateFromLocalStorage(db, storage, key, firstRaw) {
  let raw = firstRaw;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('LEGACY_CALLS_NOT_AN_ARRAY');
    const built = buildRuns(parsed);
    const rev = newRev();
    await writeMonths(db, { full: true, puts: putsOf(built.texts), deletes: [], rev, n: parsed.length, runs: built.runs });
    const check = await readMonths(db);
    if (check.rev !== rev || !sameMonths(check, { runs: built.runs, texts: built.texts, n: parsed.length })) throw new Error('MIGRATION_MISMATCH');
    // Otra pestaña pudo cambiar las llamadas mientras se copiaba: se vuelve a empezar.
    const again = storage.getItem(key);
    if (again !== raw) { raw = again; if (typeof raw !== 'string') throw new Error('LEGACY_CALLS_REMOVED'); continue; }
    // Solo ahora, con todo comprobado, el marcador reemplaza a las llamadas viejas.
    storage.setItem(key, markerJson(rev, parsed.length));
    return { runs: built.runs, texts: check.texts, rev, n: parsed.length };
  }
  throw new Error('MIGRATION_RACE');
}

// Con marcador y las llamadas una por registro (4.1.1 o antes): fase 1 copia a 'months' y guarda el orden en un 'meta'
// aparte; se relee y compara; fase 2 cambia 'meta' al formato nuevo. El almacén viejo no se toca: si algo falla, sigue
// siendo el que manda.
async function migrateFromRecordStore(db, storage, key, marker) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const meta = await readMeta(db);
    if (meta && Array.isArray(meta.runs)) return loadMonths(db, storage, key, marker);
    const old = await loadVerified(db, storage, key, marker);
    const calls = old.records.map(record => JSON.parse(record.json));
    const built = buildRuns(calls, (_call, i) => old.records[i].json);
    const expected = { runs: built.runs, texts: built.texts, rev: old.rev, n: calls.length };
    // Fase 1 condicionada a que 'meta' siga siendo el viejo en esa rev (misma transacción): si otra pestaña ya migró, no se escribe nada y se vuelve a empezar.
    try {
      await writeMonths(db, { full: true, keepLegacy: true, expectLegacyRev: old.rev, puts: putsOf(built.texts), deletes: [], rev: old.rev, n: calls.length, runs: built.runs, metaId: PENDING_ID });
    } catch (error) { if (error?.message === 'MIGRATION_RACE') continue; throw error; }
    const check = await readMonths(db, PENDING_ID);
    if (check.rev !== old.rev || !sameMonths(check, expected)) throw new Error('MIGRATION_MISMATCH');
    try { await commitMigration(db, expected, old.rev); } catch (error) { if (error?.message === 'MIGRATION_RACE') continue; throw error; }
    return { runs: expected.runs, texts: check.texts, rev: old.rev, n: expected.n };
  }
  throw new Error('MIGRATION_RACE');
}

async function loadMonths(db, storage, key, marker) {
  const loaded = await readMonths(db);
  if (marker.n > 0 && loaded.n === 0) throw new Error('CALL_STORE_EMPTY');
  if (marker.rev === loaded.rev && marker.n !== loaded.n) throw new Error('CALL_STORE_INCONSISTENT');
  // Cierre entre la escritura confirmada y el marcador: lo confirmado manda.
  if (marker.rev !== loaded.rev) { try { storage.setItem(key, markerJson(loaded.rev, loaded.n)); } catch { /* se corrige en el próximo guardado */ } }
  return loaded;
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

// Almacén de siempre (un registro por llamada): solo se usa si la migración a meses no se pudo completar.
function createRecordStore(db, loaded) {
  let index = new Map();
  let order = [];
  // Cuenta cada vez que la lista de llamadas en memoria cambia de verdad (guardado, bajada de la nube o regreso por fallo).
  let changes = 0;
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
    changes++;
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
          if (job.restoreOnFailure) { index = job.previousIndex; order = job.previousOrder; changes++; }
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
    changeCount() { return changes; },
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

// Almacén por mes: la misma API de siempre (mode, count, snapshotCalls, stage, replaceAll, clear, whenIdle, setHooks).
function createMonthStore(db, loaded) {
  let texts = loaded.texts;
  let runs = loaded.runs;
  let total = loaded.n;
  // Cuenta cada vez que la lista de llamadas en memoria cambia de verdad (guardado, bajada de la nube o regreso por fallo).
  let changes = 0;
  let confirmedRev = loaded.rev || null;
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
    const built = buildRuns(list);
    const puts = [];
    for (const [key] of built.runs) {
      const json = built.texts.get(key);
      if (full || texts.get(key) !== json) puts.push({ id: key, json });
    }
    const deletes = full ? [] : [...texts.keys()].filter(key => !built.texts.has(key));
    if (!full && !puts.length && !deletes.length && sameRuns(runs, built.runs)) return null;
    const previous = { texts, runs, total };
    texts = built.texts;
    runs = built.runs;
    total = list.length;
    changes++;
    needsFull = false;
    const job = { full, puts, deletes, runs: built.runs, rev: newRev(), n: list.length, writeMarker: options.writeMarker || null,
      writeMarkerNow: options.marker !== false, waiter: options.waiter || null, previous, restoreOnFailure: options.restoreOnFailure === true,
      expectRev: undefined };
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
          job.expectRev = job.full ? undefined : confirmedRev;
          await writeMonths(db, job);
        } catch (error) {
          // Lo que seguía en la cola se calculó sobre un estado que no llegó a guardarse: se descarta.
          const dropped = queue.splice(0, queue.length);
          // Pestaña atrasada: NUNCA se reescribe todo encima de lo que guardó la otra; los guardados siguientes también abortan.
          if (error?.message === 'CALL_STORE_STALE') needsFull = false;
          else needsFull = !job.restoreOnFailure;
          if (job.restoreOnFailure) { texts = job.previous.texts; runs = job.previous.runs; total = job.previous.total; changes++; }
          dropped.forEach(item => item.waiter?.reject(error));
          if (!job.waiter && !failureReported) {
            failureReported = true;
            try { hooks.onFailure?.(error); } catch { /* nada */ }
          }
          break;
        }
        queue.shift();
        failureReported = false;
        confirmedRev = job.rev;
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
    count() { return total; },
    changeCount() { return changes; },
    snapshotCalls() {
      const out = [];
      for (const [key] of runs) for (const call of JSON.parse(texts.get(key))) out.push(call);
      return out;
    },
    setHooks(next) { hooks = { writeMarker: next?.writeMarker || null, onFailure: next?.onFailure || null }; },
    // Compara con lo último anotado y encola solo los meses que cambiaron. Devuelve al instante.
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

// Con marcador: formato por mes si ya está, si no se migra; si la migración falla, el almacén de siempre.
async function storeForMarker(db, storage, key, marker) {
  const meta = await readMeta(db);
  if (meta && Array.isArray(meta.runs)) return createMonthStore(db, await loadMonths(db, storage, key, marker));
  try {
    return createMonthStore(db, await migrateFromRecordStore(db, storage, key, marker));
  } catch {
    // Otra pestaña pudo terminar la migración mientras esta fallaba: su formato por mes manda y el almacén viejo ya está atrasado.
    // Si no se puede leer bien, el error sube y el modo es 'broken' (nunca se sigue con el viejo encima de lo migrado).
    const now = await readMeta(db);
    if (now && Array.isArray(now.runs)) return createMonthStore(db, await loadMonths(db, storage, key, marker));
    // Lo viejo no se tocó: si se lee bien, sigue mandando; si no, el error sube y el modo es 'broken'.
    return createRecordStore(db, await loadVerified(db, storage, key, marker));
  }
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
        return finish({ mode: 'idb', store: createMonthStore(db, loaded) });
      } catch (error) {
        // Si otra pestaña terminó la migración mientras tanto, se usa su resultado; si no, todo queda como estaba.
        marker = parseMarker(storage.getItem(key));
        if (!marker) { try { db.close(); } catch { /* nada */ } return finish({ mode: 'legacy', error }); }
      }
    }
    if (marker) return finish({ mode: 'idb', store: await storeForMarker(db, storage, key, marker) });
    // Sin llamadas guardadas: lo que haya quedado en la base sin marcador es de una cuenta ya cerrada.
    let rev = null;
    if (await hasLeftovers(db)) {
      rev = newRev();
      await writeMonths(db, { full: true, puts: [], deletes: [], rev, n: 0, runs: [] });
    }
    return finish({ mode: 'idb', store: createMonthStore(db, { runs: [], texts: new Map(), n: 0, rev }) });
  } catch (error) {
    try { db.close(); } catch { /* nada */ }
    return finish({ mode: marker ? 'broken' : 'legacy', error });
  }
}
