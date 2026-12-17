import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { encryptRecoveryBundle, decryptRecoveryBundle } from '../lib/recovery-crypto.js';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';
import { restoreRecoveryBundle, restoreRecoveryParts } from '../lib/restore-recovery.js';
import { exportRecoveryParts, previousId } from '../lib/recovery-export.js';
import { runRecoveryBackup, manifestPath, legacyPath, partPath, parsePart } from '../lib/recovery-run.js';
import { readRecoveryManifest, recoveryParts } from '../lib/recovery-files.js';
import { cleanDiagnostic } from '../lib/diagnostic-redaction.js';

const idle = async () => {};
const TABLES = ['auth_users', 'auth_identities', 'profiles', 'user_data', 'calls', 'daily_backups'];
const canon = rows => rows.map(row => JSON.stringify(row)).sort();
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

async function collect(rpc, options = {}) {
  const bundles = [];
  const result = await exportRecoveryParts(rpc, async bundle => { bundles.push(bundle); }, { wait: idle, ...options });
  return { bundles, ...result };
}
const rowsOf = (bundles, key) => bundles.flatMap(bundle => bundle[key]);

// The two calls the server makes, answered by a real Postgres.
function postgresRpc(db, perPart = {}) {
  return async (name, body) => {
    perPart[body.p_part] = (perPart[body.p_part] || 0) + 1;
    if (name === 'export_recovery_page') return (await db.query('select public.export_recovery_page($1::text,$2::jsonb,$3::integer) as r',
      [body.p_part, body.p_after == null ? null : JSON.stringify(body.p_after), body.p_budget])).rows[0].r;
    if (name === 'export_recovery_schema') return (await db.query('select public.export_recovery_schema($1::text) as r', [body.p_part])).rows[0].r;
    throw new Error(`unexpected ${name}`);
  };
}

test('the paged export gives the same bundle as the single SQL function and restores in Postgres', async () => {
  const db = await applicationDatabase();
  try {
    for (const id of [A, B, C]) {
      await db.query(`insert into auth.users(id,email) values($1,$2)`, [id, `${id.slice(0, 2)}@example.invalid`]);
      await db.query(`insert into auth.identities(id,user_id,provider,identity_data) values(gen_random_uuid(),$1,'google','{}')`, [id]);
    }
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1,g::text,jsonb_build_object('id',g::text,'duration',60,'note',md5(g::text)) from generate_series(1,1300) g`, [A]);
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'only','{"id":"only"}')`, [B]);
    await db.query(`update public.user_data set state=jsonb_build_object('events',
      (select jsonb_agg(jsonb_build_object('i',g,'note',md5(g::text))) from generate_series(1,3000) g)) where user_id=$1`, [A]);
    await db.query('select public.create_daily_backup()');
    await db.query(`insert into public.daily_backups(backup_date,user_id,snapshot)
      select current_date-g,user_id,snapshot from public.daily_backups,generate_series(1,5) g`);
    const original = (await db.query('select public.export_recovery_bundle() as bundle')).rows[0].bundle;
    assert.equal(original.calls.length, 1301);
    assert.equal(original.daily_backups.length, 18);

    const perPart = {};
    const { bundles, complete, stats } = await collect(postgresRpc(db, perPart), { budget: 30000, partAccounts: 1 });
    assert.equal(complete, true);
    assert.equal(bundles.length, 3, 'one part per account with partAccounts 1');
    for (const bundle of bundles) {
      assert.equal(bundle.format, original.format);
      assert.equal(bundle.schema_version, original.schema_version);
      assert.deepEqual(Object.keys(bundle.schema_manifest).sort(), Object.keys(original.schema_manifest).sort());
      for (const key of Object.keys(original.schema_manifest)) assert.deepEqual(canon(bundle.schema_manifest[key]), canon(original.schema_manifest[key]), `schema ${key}`);
    }
    for (const key of TABLES) assert.deepEqual(canon(rowsOf(bundles, key)), key === 'daily_backups' ? [] : canon(original[key]), key);
    assert.ok(perPart.user_data > 1 && perPart.calls > 1, 'small budgets must split large tables into several pages');
    assert.equal(perPart.daily_backups, undefined);
    assert.equal(stats.leftOut, 0);
    assert.equal(stats.accounts, 3);

    const target = await applicationDatabase();
    try {
      const counts = await restoreRecoveryParts(target, bundles);
      assert.equal(counts.auth_users, 3); assert.equal(counts.calls, 1301); assert.equal(counts.daily_backups, 0);
      for (const query of ['select user_id,call_id,payload,created_at,updated_at from public.calls order by user_id,call_id',
        'select user_id,state,settings,updated_at from public.user_data order by user_id'])
        assert.deepEqual((await target.query(query)).rows, (await db.query(query)).rows, query);
    } finally { await target.close(); }

    await assert.rejects(postgresRpc(db)('export_recovery_page', { p_part: 'secrets', p_after: null, p_budget: 1 }), /EXPORT_PART_UNKNOWN/);
    await assert.rejects(postgresRpc(db)('export_recovery_schema', { p_part: 'secrets' }), /EXPORT_PART_UNKNOWN/);
    await db.exec(`set role authenticated; set request.jwt.claim.sub='${A}';`);
    await assert.rejects(db.query(`select public.export_recovery_page('calls')`), /permission denied/);
    await assert.rejects(db.query(`select public.export_recovery_schema('columns')`), /permission denied/);
    await assert.rejects(db.query(`select public.export_recovery_stamp()`), /permission denied/);
  } finally { await db.close(); }
});

// The same tables in memory, paged by the same keys as export_recovery_page.
const KEYS = { auth_users: ['id'], auth_identities: ['id'], profiles: ['user_id'], user_data: ['user_id'], calls: ['user_id', 'call_id'], event_months: ['user_id', 'month'], daily_backups: ['backup_date', 'user_id'] };
const compare = (left, right) => { for (let i = 0; i < left.length; i++) { if (left[i] < right[i]) return -1; if (left[i] > right[i]) return 1; } return 0; };
function fakeRpc(data, { failures = {}, pageSize = 2, before = () => {} } = {}) {
  const seen = {};
  return async (name, body) => {
    const key = `${name}:${body.p_part}`; seen[key] = (seen[key] || 0) + 1;
    before(name, body);
    if (failures[key]?.(seen[key])) throw new Error('OPERATIONS_DATABASE_UNAVAILABLE export_recovery_page http_500 code_57014');
    if (name === 'export_recovery_schema') return [{ part: body.p_part }];
    const columns = KEYS[body.p_part];
    const sorted = [...(data[body.p_part] || [])].sort((x, y) => compare(columns.map(c => x[c]), columns.map(c => y[c])));
    const rest = body.p_after ? sorted.filter(row => compare(columns.map(c => row[c]), body.p_after) > 0) : sorted;
    const page = rest.slice(0, pageSize);
    return { rows: page, next: rest.length > pageSize ? columns.map(c => page.at(-1)[c]) : null };
  };
}
const old = '2020-01-01T00:00:00+00:00';
const sample = () => ({
  auth_users: [{ id: A }, { id: B }, { id: C }], auth_identities: [{ id: 'i1', user_id: A }],
  profiles: [{ user_id: A }, { user_id: B }, { user_id: C }],
  user_data: [{ user_id: A, updated_at: old }, { user_id: B, updated_at: old }, { user_id: C, updated_at: old }],
  calls: [{ user_id: A, call_id: '1' }, { user_id: A, call_id: '2' }, { user_id: B, call_id: '3' }], daily_backups: [],
});

test('a failing page is repeated once and the failure names the page that broke', async () => {
  const once = fakeRpc(sample(), { failures: { 'export_recovery_page:calls': n => n === 1 } });
  const { bundles } = await collect(once);
  assert.equal(rowsOf(bundles, 'calls').length, 3);
  const always = fakeRpc(sample(), { failures: { 'export_recovery_page:calls': () => true } });
  await assert.rejects(collect(always), error => /code_57014 calls#1$/.test(error.message) && error.name === 'Error');
  const schema = fakeRpc(sample(), { failures: { 'export_recovery_schema:policies': () => true } });
  await assert.rejects(collect(schema), /schema_policies$/);
  assert.match(cleanDiagnostic('OPERATIONS_DATABASE_UNAVAILABLE export_recovery_page http_500 code_57014 daily_backups#3', 160), /code_57014 daily_backups#3$/);
});

test('rows of an account deleted during the run are left out and a broken cursor never loops', async () => {
  const data = sample();
  const outsiderId = '15555555-5555-4555-8555-555555555555'; // sorts between A and B, is not listed
  data.calls.push({ user_id: outsiderId, call_id: '9' });
  data.user_data.push({ user_id: outsiderId, updated_at: old });
  const outsider = await collect(fakeRpc(data));
  assert.equal(outsider.stats.leftOut, 1);
  assert.equal(rowsOf(outsider.bundles, 'calls').length, 3);
  assert.deepEqual(rowsOf(outsider.bundles, 'user_data').map(row => row.user_id), [A, B, C]);

  // B is listed at the start and deleted, with everything it owns, while A is read.
  const live = sample();
  const gone = fakeRpc(live, { before: (name, body) => {
    if (body.p_part === 'user_data' && live.auth_users.some(user => user.id === B)) {
      for (const key of ['auth_users', 'profiles', 'user_data', 'calls']) live[key] = live[key].filter(row => (row.user_id || row.id) !== B);
    }
  } });
  const result = await collect(gone, { partAccounts: 10 });
  assert.deepEqual(rowsOf(result.bundles, 'auth_users').map(row => row.id), [A, C]);
  assert.equal(rowsOf(result.bundles, 'calls').some(row => row.user_id === B), false);
  assert.equal(result.stats.leftOut, 1);

  const stuck = async (name, body) => name === 'export_recovery_schema' ? [] : { rows: [{ id: A, user_id: A }], next: body.p_after || [1] };
  await assert.rejects(collect(stuck), /EXPORT_CURSOR_STUCK/);
  const empty = sample(); empty.auth_users = [];
  await assert.rejects(collect(fakeRpc(empty)), /EXPORT_NO_ACCOUNTS/);
});

// Real Postgres behind the same calls the server makes, with a hook that runs
// right after a page of the calls table was read, where a sync can land.
async function liveDatabase(afterCalls = async () => {}) {
  const db = await applicationDatabase(), user = A;
  await db.query(`insert into auth.users(id,email) values($1,'a@example.invalid')`, [user]);
  await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'1','{"id":"1"}')`, [user]);
  const inner = postgresRpc(db);
  const rpc = async (name, body) => {
    const result = await inner(name, body);
    if (body.p_part === 'calls' && !result.next) await afterCalls(db, user);
    return result;
  };
  return { db, rpc, user };
}
const sync = async (db, user, id) => {
  await db.query('begin');
  await db.query(`insert into public.calls(user_id,call_id,payload) values($1,$2,'{}')`, [user, id]);
  await db.query(`update public.user_data set state=jsonb_build_object('lastCall',$2::text) where user_id=$1`, [user, id]);
  await db.query('commit');
};

test('a save that lands during the export is never mixed into the copy', async () => {
  let saved = false;
  const { db, rpc } = await liveDatabase(async (database, user) => { if (!saved) { saved = true; await sync(database, user, '2'); } });
  try {
    const { bundles, stats } = await collect(rpc);
    assert.ok(stats.reread >= 1, 'an account that just saved is read again');
    assert.equal(rowsOf(bundles, 'user_data')[0].state.lastCall, '2');
    assert.deepEqual(rowsOf(bundles, 'calls').map(row => row.call_id).sort(), ['1', '2']);
  } finally { await db.close(); }
});

test('data that never stops changing fails the backup instead of keeping a mixed copy', async () => {
  let id = 1;
  const { db, rpc } = await liveDatabase((database, user) => sync(database, user, String(++id)));
  try {
    await assert.rejects(collect(rpc), /EXPORT_DATA_CHANGING/);
    assert.equal(id, 5, 'the first read and three more passes');
  } finally { await db.close(); }
});

test('a save by one account never makes the others be read again', async () => {
  const db = await applicationDatabase();
  try {
    for (const id of [A, B]) await db.query(`insert into auth.users(id,email) values($1,$2)`, [id, `${id.slice(0, 2)}@example.invalid`]);
    await db.exec('alter table public.user_data disable trigger user_data_touch_updated_at');
    await db.query(`update public.user_data set updated_at=now()-interval '1 day' where user_id=$1`, [B]);
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'1','{}'),($2,'1','{}')`, [A, B]);
    const { stats } = await collect(postgresRpc(db), { partAccounts: 1 });
    assert.equal(stats.reread, 1, 'only the account that saved a moment ago');
  } finally { await db.close(); }
});

test('a page is measured by the JSON it returns, not by its compressed size on disk', async () => {
  const { db, rpc, user } = await liveDatabase();
  try {
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1,'big'||g,jsonb_build_object('note',repeat('x',60000)) from generate_series(1,20) g`, [user]);
    let after = null, total = 0;
    do {
      const page = await rpc('export_recovery_page', { p_part: 'calls', p_after: after, p_budget: 200000 });
      assert.ok(JSON.stringify(page.rows).length <= 201000, 'page over budget');
      total += page.rows.length; after = page.next;
    } while (after);
    assert.equal(total, 21);
  } finally { await db.close(); }
});

test('the nightly copy holds each call once and a recovered project starts its own daily copies', async () => {
  const { db, rpc, user } = await liveDatabase();
  try {
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1,'c'||g,jsonb_build_object('id','c'||g,'note','only-once-'||g) from generate_series(1,300) g`, [user]);
    await db.query(`update public.user_data set settings='{"theme":"lavender"}',created_at=now()-interval '3 days' where user_id=$1`, [user]);
    await db.query('select public.create_daily_backup()');
    await db.query(`insert into public.daily_backups(backup_date,user_id,snapshot)
      select current_date-g,user_id,snapshot from public.daily_backups,generate_series(1,30) g`);
    const { bundles } = await collect(rpc);
    assert.equal(rowsOf(bundles, 'daily_backups').length, 0);
    assert.equal(JSON.stringify(bundles).split('"only-once-7"').length - 1, 1);

    const recovered = bundles.map(bundle => decryptRecoveryBundle(encryptRecoveryBundle(bundle, publicKey), privateKey));
    const target = await applicationDatabase();
    try {
      await restoreRecoveryParts(target, recovered);
      for (const query of ['select user_id,call_id,payload from public.calls order by call_id',
        'select user_id,state,settings,calls from public.user_data'])
        assert.deepEqual((await target.query(query)).rows, (await db.query(query)).rows, query);
      const copies = (await target.query(`select backup_date=current_date as today,jsonb_array_length(snapshot->'calls') as calls from public.daily_backups`)).rows;
      assert.deepEqual(copies, [{ today: true, calls: 301 }]);
      const { r: readiness } = (await target.query('select public.production_readiness() as r')).rows[0];
      assert.equal(readiness.checks.backup_coverage, true);
      const { revision } = (await target.query('select updated_at::text as revision from public.user_data')).rows[0];
      const back = (await target.query('select public.restore_user_backup($1,current_date,$2::timestamptz) as r', [user, revision])).rows[0].r;
      assert.equal(back.ok, true);
    } finally { await target.close(); }
  } finally { await db.close(); }
});

test('restoring parts works with accounts that wiped their data and with names the signup rule would swap', async () => {
  const db = await applicationDatabase();
  const swapped = '99999999-9999-4999-8999-999999999999';
  try {
    // Both e-mails start with "juan": the second account created gets "juan1".
    await db.query(`insert into auth.users(id,email) values($1,'juan@a.invalid')`, [swapped]);
    await db.query(`insert into auth.users(id,email) values($1,'juan@b.invalid')`, [A]);
    await db.query(`insert into auth.users(id,email) values($1,'eva@a.invalid')`, [B]);
    await db.query(`delete from public.user_data where user_id=$1`, [B]); // she wiped her data
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'1','{"id":"1"}')`, [A]);
    const { bundles } = await collect(postgresRpc(db), { partAccounts: 1 });
    assert.equal(bundles.length, 3);
    const target = await applicationDatabase();
    try {
      // Each backup shape alone: in one bundle and as several parts.
      const counts = await restoreRecoveryParts(target, bundles);
      assert.deepEqual([counts.auth_users, counts.profiles, counts.user_data, counts.calls], [3, 3, 2, 1]);
      for (const query of ['select user_id,username from public.profiles order by user_id', 'select user_id from public.user_data order by user_id'])
        assert.deepEqual((await target.query(query)).rows, (await db.query(query)).rows, query);
    } finally { await target.close(); }
    const single = await applicationDatabase();
    try {
      const whole = Object.fromEntries(TABLES.map(key => [key, rowsOf(bundles, key)]));
      const counts = await restoreRecoveryBundle(single, { ...bundles[0], ...whole });
      assert.equal(counts.user_data, 2);
    } finally { await single.close(); }
  } finally { await db.close(); }
});

test('stalled calls end inside the time budget so the failure can still be recorded', async () => {
  let clock = 0; const given = [];
  const stalled = async (name, body, { timeout }) => { given.push(timeout); clock += timeout; throw new Error('timeout'); };
  await assert.rejects(collect(stalled, { now: () => clock, retries: 5, deadlineMs: 40000 }), /auth_users#1$/);
  assert.deepEqual(given, [15000, 15000, 10000]);
  assert.equal(clock, 40000);
});

test('the id right below an account is where a page that includes it starts', () => {
  assert.equal(previousId('99999999-9999-4999-8999-999999999999'), '99999999-9999-4999-8999-999999999998');
  assert.equal(previousId('00000000-0000-0000-0000-000000000000'), '00000000-0000-0000-0000-000000000000');
  assert.equal(previousId('10000000-0000-0000-0000-000000000000'), '0fffffff-ffff-ffff-ffff-ffffffffffff');
});

// ---- the nightly run: parts, manifest, continuing, retention ----

function memoryStore(initial = {}) {
  const files = new Map(Object.entries(initial)), written = [], removed = [];
  return {
    files, written, removed,
    async list(prefix) { return [...files].filter(([name]) => name.startsWith(prefix)).map(([pathname, text]) => ({ pathname, url: `mem:${pathname}`, size: Buffer.byteLength(text) })); },
    async write(pathname, text) { if (files.has(pathname)) return 'exists'; files.set(pathname, text); written.push(pathname); return 'saved'; },
    async remove(urls) { for (const url of urls) { files.delete(url.slice(4)); removed.push(url.slice(4)); } },
  };
}
const fiveAccounts = () => {
  const ids = ['1', '2', '3', '4', '5'].map(n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`);
  return { ids, data: {
    auth_users: ids.map(id => ({ id })), auth_identities: [], profiles: ids.map(user_id => ({ user_id })),
    user_data: ids.map(user_id => ({ user_id, updated_at: old })),
    calls: ids.flatMap((user_id, n) => Array.from({ length: n + 1 }, (_, k) => ({ user_id, call_id: `c${k}` }))), daily_backups: [],
  } };
};
const partsOf = (store, day) => [...store.files].filter(([name]) => parsePart(name)?.day === day).sort(([x], [y]) => x < y ? -1 : 1)
  .map(([, text]) => decryptRecoveryBundle(JSON.parse(text), privateKey));
const DAY = '2026-12-17';

test('a night is saved as parts and the manifest is written last', async () => {
  const { ids, data } = fiveAccounts(), store = memoryStore();
  const result = await runRecoveryBackup({ rpc: fakeRpc(data), store, publicKey, day: DAY, exportOptions: { partAccounts: 2, wait: idle } });
  assert.equal(result.status, 'done');
  assert.equal(result.parts, 3);
  assert.equal(store.written.at(-1), manifestPath(DAY));
  assert.equal(store.written.length, 4);
  const bundles = partsOf(store, DAY);
  assert.deepEqual(rowsOf(bundles, 'auth_users').map(row => row.id), ids);
  assert.equal(rowsOf(bundles, 'calls').length, 15);
  const manifest = JSON.parse(store.files.get(manifestPath(DAY)));
  assert.equal(manifest.complete, true);
  assert.equal(manifest.accounts, 5); assert.equal(manifest.calls, 15);
  assert.deepEqual(manifest.parts.map(part => part.pathname), store.written.slice(0, 3));
  assert.ok(manifest.parts.every(part => part.size === Buffer.byteLength(store.files.get(part.pathname))));
  assert.doesNotMatch(JSON.stringify([...store.files.keys()]), /@|password/);
});

test('a run that runs out of time is continued by the next one without repeating or skipping an account', async () => {
  const { ids, data } = fiveAccounts(), store = memoryStore();
  let clock = 0;
  const rpc = fakeRpc(data, { before: () => { clock += 1000; } });
  const run = () => runRecoveryBackup({ rpc, store, publicKey, day: DAY, now: () => clock, exportOptions: { partAccounts: 1, softMs: 20000, wait: idle } });
  const statuses = [];
  for (let attempt = 0; attempt < 6 && statuses.at(-1) !== 'done'; attempt++) {
    statuses.push((await run()).status);
    if (statuses.at(-1) === 'partial') assert.equal(store.files.has(manifestPath(DAY)), false, 'no manifest while accounts are missing');
  }
  assert.equal(statuses.at(-1), 'done');
  assert.ok(statuses.filter(status => status === 'partial').length >= 1, 'it needed more than one run');
  const bundles = partsOf(store, DAY);
  assert.deepEqual(rowsOf(bundles, 'auth_users').map(row => row.id), ids);
  assert.equal(rowsOf(bundles, 'calls').length, 15);
  const names = [...store.files.keys()].filter(name => parsePart(name)).map(name => parsePart(name).index);
  assert.deepEqual(names.sort(), [1, 2, 3, 4, 5]);
  assert.equal(store.written.at(-1), manifestPath(DAY));
  // A later run of the same day sees the manifest and does not read anything.
  const before = store.written.length;
  const again = await runRecoveryBackup({ rpc: async () => assert.fail('exported a finished day'), store, publicKey, day: DAY });
  assert.equal(again.existing, true); assert.equal(store.written.length, before);
});

test('a finished day, in either format, is not exported again and old nights are removed', async () => {
  const store = memoryStore({
    [legacyPath(DAY)]: '{}', [legacyPath('2026-10-01')]: '{}', [manifestPath('2026-11-10')]: '{}',
    ['recovery/2026-11-10/0001_' + A + '_1_1.json']: '{}', [manifestPath('2026-11-20')]: '{}', [legacyPath('2026-12-16')]: '{}',
  });
  const result = await runRecoveryBackup({ rpc: async () => assert.fail('exported a finished day'), store, publicKey, day: DAY });
  assert.equal(result.status, 'done'); assert.equal(result.existing, true);
  assert.deepEqual(store.removed.sort(), [legacyPath('2026-10-01'), 'recovery/2026-11-10/0001_' + A + '_1_1.json', manifestPath('2026-11-10')].sort());
  assert.equal(store.files.has(manifestPath('2026-11-20')), true, 'a night inside the 31 days stays');
  // The 31st night counts today: 30 days before today is the oldest one kept.
  const edge = memoryStore({ [legacyPath(DAY)]: '{}', [legacyPath('2026-11-17')]: '{}', [legacyPath('2026-11-16')]: '{}' });
  await runRecoveryBackup({ rpc: async () => assert.fail('x'), store: edge, publicKey, day: DAY });
  assert.deepEqual(edge.removed, [legacyPath('2026-11-16')]);
});

test('the backup stops visibly before the free storage of the Blob store is used up', async () => {
  const { data } = fiveAccounts(), store = memoryStore({ [legacyPath('2026-12-16')]: 'x'.repeat(5000) });
  const steps = [];
  await assert.rejects(runRecoveryBackup({ rpc: fakeRpc(data), store, publicKey, day: DAY, storageLimit: 6000, onStep: step => steps.push(step),
    exportOptions: { wait: idle } }), /BACKUP_STORAGE_FULL/);
  assert.equal(steps.at(-1), 'encrypt');
  assert.deepEqual(store.written, [], 'nothing is half written');
  await assert.rejects(runRecoveryBackup({ rpc: fakeRpc(data), store: memoryStore(), publicKey, day: DAY, partMax: 100, exportOptions: { wait: idle } }), /BACKUP_PART_TOO_LARGE/);
  await assert.rejects(runRecoveryBackup({ rpc: fakeRpc(data), store: memoryStore({ [legacyPath('2026-12-01')]: '{}' }), publicKey, day: DAY, maxBlobs: 0 }), /BACKUP_RETENTION_REVIEW_REQUIRED/);
});

test('two runs saving the same part: the second one stops without breaking the first', async () => {
  const { data } = fiveAccounts(), store = memoryStore();
  const first = await runRecoveryBackup({ rpc: fakeRpc(data), store, publicKey, day: DAY, exportOptions: { partAccounts: 2, wait: idle, softMs: -1 } });
  assert.equal(first.status, 'partial');
  // This run listed an empty store, but the first part already exists there.
  const racing = { ...store, async list() { return []; } };
  const second = await runRecoveryBackup({ rpc: fakeRpc(data), store: racing, publicKey, day: DAY, exportOptions: { partAccounts: 2, wait: idle, softMs: -1 } });
  assert.equal(second.status, 'partial'); assert.equal(second.lostRace, true);
  assert.equal(store.files.has(manifestPath(DAY)), false);
});

test('a downloaded folder is checked against its manifest before it is restored', async () => {
  const { ids, data } = fiveAccounts(), store = memoryStore();
  await runRecoveryBackup({ rpc: fakeRpc(data), store, publicKey, day: DAY, exportOptions: { partAccounts: 2, wait: idle } });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-day-'));
  try {
    for (const [name, text] of store.files) if (name.startsWith(`recovery/${DAY}/`)) fs.writeFileSync(path.join(folder, path.basename(name)), text);
    const manifest = await readRecoveryManifest(folder);
    const seen = [];
    for await (const bundle of recoveryParts(folder, manifest, privateKey)) seen.push(...bundle.auth_users.map(row => row.id));
    assert.deepEqual(seen, ids);
    const damaged = path.join(folder, path.basename(manifest.parts[1].pathname));
    fs.writeFileSync(damaged, fs.readFileSync(damaged, 'utf8') + ' ');
    await assert.rejects(async () => { for await (const _ of recoveryParts(folder, manifest, privateKey)); }, /BACKUP_PART_DAMAGED/);
    fs.writeFileSync(damaged, store.files.get(manifest.parts[1].pathname));
    fs.rmSync(path.join(folder, path.basename(manifest.parts[2].pathname)));
    await assert.rejects(async () => { for await (const _ of recoveryParts(folder, manifest, privateKey)); }, /ENOENT/);
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ ...manifest, complete: false }));
    await assert.rejects(readRecoveryManifest(folder), /BACKUP_MANIFEST_INVALID/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('the nightly backup asks for pages, not for the whole bundle, and the function has room to finish', () => {
  const operations = fs.readFileSync(new URL('../api/operations.js', import.meta.url), 'utf8');
  assert.match(operations, /runRecoveryBackup\(/);
  assert.doesNotMatch(operations, /rpc\('export_recovery_bundle'\)/);
  const config = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(config.functions['api/operations.js'].maxDuration >= 300, 'a run has 270 s of database calls');
  const last = Number(/LAST_BACKUP_HOUR_UTC = (\d+)/.exec(operations)[1]);
  const hours = config.crons.filter(cron => cron.path.startsWith('/api/operations')).map(cron => cron.schedule.split(' ')).filter(([minute, , day]) => minute === '27' && day === '*').map(fields => Number(fields[1]));
  assert.deepEqual(hours.sort((x, y) => x - y), Array.from({ length: last - 4 }, (_, k) => 5 + k), 'one entry per hour from 05 to the last one, so a run can be continued');
  assert.equal(new Set(config.crons.map(cron => cron.path)).size, config.crons.length, 'every entry has its own path');
});
