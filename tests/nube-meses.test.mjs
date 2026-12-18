import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  activeEventStore, eventStoreBroken, openEventStoreForState, slimStateObject, stateWithEvents, patchStateMarker,
  splitIntoMonths, joinMonths, mergeInlineIntoMonths,
} from '../js/event-store.js';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { applySavedColors } from '../js/appearance-colors.js';
import { LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from '../js/language-preference.js';

// Turnos y pausas por mes en la NUBE (tabla event_months, paso 12-A.2 c): la subida manda el state sin turnos y solo los
// meses que cambiaron; la bajada junta los meses con lo que un equipo viejo dejó dentro del state.

const KEYS = { state: 'propio_shift_tracker_state_es_v4', calls: 'propio_shift_tracker_calls_es_v4', settings: 'propio_shift_tracker_settings_es_v1' };
const plain = value => JSON.parse(JSON.stringify(value));
const MONTHS = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];

// IndexedDB mínima: cada transacción trabaja sobre una copia y solo se confirma si no falló.
function fakeIndexedDB() {
  const fake = { committed: { months: new Map(), meta: new Map() } };
  const stores = new Set();
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore: name => { stores.add(name); },
    close() {}, onversionchange: null,
    transaction(_names, mode) {
      const writing = mode === 'readwrite';
      const draft = { months: new Map(fake.committed.months), meta: new Map(fake.committed.meta) };
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null, aborted: false,
        abort() { tx.aborted = true; setTimeout(() => tx.onabort?.(), 0); },
        objectStore(name) {
          const data = draft[name];
          const run = (apply) => {
            const request = { result: undefined, error: null, onsuccess: null, onerror: null };
            queueMicrotask(() => { if (!tx.aborted) { request.result = apply(); request.onsuccess?.(); } });
            return request;
          };
          return {
            put: record => run(() => { data.set(record.id, { ...record }); }),
            delete: id => run(() => { data.delete(id); }),
            clear: () => run(() => { data.clear(); }),
            get: id => run(() => (data.has(id) ? { ...data.get(id) } : undefined)),
            getAll: () => run(() => [...data.values()].map(record => ({ ...record }))),
          };
        } };
      setTimeout(() => {
        if (tx.aborted) return;
        if (writing) { fake.committed.months = draft.months; fake.committed.meta = draft.meta; }
        tx.oncomplete?.();
      }, 0);
      return tx;
    },
  };
  fake.idb = {
    open() {
      const request = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      setTimeout(() => {
        if (!stores.size) { stores.add('months'); stores.add('meta'); request.onupgradeneeded?.(); }
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
  return fake;
}

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem(key, value) { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  };
}

// Eventos del más nuevo al más viejo (como setEvent) y pausas del más viejo al más nuevo (como endPause).
function makeData(months, perMonth, detail = '') {
  const events = [];
  const pauseHistory = [];
  for (const month of months) {
    for (let i = 1; i <= perMonth; i++) {
      const dd = String(((i - 1) % 28) + 1).padStart(2, '0');
      const n = String(i).padStart(3, '0');
      const key = `${month.slice(5)}/${dd}/${month.slice(0, 4)}`;
      events.unshift({ id: `e-${month}-${n}`, ts: `${month}-${dd}T14:00:00.000Z`, type: 'shift', title: 'Turno iniciado', detail, meta: 'manual', shiftDayKey: key });
      pauseHistory.push({ id: `p-${month}-${n}`, type: 'break', startedAt: `${month}-${dd}T16:00:00.000Z`, endedAt: `${month}-${dd}T16:15:00.000Z`, shiftDayKey: key });
    }
  }
  return { events, pauseHistory };
}

// La nube: user_data, calls y event_months más la función push_user_data_v2 (p_state null = deja el state como está).
function fakeCloud({ state = {}, settings = {}, months = [], supportsMonths = true, functionHasMonths = true, ignoreConflict = false } = {}) {
  const cloud = { state, settings, calls: new Map(), months: new Map(months.map(item => [item.month, structuredClone(item)])), rev: 1,
    rpcs: [], monthPages: [], legacyCalls: 0, failFrom: null };
  cloud.updatedAt = () => `2026-12-17T00:00:${String(cloud.rev).padStart(2, '0')}.000Z`;
  const row = () => ({ state: cloud.state, calls: [], settings: cloud.settings, updated_at: cloud.updatedAt(), device_id: 'd', device_label: 'l', schema_version: 2 });
  cloud.client = {
    rpc: async (name, params) => {
      cloud.rpcs.push({ name, params: plain(params) });
      if (name !== 'push_user_data_v2') { cloud.legacyCalls++; return { data: null, error: { code: 'XX000', message: 'no debe usarse' } }; }
      if (!functionHasMonths && 'p_month_upserts' in params) return { data: null, error: { code: 'PGRST202' } };
      if (cloud.failFrom !== null && cloud.rpcs.length >= cloud.failFrom) return { data: null, error: { code: 'XX000', message: 'sin red' } };
      if (!ignoreConflict && params.p_expected_updated_at && params.p_expected_updated_at !== cloud.updatedAt()) {
        return { data: { ok: false, conflict: true, updated_at: cloud.updatedAt() }, error: null };
      }
      if (params.p_state !== null) cloud.state = plain(params.p_state);
      if (params.p_settings !== null) cloud.settings = plain(params.p_settings);
      for (const month of params.p_month_deletes ?? []) cloud.months.delete(month);
      for (const item of params.p_month_upserts ?? []) cloud.months.set(item.month, plain(item));
      cloud.rev++;
      return { data: { ok: true, conflict: false, updated_at: cloud.updatedAt() }, error: null };
    },
    from: (table) => ({ select: () => ({ eq: () => {
      if (table === 'user_data') return { maybeSingle: async () => ({ data: row(), error: null }) };
      let rows = table === 'calls' ? [] : [...cloud.months.values()].map(payload => ({ month: payload.month, payload }));
      const query = {
        order: () => { rows = [...rows].sort((a, b) => (a.month < b.month ? -1 : 1)); return query; },
        range: async (from, to) => {
          if (table === 'event_months') {
            cloud.monthPages.push(to - from + 1);
            if (!supportsMonths) return { data: null, count: null, error: { code: '42P01' } };
          }
          return { data: rows.slice(from, to + 1), count: rows.length, error: null };
        },
      };
      return query;
    } }) }),
  };
  return cloud;
}

const syncSource = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?$/gm, '')
  .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
  .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');

// Un equipo: almacén de turnos real sobre IndexedDB falsa + sync.js con las herramientas de meses + una nube falsa.
async function world({ localData, cloudState = { shiftStartedAt: null }, cloudMonths = [], ...cloudOptions } = {}) {
  const fake = fakeIndexedDB();
  const storage = fakeStorage({ [KEYS.state]: JSON.stringify({ shiftStartedAt: null, ...localData }), [KEYS.calls]: '[]', [KEYS.settings]: '{"b":2}' });
  const opened = await openEventStoreForState({ key: KEYS.state, idb: fake.idb, storage });
  assert.equal(opened.mode, 'idb');
  const store = opened.store;
  store.setHooks({ writeMarker: (text) => { const next = patchStateMarker(storage.getItem(KEYS.state), text); if (next) storage.setItem(KEYS.state, next); } });
  const cloud = fakeCloud({ state: cloudState, settings: { b: 2 }, months: cloudMonths, ...cloudOptions });
  const fetched = [];
  const context = vm.createContext({ ui, translateText, translateMarkup, displayLocale, applySavedColors,
    LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage,
    activeCallStore: () => null, callStoreBroken: () => false, activeEventStore, eventStoreBroken, slimStateObject, stateWithEvents,
    splitIntoMonths, joinMonths, mergeInlineIntoMonths,
    Date, Math, JSON, Map, Set, Promise, Error, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window: { localStorage: storage, sessionStorage: fakeStorage() },
    fetch: (url, init) => { fetched.push({ url, body: init.body }); return Promise.resolve({}); },
    setTimeout: () => 1, clearTimeout() {}, getSupabase: () => cloud.client });
  vm.runInContext(syncSource, context);
  return { fake, storage, store, cloud, fetched, run: code => vm.runInContext(code, context), set: (name, value) => { context[name] = value; } };
}

// Baja la nube y deja el equipo listo para subir (misma cuenta, con cambios sin subir).
async function connect(w) {
  const cloud = plain(await w.run("fetchCloud('u1')"));
  w.run(`writeMeta({ userId: 'u1', lastSyncedUpdatedAt: '${w.cloud.updatedAt()}', dirty: true })`);
  return cloud;
}

async function addLocalEvent(w, id, ts) {
  const snap = w.store.snapshot();
  w.store.stage({ events: [{ id, ts, type: 'shift', title: 'Turno iniciado', detail: '', meta: 'manual', shiftDayKey: '12/16/2026' }, ...snap.events], pauseHistory: snap.pauseHistory });
  await w.store.whenIdle();
}

const monthsOf = data => splitIntoMonths(data.events, data.pauseHistory);

test('con meses la subida manda el state SIN turnos y solo el mes que cambió', async () => {
  const data = makeData(MONTHS, 6);
  const w = await world({ localData: data, cloudMonths: monthsOf(data) });
  const cloud = await connect(w);
  assert.deepEqual(cloud.state.events, data.events, 'lo bajado trae los turnos juntos, del más nuevo al más viejo');
  assert.deepEqual(cloud.state.pauseHistory, data.pauseHistory);
  w.set('cloudObj', cloud);
  assert.equal(w.run('sameSnapshot(readLocalSnapshot(), cloudObj)'), true, 'lo bajado coincide con lo local: sin falso conflicto');
  await addLocalEvent(w, 'e-nuevo', '2026-12-16T14:00:00.000Z');
  const result = await w.run('pushSnapshot()');
  assert.equal(result.ok, true);
  assert.equal(w.cloud.rpcs.length, 1);
  const { params } = w.cloud.rpcs[0];
  for (const field of ['events', 'pauseHistory', 'eventStore']) assert.equal(field in params.p_state, false, `el state no lleva ${field}`);
  assert.deepEqual(params.p_month_upserts.map(item => item.month), ['2026-12']);
  assert.equal(params.p_month_upserts[0].events[0].id, 'e-nuevo');
  assert.deepEqual(params.p_month_deletes, []);
  assert.equal(w.run('readMeta().dirty'), false, 'con todo subido no queda nada pendiente');
  assert.equal(w.cloud.months.get('2026-12').events[0].id, 'e-nuevo');
  assert.equal('events' in w.cloud.state, false, 'el state de la nube quedó sin turnos');
  await w.run('pushSnapshot()');
  assert.deepEqual(w.cloud.rpcs[1].params.p_month_upserts, [], 'sin cambios no se manda ningún mes');
});

test('un state viejo con los turnos adentro se une con los meses sin repetir nada y sin borrar', async () => {
  const data = makeData(MONTHS, 6);
  const fromNewTeam = monthsOf(data).filter(item => item.month >= '2026-11');
  const event = (id, ts) => ({ id, ts, type: 'shift', title: 'x', detail: '', meta: 'manual', shiftDayKey: '01/01/2026' });
  fromNewTeam.find(item => item.month === '2026-12').events.unshift(event('e-solo-mes', '2026-12-20T14:00:00.000Z'));
  const w = await world({ localData: data, cloudState: { shiftStartedAt: null, events: [event('e-solo-state', '2026-09-30T14:00:00.000Z'), ...data.events], pauseHistory: data.pauseHistory },
    cloudMonths: fromNewTeam });
  const cloud = plain(await w.run("fetchCloud('u1')"));
  const ids = cloud.state.events.map(item => item.id);
  assert.equal(ids.length, new Set(ids).size, 'ningún turno repetido');
  assert.equal(ids.length, 32, 'los 30 de siempre más el que solo estaba en un mes y el que solo estaba en el state');
  assert.ok(ids.includes('e-solo-mes') && ids.includes('e-solo-state'));
  assert.equal(cloud.state.pauseHistory.length, 30);
  const times = cloud.state.events.map(item => Date.parse(item.ts));
  assert.ok(times.every((time, i) => i === 0 || times[i - 1] >= time), 'eventos del más nuevo al más viejo');
});

test('la primera subida de una cuenta sin migrar manda los meses en lotes y el state sin turnos solo en el último', async () => {
  const data = makeData(['2026-10', '2026-11', '2026-12'], 1, 'x'.repeat(1_500_000));
  const w = await world({ localData: data, cloudState: { shiftStartedAt: null, ...data } });
  await connect(w);
  const result = await w.run('pushSnapshot()');
  assert.equal(result.ok, true);
  assert.equal(w.cloud.rpcs.length, 2, 'tres meses de 1.5 MB no caben en un solo lote de 4 MiB');
  const [first, second] = w.cloud.rpcs.map(item => item.params);
  assert.equal(first.p_state, null, 'el state nuevo no viaja en el primer envío');
  assert.equal(first.p_settings, null);
  assert.equal(first.p_month_upserts.length, 2);
  assert.notEqual(second.p_state, null);
  assert.equal('events' in second.p_state, false);
  assert.equal(second.p_month_upserts.length, 1);
  assert.deepEqual([...w.cloud.months.keys()].sort(), ['2026-10', '2026-11', '2026-12']);
  assert.equal('events' in w.cloud.state, false);
});

test('si la subida se corta a la mitad la nube se sigue viendo completa y el reintento sigue donde quedó', async () => {
  const data = makeData(['2026-10', '2026-11', '2026-12'], 1, 'x'.repeat(1_500_000));
  const w = await world({ localData: data, cloudState: { shiftStartedAt: null, ...data } });
  await connect(w);
  w.cloud.failFrom = 2;
  const failed = await w.run('pushSnapshot()');
  assert.ok(failed.error, 'el segundo envío falló');
  assert.equal(w.cloud.months.size, 2, 'llegaron los meses del primer envío');
  assert.equal(w.cloud.state.events.length, 3, 'la nube conserva el state anterior con sus turnos adentro');
  const again = plain(await w.run("fetchCloud('u1')"));
  assert.equal(again.state.events.length, 3, 'otro equipo ve la historia completa, sin repetir');
  assert.deepEqual(again.state.events, data.events);
  w.cloud.failFrom = null;
  const retried = await w.run('pushSnapshot()');
  assert.equal(retried.ok, true);
  const last = w.cloud.rpcs.at(-1).params;
  assert.equal(last.p_month_upserts.length, 1, 'solo falta el mes que no llegó');
  assert.notEqual(last.p_state, null);
  assert.equal(w.cloud.months.size, 3);
  assert.equal('events' in w.cloud.state, false);
});

test('una nube sin la tabla de meses sigue como siempre: state completo y sin pedidos de meses', async () => {
  const data = makeData(MONTHS, 6);
  const w = await world({ localData: data, cloudState: { shiftStartedAt: null, ...data }, supportsMonths: false });
  const cloud = await connect(w);
  assert.equal(w.run('cloudMonthsSupported'), false);
  assert.equal(cloud.state.events.length, 30, 'el state de la nube queda tal cual llegó');
  await addLocalEvent(w, 'e-nuevo', '2026-12-16T14:00:00.000Z');
  assert.equal((await w.run('pushSnapshot()')).ok, true);
  const { params } = w.cloud.rpcs[0];
  assert.equal('p_month_upserts' in params, false);
  assert.equal(params.p_state.events.length, 31);
  assert.equal(params.p_state.pauseHistory.length, 30);
  assert.equal('eventStore' in params.p_state, false);
});

test('sin la función con meses jamás se cae a la vieja con el state sin turnos', async () => {
  const data = makeData(MONTHS, 6);
  const w = await world({ localData: data, cloudState: { shiftStartedAt: null }, cloudMonths: monthsOf(data), functionHasMonths: false });
  await connect(w);
  const failed = await w.run('pushSnapshot()');
  assert.equal(failed.error?.message, 'MONTHS_UNSUPPORTED');
  assert.equal(w.cloud.legacyCalls, 0, 'la función vieja (que se llevaría los turnos del state) no se usó');
  assert.equal(w.run('cloudMonthsSupported'), false);
  const retried = await w.run('pushSnapshot()');
  assert.equal(retried.ok, true);
  const { params } = w.cloud.rpcs.at(-1);
  assert.equal('p_month_upserts' in params, false);
  assert.equal(params.p_state.events.length, 30, 'el reintento sube el state completo como siempre');
});

test('un equipo solo borra de la nube un mes que vio ahí, nunca uno que no conoce', async () => {
  const data = makeData(MONTHS, 6);
  const extra = { month: '2026-07', events: [], pauseHistory: [] };
  const w = await world({ localData: data, cloudMonths: [extra, ...monthsOf(data)], ignoreConflict: true });
  await connect(w);
  w.cloud.months.set('2027-01', { month: '2027-01', events: [{ id: 'otro-equipo', ts: '2027-01-02T14:00:00.000Z' }], pauseHistory: [] });
  assert.equal((await w.run('pushSnapshot()')).ok, true);
  assert.deepEqual(w.cloud.rpcs[0].params.p_month_deletes, ['2026-07']);
  assert.equal(w.cloud.months.has('2026-07'), false);
  assert.equal(w.cloud.months.has('2027-01'), true, 'el mes que este equipo no conocía queda intacto');
});

test('al cerrar la pestaña el pedido lleva los meses que cambiaron junto con el state sin turnos', async () => {
  const data = makeData(MONTHS, 6);
  const w = await world({ localData: data, cloudMonths: monthsOf(data) });
  await connect(w);
  await addLocalEvent(w, 'e-nuevo', '2026-12-16T14:00:00.000Z');
  w.run("setAccessToken('tok')");
  w.run('flushOnExit()');
  assert.equal(w.fetched.length, 1);
  const body = JSON.parse(w.fetched[0].body);
  assert.equal('events' in body.p_state, false);
  assert.deepEqual(body.p_month_upserts.map(item => item.month), ['2026-12']);
  assert.deepEqual(body.p_month_deletes, []);
});

test('tras reiniciar el contexto y adoptar la nube se conserva lo que ya estaba en la nube: no se re-suben todos los meses', async () => {
  const data = makeData(MONTHS, 6);
  const w = await world({ localData: data, cloudMonths: monthsOf(data) });
  const cloud = await connect(w);
  w.set('cloudObj', await w.run("fetchCloud('u1')"));
  w.run("resetForUserNow('u1')");
  await w.run("adoptCloud(cloudObj, 'u1')");
  assert.deepEqual(w.store.snapshot(), data, 'los turnos bajaron al almacén');
  await addLocalEvent(w, 'e-nuevo', '2026-12-16T14:00:00.000Z');
  assert.equal((await w.run('pushSnapshot()')).ok, true);
  assert.deepEqual(w.cloud.rpcs[0].params.p_month_upserts.map(item => item.month), ['2026-12']);
  assert.equal(cloud.state.events.length, 30);
});

test('un mes más grande que el límite de un pedido no se intenta subir y no se reintenta', async () => {
  const data = makeData(['2026-12'], 1, 'x'.repeat(4_300_000));
  const w = await world({ localData: data, cloudState: { shiftStartedAt: null } });
  await connect(w);
  const result = await w.run('pushSnapshot()');
  assert.equal(result.error?.message, 'MONTH_TOO_LARGE');
  assert.equal(w.cloud.rpcs.length, 0);
});

test('mergeInlineIntoMonths: agrega solo lo que falta, al mes que le toca, sin tocar los demás meses', () => {
  const event = (id, ts) => ({ id, ts });
  const pause = (id, startedAt) => ({ id, startedAt });
  const months = [
    { month: '2026-11', events: [event('e3', '2026-11-20T10:00:00.000Z'), event('e1', '2026-11-02T10:00:00.000Z')], pauseHistory: [pause('p1', '2026-11-02T12:00:00.000Z')] },
    { month: '2026-12', events: [event('e5', '2026-12-05T10:00:00.000Z')], pauseHistory: [] },
  ];
  const before = structuredClone(months);
  const merged = mergeInlineIntoMonths(months, {
    events: [event('e5', '2026-12-05T10:00:00.000Z'), event('e2', '2026-11-10T10:00:00.000Z'), event('e0', '2026-10-01T10:00:00.000Z'), { x: 1 }, { x: 1 }],
    pauseHistory: [pause('p1', '2026-11-02T12:00:00.000Z'), pause('p0', '2026-11-01T12:00:00.000Z')],
  });
  assert.deepEqual(months, before, 'no cambia lo que recibe');
  assert.deepEqual(merged.map(item => item.month), ['1970-01', '2026-10', '2026-11', '2026-12'], 'lo que no tiene fecha válida va al mes 1970-01');
  assert.deepEqual(merged[0].events, [{ x: 1 }], 'sin id se compara por contenido: el repetido no se duplica');
  assert.deepEqual(merged[1].events.map(item => item.id), ['e0']);
  assert.deepEqual(merged[2].events.map(item => item.id), ['e3', 'e2', 'e1'], 'entra en su lugar, del más nuevo al más viejo');
  assert.deepEqual(merged[2].pauseHistory.map(item => item.id), ['p0', 'p1'], 'las pausas, del más viejo al más nuevo');
  assert.deepEqual(merged[3].events.map(item => item.id), ['e5'], 'lo repetido no se duplica');
  assert.deepEqual(mergeInlineIntoMonths(months, null).map(item => item.month), ['2026-11', '2026-12']);
  assert.deepEqual(mergeInlineIntoMonths(null, { events: [event('a', '2026-01-02T00:00:00.000Z')] }).map(item => item.month), ['2026-01']);
});
