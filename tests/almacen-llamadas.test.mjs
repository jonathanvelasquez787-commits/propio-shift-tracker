import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { applySavedColors } from '../js/appearance-colors.js';
import { LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from '../js/language-preference.js';
import { initCallStore, activeCallStore, callStoreBroken, monthOfCall } from '../js/call-store.js';

const KEY = 'propio_shift_tracker_calls_es_v4';
const STATE_KEY = 'propio_shift_tracker_state_es_v4';
const SETTINGS_KEY = 'propio_shift_tracker_settings_es_v1';

const makeCalls = (count, start = 0) => Array.from({ length: count }, (_, i) => ({
  id: `c${start + i}`, customerId: String(1000 + start + i), pay: '1.44', startISO: `2026-11-${String(1 + ((start + i) % 28)).padStart(2, '0')}T10:00:00.000Z`,
}));

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { values, getItem: key => (values.has(key) ? values.get(key) : null), setItem: (key, value) => { values.set(key, String(value)); }, removeItem: key => { values.delete(key); } };
}

// IndexedDB mínima: cada transacción trabaja sobre una copia y solo se confirma si no falló (todo o nada).
function fakeIndexedDB() {
  const fake = { committed: { calls: new Map(), months: new Map(), meta: new Map() }, log: [], failWrites: false, corrupt: false, afterFirstCommit: null, beforeNextWrite: null, transactions: 0, version: 0, opens: [] };
  const stores = new Set();
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore: name => { stores.add(name); },
    close() {},
    onversionchange: null,
    transaction(_names, mode) {
      fake.transactions++;
      const writing = mode === 'readwrite';
      const failNow = writing && fake.failWrites;
      // Una sola vez, justo antes de que empiece la próxima escritura: aquí «otra pestaña» cambia la base entre lo que esta leyó y lo que va a escribir.
      if (writing && fake.beforeNextWrite) { const hook = fake.beforeNextWrite; fake.beforeNextWrite = null; hook(); }
      const draft = { calls: new Map(fake.committed.calls), months: new Map(fake.committed.months), meta: new Map(fake.committed.meta) };
      const ops = [];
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
              if (failNow) throw new DOMException('sin espacio', 'QuotaExceededError');
              data.set(record.id, { ...record });
              ops.push(`put:${record.id}`);
            }),
            delete: id => run(() => { data.delete(id); ops.push(`delete:${id}`); }),
            clear: () => run(() => { data.clear(); ops.push('clear'); }),
            get: id => run(() => (data.has(id) ? { ...data.get(id) } : undefined)),
            getAll: () => run(() => [...data.values()].map(record => ({ ...record }))),
          };
        } };
      setTimeout(() => {
        if (tx.aborted) return;
        if (writing) {
          if (fake.corrupt) for (const [id, record] of draft.months) { draft.months.set(id, { ...record, json: `${record.json} ` }); break; }
          fake.committed.calls = draft.calls;
          fake.committed.months = draft.months;
          fake.committed.meta = draft.meta;
          fake.log.push(ops);
        }
        tx.oncomplete?.();
        if (writing && fake.afterFirstCommit) { const hook = fake.afterFirstCommit; fake.afterFirstCommit = null; hook(); }
      }, 0);
      return tx;
    },
  };
  fake.idb = {
    open(_name, version = 1) {
      const request = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      fake.opens.push(version);
      setTimeout(() => {
        if (version < fake.version) { request.error = new DOMException('versión más vieja', 'VersionError'); request.onerror?.(); return; }
        if (version > fake.version) {
          // Una base creada por la versión 1 solo trae 'calls' y 'meta'; la 2 agrega 'months'.
          if (fake.version === 0 && version === 1) { stores.add('calls'); stores.add('meta'); }
          else if (fake.version === 0) { stores.add('calls'); stores.add('meta'); stores.add('months'); }
          else stores.add('months');
          fake.version = version;
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
  // Deja la base como la dejaba la 4.1.1 o antes: versión 1, una llamada por registro en 'calls'.
  fake.seedRecordFormat = (list, rev) => {
    stores.add('calls'); stores.add('meta'); fake.version = 1;
    list.forEach((call, i) => fake.committed.calls.set(call.id, { id: call.id, o: i, json: JSON.stringify(call) }));
    fake.committed.meta.set('state', { id: 'state', rev, n: list.length });
  };
  return fake;
}

const markerOf = storage => JSON.parse(storage.getItem(KEY));
const open = (env, extra = {}) => initCallStore({ key: KEY, idb: env.fake.idb, storage: env.storage, ...extra });
const newEnv = (legacyCalls = null) => ({ fake: fakeIndexedDB(), storage: fakeStorage(legacyCalls ? { [KEY]: JSON.stringify(legacyCalls) } : {}) });

test('sin IndexedDB las llamadas siguen en localStorage como antes', async () => {
  const storage = fakeStorage({ [KEY]: JSON.stringify(makeCalls(3)) });
  const raw = storage.getItem(KEY);
  const result = await initCallStore({ key: KEY, idb: null, storage });
  assert.equal(result.mode, 'legacy');
  assert.equal(activeCallStore(), null);
  assert.equal(callStoreBroken(), false);
  assert.equal(storage.getItem(KEY), raw);
});

test('al abrir la primera vez las llamadas pasan a IndexedDB y localStorage queda con un marcador', async () => {
  const env = newEnv(makeCalls(5));
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.equal(activeCallStore(), result.store);
  assert.deepEqual(result.store.snapshotCalls(), makeCalls(5));
  assert.equal(env.fake.committed.months.size, 1, 'cinco llamadas del mismo mes = un solo registro');
  assert.equal(env.fake.committed.calls.size, 0, 'el formato viejo no se usa en una apertura nueva');
  const marker = markerOf(env.storage);
  assert.equal(marker.idb, 1);
  assert.equal(marker.n, 5);
  assert.ok(env.storage.getItem(KEY).length < 100, 'localStorage ya no carga las llamadas');
});

// Llamadas repartidas en meses distintos (a 10 años serían 121 tramos): dos por mes, de 2026-09 a 2026-11.
const monthCalls = (months, per = 2) => months.flatMap((month, m) => Array.from({ length: per }, (_, i) => ({
  id: `${month}-${i}`, pay: '1.44', startISO: `${month}-${String(10 + i).padStart(2, '0')}T10:00:00.000Z`, m,
})));

test('guardar una llamada nueva, editar una o borrar una escribe solo el mes que cambió', async () => {
  const env = newEnv(monthCalls(['2026-09', '2026-10', '2026-11']));
  const { store } = await open(env);
  store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json) });
  const last = () => env.fake.log.at(-1).filter(op => op !== 'put:state');
  assert.equal(env.fake.committed.months.size, 3);
  const calls = [...monthCalls(['2026-09', '2026-10', '2026-11']), { id: 'nueva', startISO: '2026-11-20T10:00:00.000Z' }];
  store.stage(calls); await store.whenIdle();
  assert.deepEqual(last(), ['put:2026-11']);
  assert.equal(markerOf(env.storage).n, 7);
  const edited = calls.map(call => (call.id === '2026-10-1' ? { ...call, pay: '9.99' } : call));
  store.stage(edited); await store.whenIdle();
  assert.deepEqual(last(), ['put:2026-10']);
  const before = env.fake.log.length;
  store.stage(edited); await store.whenIdle();
  assert.equal(env.fake.log.length, before, 'sin cambios no se escribe nada');
  store.stage(edited.slice(0, 6)); await store.whenIdle();
  assert.deepEqual(last(), ['put:2026-11']);
  assert.equal(markerOf(env.storage).n, 6);
  store.stage(edited.slice(0, 4)); await store.whenIdle();
  assert.deepEqual(last(), ['delete:2026-11']);
  assert.equal(env.fake.committed.months.size, 2);
});

test('el orden de las llamadas se conserva al reabrir', async () => {
  const env = newEnv(makeCalls(4));
  const { store } = await open(env);
  const inserted = [...makeCalls(2), { id: 'medio', pay: '5.00' }, ...makeCalls(2, 2)];
  store.stage(inserted); await store.whenIdle();
  const reopened = await open(env);
  assert.deepEqual(reopened.store.snapshotCalls().map(call => call.id), ['c0', 'c1', 'medio', 'c2', 'c3']);
  assert.deepEqual(reopened.store.snapshotCalls(), inserted);
});

test('dos llamadas con el mismo id o sin id no se pierden', async () => {
  const list = [{ id: 'a', x: 1 }, { id: 'a', x: 2 }, { x: 3 }, { x: 4 }, { id: '', x: 5 }];
  const env = newEnv(list);
  const { store } = await open(env);
  assert.deepEqual(store.snapshotCalls(), list);
  store.stage([...list, { id: 'a', x: 6 }]); await store.whenIdle();
  const reopened = await open(env);
  assert.deepEqual(reopened.store.snapshotCalls(), [...list, { id: 'a', x: 6 }]);
});

test('si el guardado falla avisa una vez y el siguiente guardado reescribe todo', async () => {
  const env = newEnv(makeCalls(3));
  const { store } = await open(env);
  const failures = [];
  store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json), onFailure: error => failures.push(error) });
  const markerBefore = env.storage.getItem(KEY);
  env.fake.failWrites = true;
  const calls = [...makeCalls(3), ...makeCalls(1, 3)];
  store.stage(calls);
  store.stage([...calls, ...makeCalls(1, 4)]);
  await store.whenIdle();
  assert.equal(failures.length, 1, 'un solo aviso aunque haya varios guardados en cola');
  assert.equal(env.fake.committed.months.size, 1, 'la base sigue como estaba');
  assert.equal(JSON.parse(env.fake.committed.months.get('2026-11').json).length, 3);
  assert.equal(env.storage.getItem(KEY), markerBefore);
  env.fake.failWrites = false;
  const final = [...calls, ...makeCalls(1, 4)];
  store.stage(final); await store.whenIdle();
  assert.equal(env.fake.log.at(-1)[0], 'clear', 'tras un fallo se reescribe todo');
  assert.equal(JSON.parse(env.fake.committed.months.get('2026-11').json).length, 5);
  assert.equal(markerOf(env.storage).n, 5);
  assert.deepEqual((await open(env)).store.snapshotCalls(), final);
  assert.equal(failures.length, 1);
});

test('bajar datos de la nube es atómico: si falla quedan las llamadas anteriores', async () => {
  const env = newEnv(makeCalls(3));
  const { store } = await open(env);
  env.fake.failWrites = true;
  await assert.rejects(store.replaceAll(makeCalls(10)));
  env.fake.failWrites = false;
  assert.deepEqual(store.snapshotCalls(), makeCalls(3));
  assert.equal(JSON.parse(env.fake.committed.months.get('2026-11').json).length, 3);
  assert.equal(markerOf(env.storage).n, 3);
  assert.deepEqual((await open(env)).store.snapshotCalls(), makeCalls(3));
  const markers = [];
  await store.replaceAll(makeCalls(2, 20), { writeMarker: json => { markers.push(json); env.storage.setItem(KEY, json); } });
  assert.equal(markers.length, 1);
  assert.equal(JSON.parse(markers[0]).n, 2);
  assert.deepEqual((await open(env)).store.snapshotCalls(), makeCalls(2, 20));
});

test('con marcador y base vacía no arranca y nunca devuelve cero llamadas', async () => {
  const env = newEnv();
  env.storage.setItem(KEY, JSON.stringify({ idb: 1, rev: 'x', n: 3 }));
  const result = await open(env);
  assert.equal(result.mode, 'broken');
  assert.equal(callStoreBroken(), true);
  assert.equal(activeCallStore(), null);
  // Base con registro de estado pero sin llamadas, y el marcador diciendo que había 3.
  const env2 = newEnv(makeCalls(3));
  await open(env2);
  env2.fake.committed.months = new Map();
  env2.fake.committed.meta.set('state', { id: 'state', rev: 'otro', n: 0, runs: [] });
  assert.equal((await open(env2)).mode, 'broken');
  // Sin IndexedDB pero con marcador: tampoco se lee como si no hubiera llamadas.
  const env3 = newEnv();
  env3.storage.setItem(KEY, JSON.stringify({ idb: 1, rev: 'x', n: 3 }));
  assert.equal((await initCallStore({ key: KEY, idb: null, storage: env3.storage })).mode, 'broken');
  assert.equal(callStoreBroken(), true);
});

test('si la copia no coincide la migración se cancela y localStorage queda intacto', async () => {
  const env = newEnv(makeCalls(4));
  const raw = env.storage.getItem(KEY);
  env.fake.corrupt = true;
  const result = await open(env);
  assert.equal(result.mode, 'legacy');
  assert.equal(activeCallStore(), null);
  assert.equal(env.storage.getItem(KEY), raw);
});

test('si otra pestaña cambia las llamadas durante la copia se vuelve a empezar', async () => {
  const env = newEnv(makeCalls(4));
  env.fake.afterFirstCommit = () => env.storage.setItem(KEY, JSON.stringify(makeCalls(7)));
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.deepEqual(result.store.snapshotCalls(), makeCalls(7));
  assert.equal(markerOf(env.storage).n, 7);
});

test('cada guardado cambia el marcador para que otras pestañas lo noten', async () => {
  const env = newEnv(makeCalls(2));
  const { store } = await open(env);
  const seen = new Set([env.storage.getItem(KEY)]);
  store.setHooks({ writeMarker: (json) => { env.storage.setItem(KEY, json); seen.add(json); } });
  let calls = makeCalls(2);
  for (let i = 0; i < 3; i++) {
    calls = [...calls, ...makeCalls(1, 2 + i)];
    store.stage(calls); await store.whenIdle();
  }
  assert.equal(seen.size, 4, 'el marcador de la apertura y uno distinto por cada guardado');
});

test('varios guardados seguidos dejan un solo marcador con el último estado', async () => {
  const env = newEnv(makeCalls(2));
  const { store } = await open(env);
  const markers = [];
  store.setHooks({ writeMarker: json => { markers.push(JSON.parse(json)); env.storage.setItem(KEY, json); } });
  store.stage([...makeCalls(2), ...makeCalls(1, 2)]);
  store.stage([...makeCalls(2), ...makeCalls(2, 2)]);
  store.stage([...makeCalls(2), ...makeCalls(3, 2)]);
  await store.whenIdle();
  assert.equal(markers.length, 1);
  assert.equal(markers[0].n, 5);
  assert.equal(markerOf(env.storage).n, 5);
});

test('si el cierre llega entre lo escrito y el marcador se acepta lo escrito', async () => {
  const env = newEnv(makeCalls(3));
  const { store } = await open(env);
  const oldMarker = env.storage.getItem(KEY);
  store.stage([...makeCalls(3), ...makeCalls(2, 3)]); await store.whenIdle();
  env.storage.setItem(KEY, oldMarker);
  const reopened = await open(env);
  assert.equal(reopened.mode, 'idb');
  assert.equal(reopened.store.count(), 5);
  assert.equal(markerOf(env.storage).n, 5);
});

test('sin marcador ni llamadas guardadas lo que quedó en la base de una cuenta anterior se descarta', async () => {
  const env = newEnv(makeCalls(3));
  await open(env);
  env.storage.removeItem(KEY);
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.equal(result.store.count(), 0);
  await result.store.whenIdle();
  assert.equal(env.fake.committed.months.size, 0);
  assert.equal(env.fake.committed.calls.size, 0);
});

const recordFormat = (env, list, rev = 'viejo') => {
  env.fake.seedRecordFormat(list, rev);
  env.storage.setItem(KEY, JSON.stringify({ idb: 1, rev, n: list.length }));
};
const SEP_NOV = ['2026-09', '2026-10', '2026-11'];

test('el mes de una llamada sale de su startISO y sin fecha válida cae en 1970-01', () => {
  assert.equal(monthOfCall({ startISO: '2026-11-30T23:59:59.000Z' }), '2026-11');
  assert.equal(monthOfCall({ startISO: '2017-01-01T00:00:00.000Z' }), '2017-01');
  assert.equal(monthOfCall({ startISO: '2026-11' }), '2026-11');
  for (const call of [{}, { startISO: '' }, { startISO: 'ayer' }, { startISO: '2026-13-01T00:00:00Z' }, { startISO: '1969-12-31T23:00:00Z' }, { startISO: 12 }, null, undefined, 'texto', 5]) {
    assert.equal(monthOfCall(call), '1970-01', `sin fecha válida: ${JSON.stringify(call)}`);
  }
});

test('las llamadas del formato viejo (una por registro) se copian por mes sin borrar lo viejo y con el mismo marcador', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(); recordFormat(env, list);
  const markerBefore = env.storage.getItem(KEY);
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.deepEqual(result.store.snapshotCalls(), list);
  assert.equal(env.fake.committed.months.size, 3);
  assert.equal(env.fake.committed.calls.size, list.length, 'el almacén viejo no se borra');
  assert.equal(env.storage.getItem(KEY), markerBefore, 'el marcador conserva su forma y su rev');
  const meta = env.fake.committed.meta.get('state');
  assert.deepEqual(meta.runs, [['2026-09', 2], ['2026-10', 2], ['2026-11', 2]]);
  assert.equal(meta.n, 6);
  assert.equal(env.fake.committed.meta.has('months-pending'), false, 'la fase 1 no deja su registro aparte');
  const writes = env.fake.log.length;
  const reopened = await open(env);
  assert.deepEqual(reopened.store.snapshotCalls(), list);
  assert.equal(env.fake.log.length, writes, 'al reabrir ya no migra ni escribe');
});

test('si la copia por mes no coincide se sigue con el almacén de siempre y nunca hay cero llamadas', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(); recordFormat(env, list);
  env.fake.corrupt = true;
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.deepEqual(result.store.snapshotCalls(), list);
  assert.equal(env.fake.committed.meta.get('state').runs, undefined, 'meta sigue en el formato de siempre');
  assert.equal(env.fake.committed.calls.size, list.length);
  // Se puede seguir guardando como antes y, cuando la base ya deja escribir bien, la siguiente apertura migra.
  env.fake.corrupt = false;
  const extra = { id: 'extra', startISO: '2026-11-25T10:00:00.000Z' };
  result.store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json) });
  result.store.stage([...list, extra]); await result.store.whenIdle();
  assert.deepEqual(env.fake.log.at(-1).filter(op => op !== 'put:state'), ['put:extra']);
  const reopened = await open(env);
  assert.deepEqual(reopened.store.snapshotCalls(), [...list, extra]);
  assert.deepEqual(env.fake.committed.meta.get('state').runs, [['2026-09', 2], ['2026-10', 2], ['2026-11', 3]]);
});

test('si la migración no puede escribir (sin espacio) se sigue con lo viejo', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(); recordFormat(env, list);
  env.fake.failWrites = true;
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.deepEqual(result.store.snapshotCalls(), list);
  assert.equal(env.fake.committed.months.size, 0);
  assert.equal(env.fake.committed.calls.size, list.length);
  assert.equal(callStoreBroken(), false);
});

test('si otra pestaña guarda en el almacén viejo durante la copia, la migración vuelve a empezar y no pierde su llamada', async () => {
  const list = monthCalls(SEP_NOV);
  const extra = { id: 'tarde', startISO: '2026-11-27T10:00:00.000Z' };
  const env = newEnv(); recordFormat(env, list);
  env.fake.afterFirstCommit = () => {
    env.fake.committed.calls.set('tarde', { id: 'tarde', o: list.length, json: JSON.stringify(extra) });
    env.fake.committed.meta.set('state', { id: 'state', rev: 'otra', n: list.length + 1 });
    env.storage.setItem(KEY, JSON.stringify({ idb: 1, rev: 'otra', n: list.length + 1 }));
  };
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.deepEqual(result.store.snapshotCalls(), [...list, extra]);
  const meta = env.fake.committed.meta.get('state');
  assert.equal(meta.rev, 'otra');
  assert.equal(meta.n, 7);
});

test('una lista desordenada conserva su orden exacto y el mes que reaparece lleva ~2', async () => {
  const mix = [
    { id: 'a', startISO: '2026-10-05T10:00:00.000Z' }, { id: 'b', startISO: '2026-11-05T10:00:00.000Z' },
    { id: 'c', startISO: '2026-10-06T10:00:00.000Z' }, { id: 'd', startISO: '2026-10-07T10:00:00.000Z' },
    { id: 'e', startISO: 'sin fecha' }, { id: 'f', startISO: '2026-11-08T10:00:00.000Z' },
  ];
  const env = newEnv(mix);
  const { store } = await open(env);
  assert.deepEqual(env.fake.committed.meta.get('state').runs, [['2026-10', 1], ['2026-11', 1], ['2026-10~2', 2], ['1970-01', 1], ['2026-11~2', 1]]);
  assert.deepEqual(store.snapshotCalls(), mix);
  const reopened = await open(env);
  assert.deepEqual(reopened.store.snapshotCalls().map(call => call.id), ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('insertar una llamada vieja reescribe solo su mes y no las siguientes', async () => {
  const list = monthCalls(SEP_NOV, 3);
  const env = newEnv(list);
  const { store } = await open(env);
  store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json) });
  const inserted = [{ id: 'vieja', startISO: '2026-09-02T10:00:00.000Z' }, ...list];
  store.stage(inserted); await store.whenIdle();
  assert.deepEqual(env.fake.log.at(-1).filter(op => op !== 'put:state'), ['put:2026-09']);
  assert.deepEqual((await open(env)).store.snapshotCalls(), inserted);
});

test('una pestaña atrasada no escribe: avisa una vez y no pisa lo que guardó la otra', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(list);
  const a = await open(env);
  const b = await open(env);
  const mine = { id: 'de-a', startISO: '2026-11-21T10:00:00.000Z' };
  a.store.stage([...list, mine]); await a.store.whenIdle();
  const failures = [];
  b.store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json), onFailure: error => failures.push(error) });
  b.store.stage([...list, { id: 'de-b', startISO: '2026-11-22T10:00:00.000Z' }]); await b.store.whenIdle();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].message, 'CALL_STORE_STALE');
  assert.deepEqual((await open(env)).store.snapshotCalls(), [...list, mine], 'la base conserva lo que guardó la otra pestaña');
  const writes = env.fake.log.length;
  b.store.stage([...list, mine, { id: 'otra-de-b', startISO: '2026-10-22T10:00:00.000Z' }]); await b.store.whenIdle();
  assert.equal(env.fake.log.length, writes, 'tras el aviso esta pestaña no escribe más');
  assert.equal(failures.length, 1, 'ni repite el aviso');
});

test('si solo cambia el orden de los meses se guarda el nuevo orden', async () => {
  const list = monthCalls(['2026-09', '2026-10']);
  const env = newEnv(list);
  const { store } = await open(env);
  store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json) });
  const swapped = [...list.filter(call => call.id.startsWith('2026-10')), ...list.filter(call => call.id.startsWith('2026-09'))];
  store.stage(swapped); await store.whenIdle();
  assert.deepEqual(env.fake.log.at(-1).filter(op => op !== 'put:state'), [], 'los textos de los meses no cambian: solo el orden');
  assert.deepEqual((await open(env)).store.snapshotCalls().map(call => call.id), swapped.map(call => call.id));
});

test('una pestaña atrasada puede volver a escribir si baja datos de la nube', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(list);
  const a = await open(env);
  const b = await open(env);
  a.store.stage([...list, { id: 'x', startISO: '2026-11-21T10:00:00.000Z' }]); await a.store.whenIdle();
  b.store.stage([...list, { id: 'y', startISO: '2026-11-22T10:00:00.000Z' }]); await b.store.whenIdle();
  const cloud = monthCalls(['2026-08', '2026-09']);
  await b.store.replaceAll(cloud);
  assert.deepEqual((await open(env)).store.snapshotCalls(), cloud);
  b.store.stage([...cloud, { id: 'z', startISO: '2026-09-25T10:00:00.000Z' }]); await b.store.whenIdle();
  assert.equal((await open(env)).store.count(), 5);
});

test('bajar de la nube o cerrar sesión vacía también el almacén viejo de llamadas', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(); recordFormat(env, list);
  const { store } = await open(env);
  assert.equal(env.fake.committed.calls.size, list.length);
  await store.replaceAll(monthCalls(['2026-12']));
  assert.equal(env.fake.committed.calls.size, 0, 'bajar de la nube no deja llamadas viejas de otra cuenta');
  const env2 = newEnv(); recordFormat(env2, list);
  const second = await open(env2);
  second.store.clear(); await second.store.whenIdle();
  assert.equal(env2.fake.committed.calls.size, 0);
  assert.equal(env2.fake.committed.months.size, 0);
  assert.equal(second.store.count(), 0);
});

test('el marcador de localStorage conserva la forma {idb:1, rev, n} que reconoce una ventana vieja', async () => {
  const env = newEnv(monthCalls(SEP_NOV));
  const { store } = await open(env);
  store.setHooks({ writeMarker: json => env.storage.setItem(KEY, json) });
  store.stage([...monthCalls(SEP_NOV), { id: 'n', startISO: '2026-11-29T10:00:00.000Z' }]); await store.whenIdle();
  const marker = markerOf(env.storage);
  assert.deepEqual(Object.keys(marker), ['idb', 'rev', 'n']);
  assert.equal(marker.idb, 1);
  assert.equal(typeof marker.rev, 'string');
  assert.equal(marker.n, 7);
  assert.equal(marker.rev, env.fake.committed.meta.get('state').rev);
});

test('con datos por mes inconsistentes no arranca y nunca devuelve cero llamadas', async () => {
  const build = async () => {
    const env = newEnv(monthCalls(SEP_NOV));
    await open(env);
    return env;
  };
  const broken = async env => { assert.equal((await open(env)).mode, 'broken'); assert.equal(callStoreBroken(), true); assert.equal(activeCallStore(), null); };
  const missing = await build();
  missing.fake.committed.months.delete('2026-10');
  await broken(missing);
  const extra = await build();
  extra.fake.committed.months.set('2026-12', { id: '2026-12', json: '[]' });
  await broken(extra);
  const notArray = await build();
  notArray.fake.committed.months.set('2026-10', { id: '2026-10', json: '{"a":1}' });
  await broken(notArray);
  const aString = await build();
  aString.fake.committed.months.set('2026-10', { id: '2026-10', json: '"ab"' });
  await broken(aString);
  const notText = await build();
  notText.fake.committed.months.set('2026-10', { id: '2026-10', json: ['[1,2]'] });
  await broken(notText);
  const wrongCount = await build();
  wrongCount.fake.committed.months.set('2026-10', { id: '2026-10', json: '[]' });
  await broken(wrongCount);
  const wrongTotal = await build();
  wrongTotal.fake.committed.meta.set('state', { ...wrongTotal.fake.committed.meta.get('state'), n: 99 });
  await broken(wrongTotal);
  const emptied = await build();
  emptied.fake.committed.months = new Map();
  emptied.fake.committed.meta.set('state', { id: 'state', rev: emptied.fake.committed.meta.get('state').rev, n: 0, runs: [] });
  await broken(emptied);
});

function syncHarness(env) {
  const source = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?$/gm, '')
    .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
    .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');
  const session = fakeStorage();
  const context = vm.createContext({ ui, translateText, translateMarkup, displayLocale, applySavedColors,
    LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage,
    activeCallStore, callStoreBroken,
    Date, Math, JSON, Map, Set, Promise, Error, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window: { localStorage: env.storage, sessionStorage: session },
    setTimeout: () => 1, clearTimeout() {}, getSupabase: () => ({}) });
  vm.runInContext(source, context);
  return code => vm.runInContext(code, context);
}

test('readLocalSnapshot, localHasData, adoptCloud y clearLocalAppData usan el almacén', async () => {
  const env = newEnv(makeCalls(3));
  env.storage.setItem(STATE_KEY, '{"a":1}');
  env.storage.setItem(SETTINGS_KEY, '{"b":2}');
  const { store } = await open(env);
  const run = syncHarness(env);
  assert.equal(JSON.stringify(run('readLocalSnapshot()').calls), JSON.stringify(makeCalls(3)));
  assert.equal(run('localHasData()'), true);

  const cloud = { state: { s: 1 }, settings: { t: 2 }, calls: makeCalls(2, 10), updated_at: '2026-12-15T10:00:00Z' };
  await run(`adoptCloud(${JSON.stringify(cloud)}, 'u1')`);
  assert.deepEqual(store.snapshotCalls(), makeCalls(2, 10));
  assert.equal(markerOf(env.storage).n, 2);
  assert.equal(env.storage.getItem(STATE_KEY), '{"s":1}');
  assert.equal(run('readMeta().dirty'), false);
  assert.equal(JSON.stringify(run('readLocalSnapshot()').calls), JSON.stringify(makeCalls(2, 10)));

  run('clearLocalAppData()');
  await store.whenIdle();
  assert.equal(env.storage.getItem(KEY), null);
  assert.equal(store.count(), 0);
  assert.equal(env.fake.committed.months.size, 0);

  const broken = newEnv();
  broken.storage.setItem(KEY, JSON.stringify({ idb: 1, rev: 'x', n: 3 }));
  await open(broken);
  const runBroken = syncHarness(broken);
  assert.throws(() => runBroken('readLocalSnapshot()'), /CALL_STORE_UNAVAILABLE/);
  assert.throws(() => runBroken('localHasData()'), /CALL_STORE_UNAVAILABLE/);
});

// ---------- Revisión de #619: migración con dos pestañas y aviso de pestaña atrasada ----------

// Deja la base como si OTRA pestaña ya hubiera migrado a meses y luego editado una llamada (misma cantidad, mismos meses).
const migratedByOtherTab = (env, list, edit, rev = 'otra-pestana') => {
  const edited = list.map(call => (call.id === edit.id ? { ...call, ...edit } : call));
  const byMonth = new Map();
  for (const call of edited) { const month = monthOfCall(call); byMonth.set(month, [...(byMonth.get(month) || []), call]); }
  env.fake.committed.months = new Map([...byMonth].map(([id, calls]) => [id, { id, json: JSON.stringify(calls) }]));
  env.fake.committed.meta.set('state', { id: 'state', rev, n: edited.length, runs: [...byMonth].map(([id, calls]) => [id, calls.length]) });
  env.fake.committed.meta.delete('months-pending');
  env.storage.setItem(KEY, JSON.stringify({ idb: 1, rev, n: edited.length }));
  return edited;
};

test('si otra pestaña ya migró y editó una llamada antes de la copia de esta, la copia atrasada no pisa los meses', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(); recordFormat(env, list);
  let edited = null;
  env.fake.beforeNextWrite = () => { edited = migratedByOtherTab(env, list, { id: list[0].id, pay: '9.99' }); };
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.ok(edited, 'la otra pestaña sí migró y editó antes de la copia');
  assert.deepEqual(result.store.snapshotCalls(), edited, 'queda la edición de la otra pestaña');
  assert.deepEqual((await open(env)).store.snapshotCalls(), edited, 'y también al reabrir');
  assert.equal(env.fake.log.length, 0, 'la copia atrasada no escribió nada en la base');
  assert.equal(env.fake.committed.meta.get('state').rev, 'otra-pestana');
});

test('si otra pestaña guarda en el almacén viejo justo antes de la copia, esa copia no se escribe y se empieza otra vez con lo nuevo', async () => {
  const list = monthCalls(SEP_NOV);
  const extra = { id: 'tarde', startISO: '2026-11-27T10:00:00.000Z' };
  const env = newEnv(); recordFormat(env, list);
  env.fake.beforeNextWrite = () => {
    env.fake.committed.calls.set('tarde', { id: 'tarde', o: list.length, json: JSON.stringify(extra) });
    env.fake.committed.meta.set('state', { id: 'state', rev: 'otra', n: list.length + 1 });
    env.storage.setItem(KEY, JSON.stringify({ idb: 1, rev: 'otra', n: list.length + 1 }));
  };
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.deepEqual(result.store.snapshotCalls(), [...list, extra]);
  assert.equal(env.fake.log.length, 2, 'la primera copia (atrasada) se abortó sin escribir: solo cuentan la copia nueva y el cambio de formato');
  const meta = env.fake.committed.meta.get('state');
  assert.equal(meta.rev, 'otra');
  assert.equal(meta.n, 7);
  assert.ok(Array.isArray(meta.runs));
});

test('si otra pestaña termina la migración entre la copia y la comprobación de esta, manda el formato por mes y no el viejo', async () => {
  const list = monthCalls(SEP_NOV);
  const env = newEnv(); recordFormat(env, list);
  let edited = null;
  env.fake.afterFirstCommit = () => { edited = migratedByOtherTab(env, list, { id: list[0].id, pay: '9.99' }); };
  const result = await open(env);
  assert.equal(result.mode, 'idb');
  assert.ok(edited, 'la otra pestaña terminó la migración y editó después de la copia de esta');
  assert.deepEqual(result.store.snapshotCalls(), edited, 'no se sigue con el almacén viejo, que ya está atrasado');
  const extra = { id: 'despues', startISO: '2026-11-27T10:00:00.000Z' };
  result.store.stage([...edited, extra]); await result.store.whenIdle();
  assert.ok(Array.isArray(env.fake.committed.meta.get('state').runs), 'meta sigue en el formato por mes: esta pestaña no lo pisa con el de siempre');
  assert.deepEqual((await open(env)).store.snapshotCalls(), [...edited, extra]);
});

// El hook de fallos de las llamadas vive dentro de app-main.js: se corre ese mismo texto con piezas falsas.
function callStoreFailureHook() {
  const source = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  const start = source.indexOf('callStoreInUse?.setHooks({');
  assert.ok(start > 0, 'app-main.js instala el hook de fallos del almacén de llamadas');
  const end = source.indexOf('\n    });', start) + '\n    });'.length;
  let installed = null;
  const seen = { reasons: [], toasts: [] };
  const context = vm.createContext({
    callStoreInUse: { setHooks: hooks => { installed = hooks; } },
    localStorageRevision: { isCurrent: () => true }, safeLocalStorageSet() {}, CALLS_KEY: KEY,
    reportLocalPersistenceFailure: reason => seen.reasons.push(reason),
    toast: (message, options) => seen.toasts.push({ message, options }),
    translateText, STORAGE_QUOTA_TOAST: 'almacenamiento lleno',
  });
  vm.runInContext(`let storageSnapshotPending = false;\n${source.slice(start, end)}`, context);
  assert.equal(typeof installed?.onFailure, 'function');
  return { fail: error => installed.onFailure(error), seen, pending: () => vm.runInContext('storageSnapshotPending', context) };
}

test('una pestaña atrasada avisa que hay que recargar y no dice que el almacenamiento está lleno', () => {
  const { fail, seen, pending } = callStoreFailureHook();
  fail(new Error('CALL_STORE_STALE'));
  assert.deepEqual(seen.reasons, ['stale'], 'el aviso de guardado pide recargar esta pestaña');
  assert.equal(seen.toasts.length, 1);
  assert.equal(seen.toasts[0].message, translateText('Otra pestaña guardó cambios más recientes. Recarga antes de guardar; tus datos guardados se conservaron.'), 'el mismo aviso de pestaña atrasada que ya usa la app');
  assert.notEqual(seen.toasts[0].message, 'almacenamiento lleno');
  assert.equal(seen.toasts[0].options?.persistenceFailure, true, 'el aviso no se cambia por el de espacio lleno');
  assert.equal(pending(), false, 'no queda marcado como falta de espacio');
});

test('un guardado de llamadas sin espacio sigue avisando que el almacenamiento está lleno', () => {
  const { fail, seen, pending } = callStoreFailureHook();
  fail(new DOMException('sin espacio', 'QuotaExceededError'));
  assert.deepEqual(seen.reasons, ['quota']);
  assert.equal(seen.toasts[0].message, 'almacenamiento lleno');
  assert.equal(pending(), true);
  const again = callStoreFailureHook();
  again.fail(undefined);
  assert.deepEqual(again.seen.reasons, ['quota'], 'sin error también se trata como de siempre');
});
