import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import {
  activeEventStore, eventStoreBroken, openEventStoreForState, slimStateJson, slimStateObject, patchStateMarker,
  stateWithEvents, markerOfStoredState, parseEventMarker, eventMarkerJson, STATE_MARKER_FIELD,
} from '../js/event-store.js';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { applySavedColors } from '../js/appearance-colors.js';
import { LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from '../js/language-preference.js';
import { activeCallStore, callStoreBroken } from '../js/call-store.js';

// IndexedDB mínima: cada transacción trabaja sobre una copia y solo se confirma si no falló (todo o nada).
function fakeIndexedDB() {
  const fake = { committed: { months: new Map(), meta: new Map() }, log: [], failWrites: false, corrupt: false, afterFirstCommit: null, transactions: 0 };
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
      const draft = { months: new Map(fake.committed.months), meta: new Map(fake.committed.meta) };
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


// Eventos del más nuevo al más viejo (como setEvent) y pausas del más viejo al más nuevo (como endPause).
function makeData(months, perMonth) {
  const events = [];
  const pauseHistory = [];
  for (const month of months) {
    for (let i = 1; i <= perMonth; i++) {
      const dd = String(((i - 1) % 28) + 1).padStart(2, '0');
      const n = String(i).padStart(3, '0');
      const key = `${month.slice(5)}/${dd}/${month.slice(0, 4)}`;
      events.unshift({ id: `e-${month}-${n}`, ts: `${month}-${dd}T14:00:00.000Z`, type: 'shift', title: 'Turno iniciado', detail: '', meta: 'manual', shiftDayKey: key });
      pauseHistory.push({ id: `p-${month}-${n}`, type: 'break', startedAt: `${month}-${dd}T16:00:00.000Z`, endedAt: `${month}-${dd}T16:15:00.000Z`, shiftDayKey: key });
    }
  }
  return { events, pauseHistory };
}

const KEY = 'state';

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  const storage = {
    writes: [],
    failKeys: new Set(),
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem(key, value) {
      if (storage.failKeys.has(key)) throw new DOMException('sin espacio', 'QuotaExceededError');
      storage.writes.push(key);
      values.set(key, String(value));
    },
    removeItem: key => { values.delete(key); },
  };
  return storage;
}

const MONTH_LIST = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const parsedState = storage => JSON.parse(storage.getItem(KEY));

function legacyState(extra = {}) {
  const data = makeData(MONTH_LIST, 6);
  return { data, state: { shiftStartedAt: null, dayNotes: { '12/01/2026': { text: 'nota' } }, ...data, ...extra } };
}

async function open(fake, storage) {
  return openEventStoreForState({ key: KEY, idb: fake.idb, storage });
}

test('el state en localStorage sale sin turnos ni pausas y con el marcador al final', () => {
  const marker = { idb: 1, rev: 'r1', n: 5 };
  const json = slimStateJson({ a: 1, events: [{ id: 'e' }], pauseHistory: [{ id: 'p' }], [STATE_MARKER_FIELD]: { idb: 1, rev: 'viejo', n: 1 }, b: { c: 2 } }, marker);
  const parsed = JSON.parse(json);
  assert.deepEqual(Object.keys(parsed), ['a', 'b', STATE_MARKER_FIELD]);
  assert.deepEqual(parsed[STATE_MARKER_FIELD], marker);
  assert.equal('events' in parsed, false);
  assert.equal('pauseHistory' in parsed, false);
  assert.equal(JSON.stringify(slimStateObject({ a: 1 }, null)), '{"a":1}');
  assert.equal(JSON.stringify(slimStateObject({ a: 1 }, { idb: 1, rev: 3, n: 1 })), '{"a":1}', 'un marcador inválido no se escribe');
});

test('el marcador se cambia en el texto guardado sin armar todo el state otra vez', () => {
  const first = slimStateJson({ a: 'texto, con "comas" y }}', n: { x: [1, 2, { y: 3 }] } }, { idb: 1, rev: 'r1', n: 5 });
  const next = patchStateMarker(first, eventMarkerJson('r2', 7));
  assert.equal(next, slimStateJson({ a: 'texto, con "comas" y }}', n: { x: [1, 2, { y: 3 }] } }, { idb: 1, rev: 'r2', n: 7 }));
  // Un state sin marcador (primer guardado) también recibe uno, y queda al final.
  const bare = JSON.stringify({ a: 1, b: 2 });
  assert.equal(patchStateMarker(bare, eventMarkerJson('r3', 2)), '{"a":1,"b":2,"eventStore":{"idb":1,"rev":"r3","n":2}}');
  // El camino rápido corta el texto sin leerlo: funciona aunque el resto no sea un JSON entero.
  assert.equal(patchStateMarker('{no leído,"eventStore":{"idb":1,"rev":"r1","n":1}}', eventMarkerJson('r9', 4)), '{no leído,"eventStore":{"idb":1,"rev":"r9","n":4}}');
  assert.equal(patchStateMarker('no es json', eventMarkerJson('r3', 2)), null);
  assert.equal(patchStateMarker(null, eventMarkerJson('r3', 2)), null);
  assert.equal(patchStateMarker(bare, 'marcador roto'), null);
  assert.deepEqual(markerOfStoredState(JSON.parse(next)), { idb: 1, rev: 'r2', n: 7 });
});

test('la primera vez los turnos y pausas pasan a IndexedDB y el state de localStorage queda sin ellos', async () => {
  const fake = fakeIndexedDB();
  const { data, state } = legacyState();
  const storage = fakeStorage({ [KEY]: JSON.stringify(state) });
  const result = await open(fake, storage);
  assert.equal(result.mode, 'idb');
  assert.equal(result.migrated, true);
  assert.equal(fake.committed.months.size, MONTH_LIST.length);
  const saved = parsedState(storage);
  assert.equal('events' in saved, false);
  assert.equal('pauseHistory' in saved, false);
  assert.deepEqual(saved.dayNotes, state.dayNotes, 'el resto del state no cambia');
  assert.deepEqual(parseEventMarker(saved[STATE_MARKER_FIELD]), { idb: 1, rev: result.rev, n: MONTH_LIST.length });
  assert.deepEqual(stateWithEvents(saved, result.store), { ...state, shiftStartedAt: null });
  assert.deepEqual(result.store.snapshot(), data);
  assert.equal(activeEventStore(), result.store);

  // La segunda apertura lee lo guardado y no migra otra vez.
  const again = await open(fake, storage);
  assert.equal(again.mode, 'idb');
  assert.notEqual(again.migrated, true);
  assert.deepEqual(again.store.snapshot(), data);
});

test('un marcador atrasado se corrige al abrir y no se pierde lo último que se guardó', async () => {
  const fake = fakeIndexedDB();
  const { data, state } = legacyState();
  const storage = fakeStorage({ [KEY]: JSON.stringify(state) });
  const first = await open(fake, storage);
  const oldRaw = storage.getItem(KEY);
  const more = { events: [{ id: 'nuevo', ts: '2026-12-20T14:00:00.000Z', type: 'shift', title: 'Turno iniciado', detail: '', meta: 'manual' }, ...data.events], pauseHistory: data.pauseHistory };
  first.store.stage(more);
  await first.store.whenIdle();
  storage.setItem(KEY, oldRaw);
  const reopened = await open(fake, storage);
  assert.equal(reopened.mode, 'idb');
  assert.equal(reopened.markerStale, true);
  assert.equal(reopened.store.snapshot().events[0].id, 'nuevo');
  assert.equal(parsedState(storage)[STATE_MARKER_FIELD].rev, reopened.rev);
});

test('si una pestaña vieja dejó turnos nuevos dentro de un state con marcador, esos turnos son los que valen', async () => {
  const fake = fakeIndexedDB();
  const { data, state } = legacyState();
  const storage = fakeStorage({ [KEY]: JSON.stringify(state) });
  await open(fake, storage);
  const newer = { events: [{ id: 'de-la-vieja', ts: '2026-12-21T14:00:00.000Z', type: 'shift', title: 'Turno terminado', detail: '', meta: 'manual' }, ...data.events], pauseHistory: data.pauseHistory };
  const withMarker = { ...parsedState(storage), ...newer };
  storage.setItem(KEY, JSON.stringify(withMarker));
  const reopened = await open(fake, storage);
  assert.equal(reopened.mode, 'idb');
  assert.equal(reopened.store.snapshot().events[0].id, 'de-la-vieja');
  const saved = parsedState(storage);
  assert.equal('events' in saved, false);
  assert.equal(saved[STATE_MARKER_FIELD].rev, reopened.store.rev());
});

test('si otra pestaña cambia el state mientras se migra, se copia lo que dejó', async () => {
  const fake = fakeIndexedDB();
  const { data, state } = legacyState();
  const storage = fakeStorage({ [KEY]: JSON.stringify(state) });
  const extra = { id: 'de-la-otra-pestana', ts: '2026-12-22T14:00:00.000Z', type: 'shift', title: 'Turno iniciado', detail: '', meta: 'manual' };
  fake.afterFirstCommit = () => storage.setItem(KEY, JSON.stringify({ ...state, events: [extra, ...data.events] }));
  const result = await open(fake, storage);
  assert.equal(result.mode, 'idb');
  assert.equal(result.store.snapshot().events[0].id, 'de-la-otra-pestana');
  const saved = parsedState(storage);
  assert.equal('events' in saved, false);
  assert.equal(parseEventMarker(saved[STATE_MARKER_FIELD]).rev, result.store.rev());
});

test('sin IndexedDB todo queda dentro de state como antes, y con marcador sin IndexedDB jamás se devuelven cero turnos', async () => {
  const { state } = legacyState();
  const storage = fakeStorage({ [KEY]: JSON.stringify(state) });
  const before = storage.getItem(KEY);
  const legacy = await openEventStoreForState({ key: KEY, idb: null, storage });
  assert.equal(legacy.mode, 'legacy');
  assert.equal(storage.getItem(KEY), before);
  assert.equal(activeEventStore(), null);
  const marked = fakeStorage({ [KEY]: slimStateJson(state, { idb: 1, rev: 'x', n: 5 }) });
  const broken = await openEventStoreForState({ key: KEY, idb: null, storage: marked });
  assert.equal(broken.mode, 'broken');
  assert.equal(eventStoreBroken(), true);
});

test('una migración que falla deja todo dentro de state, sin tocar nada', async () => {
  const fake = fakeIndexedDB();
  fake.failWrites = true;
  const { state } = legacyState();
  const storage = fakeStorage({ [KEY]: JSON.stringify(state) });
  const before = storage.getItem(KEY);
  const result = await open(fake, storage);
  assert.equal(result.mode, 'legacy');
  assert.equal(storage.getItem(KEY), before);
});

// ---------- sync.js con el almacén de turnos y pausas ----------

function syncHarness(storage, { callStore = null } = {}) {
  const source = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?$/gm, '')
    .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
    .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');
  const context = vm.createContext({ ui, translateText, translateMarkup, displayLocale, applySavedColors,
    LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage,
    activeCallStore: callStore || (() => null), callStoreBroken, activeEventStore, eventStoreBroken, slimStateObject, stateWithEvents,
    Date, Math, JSON, Map, Set, Promise, Error, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window: { localStorage: storage, sessionStorage: fakeStorage() },
    setTimeout: () => 1, clearTimeout() {}, getSupabase: () => ({}) });
  vm.runInContext(source, context);
  return code => vm.runInContext(code, context);
}

const SYNC_KEYS = { state: 'propio_shift_tracker_state_es_v4', calls: 'propio_shift_tracker_calls_es_v4', settings: 'propio_shift_tracker_settings_es_v1' };

async function openSynced(extraState = {}) {
  const fake = fakeIndexedDB();
  const { data, state } = legacyState(extraState);
  const storage = fakeStorage({ [SYNC_KEYS.state]: JSON.stringify(state), [SYNC_KEYS.calls]: '[]', [SYNC_KEYS.settings]: '{"b":2}' });
  const result = await openEventStoreForState({ key: SYNC_KEYS.state, idb: fake.idb, storage });
  assert.equal(result.mode, 'idb');
  return { fake, data, state, storage, store: result.store, run: syncHarness(storage) };
}

test('la nube sigue viendo el state completo: readLocalSnapshot le vuelve a poner turnos y pausas y le quita el marcador', async () => {
  const { state, storage, run } = await openSynced();
  assert.equal('events' in JSON.parse(storage.getItem(SYNC_KEYS.state)), false);
  const snapshot = run('readLocalSnapshot()');
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.state)), { ...state });
  assert.equal(STATE_MARKER_FIELD in snapshot.state, false);
  assert.equal(run('localHasData()'), true);
  assert.match(run('describeSnapshot(readLocalSnapshot())'), /\b30\b/, 'el resumen cuenta los 30 eventos del almacén');
});

test('al bajar datos de la nube los turnos y pausas entran al almacén y el state local queda sin ellos', async () => {
  const { storage, store, run, fake } = await openSynced();
  const data = makeData(['2026-10', '2026-11'], 3);
  const cloudState = { shiftStartedAt: null, nube: true, ...data };
  const cloud = { state: cloudState, settings: { t: 2 }, calls: [], updated_at: '2026-12-15T10:00:00Z' };
  await run(`adoptCloud(${JSON.stringify(cloud)}, 'u1')`);
  assert.deepEqual(store.snapshot(), data);
  const saved = JSON.parse(storage.getItem(SYNC_KEYS.state));
  assert.equal('events' in saved, false);
  assert.equal(saved.nube, true);
  assert.deepEqual(parseEventMarker(saved[STATE_MARKER_FIELD]), { idb: 1, rev: store.rev(), n: 2 });
  assert.equal(fake.committed.months.size, 2);
  assert.equal(run('readMeta().dirty'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(run('readLocalSnapshot()').state)), cloudState);
});

test('si falla escribir lo demás al bajar de la nube, los turnos y el state anteriores se restauran', async () => {
  const { storage, store, run, data } = await openSynced();
  const savedBefore = storage.getItem(SYNC_KEYS.state);
  storage.failKeys.add(SYNC_KEYS.calls);
  const cloud = { state: { nube: true, ...makeData(['2027-01'], 2) }, settings: {}, calls: [], updated_at: '2026-12-15T10:00:00Z' };
  await assert.rejects(() => run(`adoptCloud(${JSON.stringify(cloud)}, 'u1')`));
  await store.whenIdle();
  assert.deepEqual(store.snapshot(), data);
  assert.equal(storage.getItem(SYNC_KEYS.state), savedBefore);
});

test('cerrar sesión o cambiar de cuenta vacía también los turnos y pausas', async () => {
  const { storage, store, run, fake } = await openSynced();
  run('clearLocalAppData()');
  await store.whenIdle();
  assert.equal(storage.getItem(SYNC_KEYS.state), null);
  assert.equal(fake.committed.months.size, 0);
  assert.deepEqual(store.snapshot(), { events: [], pauseHistory: [] });
});

test('con el almacén de turnos dañado la nube jamás recibe «cero turnos»', async () => {
  const storage = fakeStorage({ [SYNC_KEYS.state]: slimStateJson({ a: 1 }, { idb: 1, rev: 'x', n: 3 }) });
  const result = await openEventStoreForState({ key: SYNC_KEYS.state, idb: null, storage });
  assert.equal(result.mode, 'broken');
  const run = syncHarness(storage);
  assert.throws(() => run('readLocalSnapshot()'), /EVENT_STORE_UNAVAILABLE/);
  assert.throws(() => run('localHasData()'), /EVENT_STORE_UNAVAILABLE/);
});

test('una pestaña con los turnos atrasados no sube su historia vieja: otra pestaña ya guardó más nuevo', async () => {
  const { storage, store, run } = await openSynced();
  assert.doesNotThrow(() => run('readLocalSnapshot()'));
  const saved = JSON.parse(storage.getItem(SYNC_KEYS.state));
  storage.setItem(SYNC_KEYS.state, JSON.stringify({ ...saved, eventStore: { idb: 1, rev: 'de-otra-pestana', n: store.monthCount() } }));
  assert.throws(() => run('readLocalSnapshot()'), /EVENT_STORE_STALE/);
  storage.setItem(SYNC_KEYS.state, JSON.stringify({ ...saved, eventStore: { idb: 1, rev: store.rev(), n: store.monthCount() } }));
  assert.doesNotThrow(() => run('readLocalSnapshot()'));
});

// ---------- Guardado de la app (persistFullSnapshot y saveStateOnly de app-main.js) ----------

function functions(file, names) {
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const declarations = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(node => node.declaration || node).filter(node => node.type === 'FunctionDeclaration');
  return names.map(name => {
    const node = declarations.find(node => node.id.name === name);
    assert.ok(node, name);
    return source.slice(node.start, node.end);
  }).join('\n');
}

function persistHarness({ withStore }) {
  const values = new Map();
  const writes = [];
  const staged = [];
  const failures = { quota: false };
  const eventStore = withStore ? { stage: data => { staged.push(JSON.parse(JSON.stringify(data))); } } : null;
  const h = vm.createContext({ Date, STORAGE_KEY: 'state', CALLS_KEY: 'calls', SETTINGS_KEY: 'settings',
    state: { shiftStartedAt: null, dayNotes: {}, events: [{ id: 'e1', ts: '2026-12-01T14:00:00.000Z' }], pauseHistory: [{ id: 'p1', startedAt: '2026-12-01T16:00:00.000Z' }] },
    calls: [], settings: {}, slimStateJson, activeEventStore: () => eventStore, activeCallStore: () => null,
    localStorageRevision: { isCurrent: () => true, record() {} }, settingsWithinBudget: () => true,
    reportLocalPersistenceFailure() {}, STORAGE_QUOTA_TOAST: 'lleno', toast() {}, render() {}, liveChangeIsToday: () => true,
    localStorage: { getItem: key => values.get(key) ?? null,
      setItem(key, value) { if (failures.quota && key === 'state') throw new DOMException('sin espacio', 'QuotaExceededError'); writes.push(key); values.set(key, value); },
      removeItem: key => values.delete(key) } });
  vm.runInContext('let storageSnapshotPending = false;\nlet pastDaysRevision = 0;\nlet eventMarker = { idb: 1, rev: \'r0\', n: 1 };\n'
    + functions('../js/app-main.js', ['safeLocalStorageSet', 'canPersistLocalChanges', 'saveAll', 'persistFullSnapshot', 'saveStateOnly', 'saveSettingsOnly']), h);
  return { h, values, writes, staged, failures };
}

test('guardar con el almacén de turnos escribe el state sin ellos y anota los meses', () => {
  const { h, values, writes, staged } = persistHarness({ withStore: true });
  assert.equal(h.saveStateOnly({ live: true }), true);
  const saved = JSON.parse(values.get('state'));
  assert.equal('events' in saved, false);
  assert.equal('pauseHistory' in saved, false);
  assert.deepEqual(saved[STATE_MARKER_FIELD], { idb: 1, rev: 'r0', n: 1 });
  assert.deepEqual(staged.at(-1), { events: h.state.events, pauseHistory: h.state.pauseHistory });
  writes.length = 0; staged.length = 0;
  assert.equal(h.saveAll({ render: false }), true);
  assert.equal(JSON.parse(values.get('state')).dayNotes !== undefined, true);
  assert.equal(staged.length, 1);
});

test('un cambio solo de turnos no reescribe el state local pero sí se anota en el almacén', () => {
  const { h, writes, staged } = persistHarness({ withStore: true });
  h.saveAll({ render: false });
  writes.length = 0; staged.length = 0;
  h.state.events.unshift({ id: 'e2', ts: '2026-12-02T14:00:00.000Z' });
  h.saveAll({ render: false });
  assert.deepEqual(writes, []);
  assert.equal(staged.length, 1);
  assert.equal(staged[0].events.length, 2);
});

test('si el state no se pudo guardar tampoco se anotan los turnos', () => {
  const { h, staged, failures } = persistHarness({ withStore: true });
  failures.quota = true;
  assert.equal(h.saveStateOnly(), false);
  assert.equal(staged.length, 0);
  assert.equal(h.saveAll({ render: false }), false);
  assert.equal(staged.length, 0);
});

test('sin almacén de turnos el state se guarda completo como siempre', () => {
  const { h, values } = persistHarness({ withStore: false });
  h.saveStateOnly();
  const saved = JSON.parse(values.get('state'));
  assert.equal(saved.events.length, 1);
  assert.equal(saved.pauseHistory.length, 1);
  assert.equal(STATE_MARKER_FIELD in saved, false);
});
