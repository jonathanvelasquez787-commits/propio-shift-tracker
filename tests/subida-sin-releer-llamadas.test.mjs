import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { applySavedColors } from '../js/appearance-colors.js';
import { LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from '../js/language-preference.js';

// E (4.2.4): guardar un ajuste visual (cambiar de pestaña de Reportes, el tema…) hacía que la subida a la nube leyera y
// comparara TODAS las llamadas dos veces (≈185 ms con 15,600 y casi 1 s con 78,000). Si el almacén de llamadas dice que su
// lista no cambió desde la última subida buena, la subida ya no la toca. Estas pruebas cuidan las dos mitades: que sí se
// salte cuando no cambió nada, y que NUNCA se salte cuando algo pudo cambiar.

const KEYS = { state: 'propio_shift_tracker_state_es_v4', calls: 'propio_shift_tracker_calls_es_v4', settings: 'propio_shift_tracker_settings_es_v1' };
const syncSource = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?$/gm, '')
  .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
  .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: key => (values.has(key) ? values.get(key) : null), setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); }, key: i => [...values.keys()][i] ?? null, get length() { return values.size; } };
}

const makeCalls = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `c${from + i}`, callDate: '12/15/2026', durationMin: 10 + i, pay: '0.60', zeta: 1, alfa: 2 }));

// Almacén de llamadas mínimo: lleva el contador que sync.js lee y cuenta cuántas veces se le pidió TODA la lista.
function fakeCallStore(initial, { withCounter = true } = {}) {
  let calls = initial;
  const store = { mode: 'idb', reads: 0, changes: 0,
    count: () => calls.length,
    snapshotCalls() { store.reads++; return calls.map(call => ({ ...call })); },
    set(next) { calls = next; store.changes++; },
    setHooks() {}, whenIdle: () => Promise.resolve(), stage() { return true; } };
  if (withCounter) store.changeCount = () => store.changes;
  return store;
}

function world({ calls = makeCalls(5), withCounter = true } = {}) {
  const storage = fakeStorage({ [KEYS.state]: '{"shiftStartedAt":null}', [KEYS.calls]: '[]', [KEYS.settings]: '{"theme":"light"}' });
  const store = fakeCallStore(calls, { withCounter });
  const rpcs = [];
  const cloud = { onPush: null, client: { rpc: async (name, params) => {
    rpcs.push({ name, params: JSON.parse(JSON.stringify(params)) });
    if (cloud.onPush) cloud.onPush();
    return { data: { updated_at: `2026-12-20T10:00:0${rpcs.length}Z` }, error: null };
  } } };
  const context = vm.createContext({ ui, translateText, translateMarkup, displayLocale, applySavedColors,
    LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage,
    activeCallStore: () => store, callStoreBroken: () => false,
    Date, Math, JSON, Map, Set, Promise, Error, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window: { localStorage: storage, sessionStorage: fakeStorage() },
    setTimeout: () => 1, clearTimeout() {}, getSupabase: () => cloud.client });
  vm.runInContext(syncSource, context);
  const run = code => vm.runInContext(code, context);
  // La cuenta ya está sincronizada: la nube tiene la revisión T0 y aún no conoce ninguna llamada de este equipo.
  run("writeMeta({ userId: 'u1', lastSyncedUpdatedAt: 'T0', dirty: true }); cloudCallHashes = new Map(); cloudCallOwner = 'u1'; cloudCallRevision = 'T0';");
  const pushed = () => rpcs.at(-1).params;
  return { storage, store, rpcs, cloud, run, pushed, saveSetting: value => storage.setItem(KEYS.settings, JSON.stringify({ theme: value })) };
}

test('la primera subida sube todas las llamadas; guardar solo un ajuste NO las vuelve a leer ni a mandar', async () => {
  const w = world({ calls: makeCalls(50) });
  assert.equal((await w.run('pushSnapshot()')).ok, true);
  assert.equal(w.pushed().p_call_upserts.length, 50, 'la primera vez la nube no tenía ninguna');
  const readsAfterFirst = w.store.reads;
  assert.ok(readsAfterFirst >= 1);

  w.saveSetting('dark');
  const second = await w.run('pushSnapshot()');
  assert.equal(second.ok, true);
  assert.equal(second.pending, false, 'no queda nada pendiente');
  assert.equal(w.store.reads, readsAfterFirst, 'las llamadas no se leyeron otra vez');
  assert.deepEqual(w.pushed().p_call_upserts, []);
  assert.deepEqual(w.pushed().p_call_deletes, []);
  assert.deepEqual(w.pushed().p_settings, { theme: 'dark' }, 'el ajuste SÍ llega a la nube');

  for (const value of ['lavender', 'light', 'dark']) { w.saveSetting(value); await w.run('pushSnapshot()'); }
  assert.equal(w.store.reads, readsAfterFirst, 'ni en los guardados siguientes');
  assert.deepEqual(w.pushed().p_settings, { theme: 'dark' });
});

test('si una llamada cambió se manda esa sola, y si se borró se avisa la baja', async () => {
  const w = world({ calls: makeCalls(10) });
  await w.run('pushSnapshot()');
  const edited = makeCalls(10).map(call => (call.id === 'c3' ? { ...call, durationMin: 99 } : call));
  w.store.set(edited);
  const readsBefore = w.store.reads;
  await w.run('pushSnapshot()');
  assert.ok(w.store.reads > readsBefore, 'con un cambio sí se vuelve a leer');
  assert.deepEqual(w.pushed().p_call_upserts.map(call => [call.id, call.durationMin]), [['c3', 99]]);
  assert.deepEqual(w.pushed().p_call_deletes, []);

  w.store.set(edited.filter(call => call.id !== 'c7'));
  await w.run('pushSnapshot()');
  assert.deepEqual(w.pushed().p_call_upserts, []);
  assert.deepEqual(w.pushed().p_call_deletes, ['c7']);

  w.store.set([]);
  await w.run('pushSnapshot()');
  assert.equal(w.pushed().p_call_deletes.length, 9, 'aun vaciando todo se manda cada baja');
  w.saveSetting('dark');
  const idle = w.store.reads;
  await w.run('pushSnapshot()');
  assert.equal(w.store.reads, idle, 'y tras una lista vacía también se salta');
});

test('si las llamadas cambian MIENTRAS se sube, queda pendiente y la siguiente subida las manda', async () => {
  const w = world({ calls: makeCalls(6) });
  await w.run('pushSnapshot()');
  w.saveSetting('dark');
  w.cloud.onPush = () => { w.cloud.onPush = null; w.store.set([...makeCalls(6), ...makeCalls(1, 100)]); };
  const during = await w.run('pushSnapshot()');
  assert.equal(during.ok, true);
  assert.equal(during.pending, true, 'la llamada nueva llegó después de leer: no se da por subida');
  assert.equal(w.run('readMeta().dirty'), true);
  await w.run('pushSnapshot()');
  assert.deepEqual(w.pushed().p_call_upserts.map(call => call.id), ['c100']);
});

test('tras bajar la nube, o cambiar la revisión, se vuelve a comparar todo una vez y de ahí se salta otra vez', async () => {
  const w = world({ calls: makeCalls(8) });
  await w.run('pushSnapshot()');
  w.saveSetting('dark');
  let reads = w.store.reads;
  // Bajar la nube arma otro Map de huellas (aquí el mismo contenido): lo recordado ya no vale.
  w.run('cloudCallHashes = new Map(cloudCallHashes)');
  await w.run('pushSnapshot()');
  assert.ok(w.store.reads > reads, 'se compararon las llamadas de nuevo');
  assert.deepEqual(w.pushed().p_call_upserts, [], 'sin diferencias no se manda ninguna');
  reads = w.store.reads;
  w.saveSetting('light');
  await w.run('pushSnapshot()');
  assert.equal(w.store.reads, reads, 'y desde ahí se vuelve a saltar');

  // Otro equipo subió algo: la revisión local ya no es la de la última subida buena.
  w.run("writeMeta({ lastSyncedUpdatedAt: 'T-otro' }); cloudCallRevision = 'T-otro'");
  w.saveSetting('dark');
  await w.run('pushSnapshot()');
  assert.ok(w.store.reads > reads, 'con otra revisión se compara todo');
});

test('la que falla a la mitad NO deja recordado un estado que la nube no tiene', async () => {
  const w = world({ calls: makeCalls(4) });
  await w.run('pushSnapshot()');
  w.store.set([...makeCalls(4), ...makeCalls(1, 200)]);
  w.cloud.client.rpc = async () => ({ data: null, error: { message: 'sin red', code: 'X' } });
  const failed = await w.run('pushSnapshot()');
  assert.ok(failed.error);
  w.cloud.client.rpc = async (name, params) => { w.rpcs.push({ name, params: JSON.parse(JSON.stringify(params)) }); return { data: { updated_at: 'T9' }, error: null }; };
  const retried = await w.run('pushSnapshot()');
  assert.equal(retried.ok, true);
  assert.deepEqual(w.pushed().p_call_upserts.map(call => call.id), ['c200'], 'el reintento sí manda la llamada que no llegó');
});

test('un almacén sin contador sigue como siempre: lee y compara todo en cada subida', async () => {
  const w = world({ calls: makeCalls(5), withCounter: false });
  await w.run('pushSnapshot()');
  const reads = w.store.reads;
  w.saveSetting('dark');
  await w.run('pushSnapshot()');
  assert.ok(w.store.reads > reads, 'sin contador no se puede saber: se lee');
  assert.deepEqual(w.pushed().p_call_upserts, []);
});

test('los dos almacenes de llamadas llevan el contador y lo mueven solo con cambios de verdad', () => {
  const source = fs.readFileSync(new URL('../js/call-store.js', import.meta.url), 'utf8');
  assert.equal((source.match(/changeCount\(\) \{ return changes; \}/g) || []).length, 2, 'el de meses y el de respaldo');
  assert.equal((source.match(/\bchanges\+\+/g) || []).length, 4, 'al guardar y al devolver por fallo, en cada uno');
});
