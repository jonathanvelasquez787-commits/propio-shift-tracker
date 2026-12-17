// Copias recuperables en IndexedDB, sin el tope de ~5 MB de localStorage.
//
// - 'heads': lo chico de cada copia { id, userId, createdAt, reason, meta, counts, fingerprint }.
//   Sirve para listar y comparar sin cargar ninguna copia pesada.
// - 'bodies': { id, json } con el paquete completo (state, calls, settings) como texto.
// - Una copia se escribe en UNA transacción (cabecera y cuerpo juntos): o queda entera o no queda.
// - Este módulo no tiene topes y nunca borra una copia por su cuenta; solo forget() la quita (cuenta eliminada).
// - Las copias que ya estaban en localStorage pasan aquí en la primera apertura. La clave vieja se
//   borra SOLO después de releer cada copia de IndexedDB y comprobar que es idéntica a la original.
// - Sin IndexedDB (o si la migración falla) todo sigue en localStorage como antes (modo 'legacy').
//
// boot.js y app-main.js son bundles separados: cada uno trae su copia de este módulo, así que el
// almacén en uso se comparte por una clave global del navegador.

const DB_NAME = 'propio-recovery-v1';
const DB_VERSION = 1;
const HEADS = 'heads';
const BODIES = 'bodies';
const OPEN_TIMEOUT_MS = 8000;
const SLOT = Symbol.for('propio.recoveryStore');

function shared() {
  const root = globalThis;
  if (!root[SLOT]) root[SLOT] = { store: null };
  return root[SLOT];
}

export function activeRecoveryStore() { return shared().store; }

export function countsOf(snapshot) {
  return {
    calls: Array.isArray(snapshot?.calls) ? snapshot.calls.length : 0,
    events: Array.isArray(snapshot?.state?.events) ? snapshot.state.events.length : 0,
  };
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
      if (!db.objectStoreNames.contains(HEADS)) db.createObjectStore(HEADS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BODIES)) db.createObjectStore(BODIES, { keyPath: 'id' });
    };
    request.onsuccess = () => done(resolve, request.result);
    request.onerror = () => done(reject, request.error || new Error('IDB_OPEN_FAILED'));
    request.onblocked = () => done(reject, new Error('IDB_BLOCKED'));
  });
}

function byTime(a, b) {
  const x = String(a.createdAt), y = String(b.createdAt);
  if (x !== y) return x < y ? -1 : 1;
  return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
}

function headOf(copy) {
  return {
    id: String(copy.id),
    userId: copy.userId,
    createdAt: copy.createdAt ?? new Date(0).toISOString(),
    reason: copy.reason ?? 'conflict-local',
    meta: copy.meta && typeof copy.meta === 'object' ? copy.meta : {},
    counts: copy.counts || countsOf(copy.snapshot),
    fingerprint: copy.fingerprint ?? null,
  };
}

// Cabecera y cuerpo de cada copia en la misma transacción.
async function writeEntries(db, entries) {
  const tx = db.transaction([HEADS, BODIES], 'readwrite');
  const done = finished(tx);
  done.catch(() => {});
  try {
    const heads = tx.objectStore(HEADS), bodies = tx.objectStore(BODIES);
    for (const { head, json } of entries) {
      bodies.put({ id: head.id, json });
      heads.put(head);
    }
  } catch (error) {
    try { tx.abort(); } catch { /* ya terminó */ }
    await done.catch(() => {});
    throw error;
  }
  await done;
}

async function readHeads(db) {
  const tx = db.transaction([HEADS], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const heads = await wrap(tx.objectStore(HEADS).getAll());
  await done;
  return heads;
}

async function readCopy(db, id) {
  const tx = db.transaction([HEADS, BODIES], 'readonly');
  const done = finished(tx);
  done.catch(() => {});
  const [head, body] = await Promise.all([wrap(tx.objectStore(HEADS).get(id)), wrap(tx.objectStore(BODIES).get(id))]);
  await done;
  return { head: head || null, body: body || null };
}

function createStore(db) {
  const store = {
    mode: 'idb',
    // Cabeceras de las copias de una cuenta, de la más vieja a la más nueva. No cargan ningún paquete.
    async heads(userId) {
      return (await readHeads(db)).filter(head => head.userId === userId).sort(byTime);
    },
    // La copia completa (con su paquete) o null.
    async get(id) {
      const { head, body } = await readCopy(db, String(id));
      if (!head || !body || typeof body.json !== 'string') return null;
      return { ...head, snapshot: JSON.parse(body.json) };
    },
    // `json` es el paquete ya convertido a texto: quien llama lo congela ANTES de esperar nada.
    async put(copy) {
      await writeEntries(db, [{ head: headOf(copy), json: copy.json ?? JSON.stringify(copy.snapshot) }]);
    },
    // Cambia el motivo de las copias de una cuenta (por ejemplo 'account-switch' → 'recovered-account').
    async retag(userId, from, to) {
      const matching = (await readHeads(db)).filter(head => head.userId === userId && head.reason === from);
      if (!matching.length) return;
      const tx = db.transaction([HEADS], 'readwrite');
      const done = finished(tx);
      done.catch(() => {});
      try { for (const head of matching) tx.objectStore(HEADS).put({ ...head, reason: to }); }
      catch (error) { try { tx.abort(); } catch { /* ya terminó */ } await done.catch(() => {}); throw error; }
      await done;
    },
    // Solo al eliminar la cuenta: quita las copias de esa cuenta y de nadie más.
    async forget(userId) {
      const own = (await readHeads(db)).filter(head => head.userId === userId);
      if (!own.length) return;
      const tx = db.transaction([HEADS, BODIES], 'readwrite');
      const done = finished(tx);
      done.catch(() => {});
      try { for (const head of own) { tx.objectStore(HEADS).delete(head.id); tx.objectStore(BODIES).delete(head.id); } }
      catch (error) { try { tx.abort(); } catch { /* ya terminó */ } await done.catch(() => {}); throw error; }
      await done;
    },
  };
  db.onversionchange = () => { try { db.close(); } catch { /* nada */ } };
  return store;
}

// Pasa las copias de localStorage a IndexedDB sin perder ninguna: se escriben todas en una
// transacción, se releen una por una y solo si coinciden se borra la clave vieja.
async function migrateLegacy(db, storage, key) {
  let raw = storage.getItem(key);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (typeof raw !== 'string') return;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return; } // ilegible: se deja intacto, no se toca
    if (!Array.isArray(parsed)) return;
    // Son las que la lista vieja mostraba: con dueño y con paquete.
    const entries = parsed.filter(copy => copy && typeof copy === 'object' && copy.userId && copy.snapshot)
      .map((copy, i) => ({ head: headOf({ ...copy, id: copy.id ?? `migrada-${i}` }), json: JSON.stringify(copy.snapshot) }));
    if (entries.length) {
      await writeEntries(db, entries);
      for (const { head, json } of entries) {
        const { head: savedHead, body } = await readCopy(db, head.id);
        if (!savedHead || !body || body.json !== json || savedHead.userId !== head.userId) throw new Error('RECOVERY_MIGRATION_MISMATCH');
      }
    }
    // Otra pestaña pudo guardar una copia mientras tanto: se vuelve a empezar con lo nuevo.
    const again = storage.getItem(key);
    if (again !== raw) { raw = again; continue; }
    storage.removeItem(key);
    return;
  }
  throw new Error('RECOVERY_MIGRATION_RACE');
}

export async function initRecoveryStore({ key, idb = globalThis.indexedDB, storage = globalThis.localStorage } = {}) {
  const slot = shared();
  const finish = (result) => { slot.store = result.store || null; return result; };
  slot.store = null;
  if (!idb) return finish({ mode: 'legacy' });
  let db;
  try { db = await openDb(idb); } catch (error) { return finish({ mode: 'legacy', error }); }
  try {
    await migrateLegacy(db, storage, key);
    return finish({ mode: 'idb', store: createStore(db) });
  } catch (error) {
    try { db.close(); } catch { /* nada */ }
    return finish({ mode: 'legacy', error });
  }
}
