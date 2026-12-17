import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { initRecoveryStore, activeRecoveryStore } from '../js/recovery-store.js';
import { activeCallStore, callStoreBroken } from '../js/call-store.js';

const KEY = 'propio_recovery_copies_v1';
const NO_ROOM_FOR_COPY = 'No hay espacio para conservar la copia anterior. Exporta tu JSON antes de reemplazar datos o cambiar de cuenta.';

const makeCalls = (count, start = 0) => Array.from({ length: count }, (_, i) => ({
  id: `c${start + i}`, customerId: '', pay: '0.60', startISO: `2026-11-${String(1 + ((start + i) % 28)).padStart(2, '0')}T10:00:00.000Z`,
}));

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { values, getItem: key => (values.has(key) ? values.get(key) : null), setItem: (key, value) => { values.set(key, String(value)); }, removeItem: key => { values.delete(key); } };
}

// IndexedDB mínima con varios almacenes: cada transacción trabaja sobre una copia y solo se confirma si no falló.
function fakeIndexedDB() {
  const fake = { committed: { heads: new Map(), bodies: new Map() }, failWrites: false, corruptBodies: false, transactions: 0 };
  const stores = new Set();
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore: name => { stores.add(name); },
    close() {},
    onversionchange: null,
    transaction(_names, mode) {
      fake.transactions++;
      const writing = mode === 'readwrite';
      const draft = { heads: new Map(fake.committed.heads), bodies: new Map(fake.committed.bodies) };
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null, aborted: false,
        abort() { tx.aborted = true; setTimeout(() => tx.onabort?.(), 0); },
        objectStore(name) {
          const data = draft[name];
          const run = (apply) => {
            const request = { result: undefined, error: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              if (tx.aborted) return;
              try { request.result = apply(); request.onsuccess?.(); } catch (error) {
                request.error = error; tx.error = error; tx.aborted = true;
                request.onerror?.();
                setTimeout(() => tx.onabort?.(), 0);
              }
            });
            return request;
          };
          return {
            put: record => run(() => {
              if (writing && fake.failWrites) throw new DOMException('sin espacio', 'QuotaExceededError');
              data.set(record.id, JSON.parse(JSON.stringify(record)));
            }),
            delete: id => run(() => { data.delete(id); }),
            get: id => run(() => (data.has(id) ? JSON.parse(JSON.stringify(data.get(id))) : undefined)),
            getAll: () => run(() => [...data.values()].map(record => JSON.parse(JSON.stringify(record)))),
          };
        } };
      setTimeout(() => {
        if (tx.aborted) return;
        if (writing) {
          if (fake.corruptBodies) for (const [id, record] of draft.bodies) draft.bodies.set(id, { ...record, json: `${record.json} ` });
          fake.committed.heads = draft.heads;
          fake.committed.bodies = draft.bodies;
        }
        tx.oncomplete?.();
      }, 0);
      return tx;
    },
  };
  fake.idb = {
    open() {
      const request = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      setTimeout(() => {
        if (!stores.size) { stores.add('heads'); stores.add('bodies'); request.onupgradeneeded?.(); }
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
  return fake;
}

const legacyCopy = (id, userId, calls, reason = 'conflict-local') => ({
  id, userId, createdAt: `2026-12-1${id.length}T10:00:00.000Z`, reason, meta: { userId, dirty: true },
  snapshot: { state: { events: [{ id: `e-${id}` }] }, calls, settings: { rate: 0.12 } },
});
const newEnv = (legacy = null) => ({ fake: fakeIndexedDB(), storage: fakeStorage(legacy ? { [KEY]: JSON.stringify(legacy) } : {}) });
const open = env => initRecoveryStore({ key: KEY, idb: env.fake.idb, storage: env.storage });

const syncSource = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?$/gm, '')
  .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
  .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');

function syncHarness(env, { withStore = true, globals = {} } = {}) {
  const context = vm.createContext({ ui, translateText, translateMarkup, displayLocale,
    applySavedColors() {}, normalizeLanguage() {}, saveLanguagePreference() {}, readPendingLoginLanguage() {}, clearPendingLoginLanguage() {},
    activeCallStore: () => null, callStoreBroken: () => false,
    activeRecoveryStore: withStore ? activeRecoveryStore : () => null, countsOf: (snapshot) => ({
      calls: Array.isArray(snapshot?.calls) ? snapshot.calls.length : 0,
      events: Array.isArray(snapshot?.state?.events) ? snapshot.state.events.length : 0 }),
    Date, Math, JSON, Map, Set, Promise, Error, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window: { localStorage: env.storage, sessionStorage: fakeStorage() },
    setTimeout: () => 1, clearTimeout() {},
    getSupabase: () => ({ rpc: async () => ({ data: null, error: null }),
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }), ...globals });
  vm.runInContext(syncSource, context);
  return code => vm.runInContext(code, context);
}

test('sin IndexedDB las copias siguen en localStorage como antes', async () => {
  const storage = fakeStorage({ [KEY]: JSON.stringify([legacyCopy('a', 'u1', makeCalls(2))]) });
  const raw = storage.getItem(KEY);
  const result = await initRecoveryStore({ key: KEY, idb: null, storage });
  assert.equal(result.mode, 'legacy');
  assert.equal(activeRecoveryStore(), null);
  assert.equal(storage.getItem(KEY), raw);
});

test('al abrir la primera vez las copias de localStorage pasan a IndexedDB sin perder ninguna', async () => {
  const copies = [legacyCopy('a', 'u1', makeCalls(3)), legacyCopy('bb', 'u1', makeCalls(5), 'account-switch'), legacyCopy('c', 'u2', makeCalls(1))];
  const env = newEnv(copies);
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.equal(env.storage.getItem(KEY), null);
  const own = await result.store.heads('u1');
  assert.deepEqual(own.map(head => head.id), ['a', 'bb']);
  assert.deepEqual(own.map(head => head.counts), [{ calls: 3, events: 1 }, { calls: 5, events: 1 }]);
  assert.deepEqual(own.map(head => head.reason), ['conflict-local', 'account-switch']);
  for (const copy of copies) {
    const stored = await result.store.get(copy.id);
    assert.equal(JSON.stringify(stored.snapshot), JSON.stringify(copy.snapshot));
    assert.equal(stored.userId, copy.userId);
    assert.deepEqual(stored.meta, copy.meta);
  }
  assert.equal((await result.store.heads('u2')).length, 1);
});

test('si la copia releída no coincide la migración se cancela y localStorage queda intacto', async () => {
  const env = newEnv([legacyCopy('a', 'u1', makeCalls(2))]);
  env.fake.corruptBodies = true;
  const raw = env.storage.getItem(KEY);
  const result = await open(env);
  assert.equal(result.mode, 'legacy');
  assert.equal(activeRecoveryStore(), null);
  assert.equal(env.storage.getItem(KEY), raw);
});

test('si IndexedDB no tiene espacio al migrar, las copias siguen en localStorage', async () => {
  const env = newEnv([legacyCopy('a', 'u1', makeCalls(2))]);
  env.fake.failWrites = true;
  const raw = env.storage.getItem(KEY);
  const result = await open(env);
  assert.equal(result.mode, 'legacy');
  assert.equal(env.storage.getItem(KEY), raw);
});

test('una copia grande entra sin tope y no se borra ninguna', async () => {
  const env = newEnv();
  await open(env);
  // Cada copia pesa ~6.5 MB de texto: sola ya pasa el tope de localStorage (~5 MB).
  const big = count => makeCalls(count).map(call => ({ ...call, note: 'x'.repeat(1500) }));
  const run = syncHarness(env, { globals: { big } });
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await run(`preserveRecoveryCopy('u1', { state: { n: ${i} }, calls: big(${4000 + i}), settings: {} }, 'before-import', { userId: 'u1' })`));
  assert.equal(new Set(ids).size, 4);
  const heads = await run("listRecoveryCopies('u1')");
  assert.equal(heads.length, 4);
  assert.deepEqual(heads.map(head => head.counts.calls), [4000, 4001, 4002, 4003]);
  assert.ok(heads.every(head => head.snapshot === undefined), 'la lista no carga los paquetes');
  assert.equal(env.fake.committed.bodies.size, 4);
  const [first] = env.fake.committed.bodies.values();
  assert.ok(first.json.length > 5 * 1024 * 1024, 'una sola copia ya supera el tope de localStorage');
  assert.equal(env.storage.getItem(KEY), null);
});

test('guardar la misma copia dos veces con el mismo motivo no la duplica', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  const snapshot = JSON.stringify({ state: { a: 1 }, calls: makeCalls(3), settings: { b: 2 } });
  const first = await run(`preserveRecoveryCopy('u1', ${snapshot}, 'before-import', { userId: 'u1' })`);
  const again = await run(`preserveRecoveryCopy('u1', ${snapshot}, 'before-import', { userId: 'u1' })`);
  const other = await run(`preserveRecoveryCopy('u1', ${snapshot}, 'before-reset', { userId: 'u1' })`);
  assert.equal(again, first);
  assert.notEqual(other, first);
  assert.equal((await run("listRecoveryCopies('u1')")).length, 2);
});

test('la copia queda congelada al pedirla aunque los datos cambien mientras se escribe', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  run("var live = { state: { v: 1 }, calls: [{ id: 'x' }], settings: {} }");
  const pending = run("preserveRecoveryCopy('u1', live, 'before-import', { userId: 'u1' })");
  run("live.calls.push({ id: 'late' }); live.state.v = 2");
  const id = await pending;
  const copy = await run(`getRecoveryCopy('${id}', 'u1')`);
  assert.deepEqual(JSON.parse(JSON.stringify(copy.snapshot)), { state: { v: 1 }, calls: [{ id: 'x' }], settings: {} });
});

test('si IndexedDB no tiene espacio avisa con el mensaje de siempre y no guarda nada', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  env.fake.failWrites = true;
  await assert.rejects(run("preserveRecoveryCopy('u1', { state: {}, calls: [{ id: 'k' }], settings: {} }, 'before-import', { userId: 'u1' })"),
    { message: translateText(NO_ROOM_FOR_COPY) });
  env.fake.failWrites = false;
  assert.equal((await run("listRecoveryCopies('u1')")).length, 0);
  assert.equal(env.fake.committed.bodies.size, 0);
});

test('las copias de otra cuenta no se ven ni se piden y forget solo quita las de esa cuenta', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  const mine = await run("preserveRecoveryCopy('u1', { state: {}, calls: [{ id: 'a' }], settings: {} }, 'before-import', { userId: 'u1' })");
  const theirs = await run("preserveRecoveryCopy('u2', { state: {}, calls: [{ id: 'b' }], settings: {} }, 'before-import', { userId: 'u2' })");
  assert.equal(await run(`getRecoveryCopy('${theirs}', 'u1')`), null);
  assert.equal((await run("listRecoveryCopies('u1')")).length, 1);
  await run("forgetRecoveryCopies('u1')");
  assert.equal((await run("listRecoveryCopies('u1')")).length, 0);
  assert.equal((await run("listRecoveryCopies('u2')")).length, 1);
  assert.equal(await run(`getRecoveryCopy('${mine}', 'u1')`), null);
  assert.equal(env.fake.committed.bodies.size, 1);
});

test('restaurar una copia guarda antes lo de ahora y devuelve el paquete elegido', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  run("adoptLocal('u1'); writeLocalSnapshot({ state: { now: true }, calls: [{ id: 'now' }], settings: {} })");
  const id = await run("preserveRecoveryCopy('u1', { state: { old: true }, calls: [{ id: 'old' }], settings: {} }, 'conflict-cloud', { userId: 'u1' })");
  await run(`restoreRecoveryCopy('${id}', 'u1')`);
  assert.equal(run('readLocalSnapshot().calls[0].id'), 'old');
  const heads = await run("listRecoveryCopies('u1')");
  assert.deepEqual(heads.map(head => head.reason), ['conflict-cloud', 'before-restore']);
  const before = await run(`getRecoveryCopy('${heads[1].id}', 'u1')`);
  assert.equal(before.snapshot.calls[0].id, 'now');
});

test('adoptCloud espera a que la copia de lo local quede escrita antes de reemplazarlo', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  run("adoptLocal('u1'); writeLocalSnapshot({ state: {}, calls: [{ id: 'solo-local' }], settings: {} })");
  const done = run("adoptCloud({ state: {}, calls: [], settings: {}, updated_at: 'nube' }, 'u1')");
  assert.ok(done && typeof done.then === 'function');
  assert.equal(run('readLocalSnapshot().calls[0].id'), 'solo-local', 'aún no se reemplazó');
  await done;
  assert.equal(run('readLocalSnapshot().calls.length'), 0);
  const [head] = await run("listRecoveryCopies('u1')");
  assert.equal((await run(`getRecoveryCopy('${head.id}', 'u1')`)).snapshot.calls[0].id, 'solo-local');
});

test('adoptCloud no reemplaza lo local si la copia no se pudo guardar', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  run("adoptLocal('u1'); writeLocalSnapshot({ state: {}, calls: [{ id: 'keep' }], settings: {} })");
  env.fake.failWrites = true;
  await assert.rejects(run("adoptCloud({ state: {}, calls: [], settings: {}, updated_at: 'nube' }, 'u1')"), { message: translateText(NO_ROOM_FOR_COPY) });
  assert.equal(run('readLocalSnapshot().calls[0].id'), 'keep');
});

test('resetForUser guarda lo de la otra cuenta antes de borrarlo y resolveBoot lo devuelve a su dueño', async () => {
  const env = newEnv();
  await open(env);
  const run = syncHarness(env);
  run("adoptLocal('A'); writeLocalSnapshot({ state: { work: true }, calls: [{ id: 'A-only' }], settings: {} })");
  await run("resetForUser('B')");
  assert.equal(run('readLocalSnapshot().calls.length'), 0);
  assert.equal((await run("listRecoveryCopies('A')")).length, 1);
  run("setAccessToken('token-A', 'A')");
  await run("resolveBoot('A')");
  assert.equal(run('readLocalSnapshot().calls[0].id'), 'A-only');
  assert.equal((await run("listRecoveryCopies('A')"))[0].reason, 'recovered-account');
});

test('sin almacén de copias adoptCloud y resetForUser siguen siendo síncronos', () => {
  const env = newEnv();
  const run = syncHarness(env, { withStore: false });
  run("adoptLocal('A'); writeLocalSnapshot({ state: {}, calls: [{ id: 'only-local' }], settings: {} })");
  const result = run("adoptCloud({ state: {}, calls: [], settings: {}, updated_at: 'nube' }, 'A')");
  assert.equal(result, undefined);
  assert.equal(run("listRecoveryCopies('A').length"), 1);
  assert.equal(run("resetForUser('B')"), undefined);
});
