import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import { decryptRecoveryBundle } from '../lib/recovery-crypto.js';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';
import { restoreRecoveryParts } from '../lib/restore-recovery.js';
import { exportRecoveryParts } from '../lib/recovery-export.js';
import { runRecoveryBackup, manifestPath, parsePart } from '../lib/recovery-run.js';
import { readRecoveryManifest, recoveryParts } from '../lib/recovery-files.js';

const idle = async () => {};
const canon = rows => rows.map(row => JSON.stringify(row)).sort();
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const rowsOf = (bundles, key) => bundles.flatMap(bundle => bundle[key]);
const SCRIPT = fileURLToPath(new URL('../scripts/recover-portable-backup.mjs', import.meta.url));

async function collect(rpc, options = {}) {
  const bundles = [];
  const result = await exportRecoveryParts(rpc, async bundle => { bundles.push(bundle); }, { wait: idle, ...options });
  return { bundles, ...result };
}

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

const monthPayload = (key, count = 1) => ({
  month: key,
  events: Array.from({ length: count }, (_, i) => ({ id: `${key}-e${i}`, ts: `${key}-0${i + 1}T14:00:00.000Z`, type: 'shift', title: 'Turno iniciado' })),
  pauseHistory: [{ id: `${key}-p`, type: 'break', startedAt: `${key}-02T15:00:00.000Z`, endedAt: `${key}-02T15:10:00.000Z` }],
});
async function saveMonth(db, user, key, count) {
  await db.query('begin');
  await db.query(`insert into public.event_months(user_id,month,payload) values($1,$2,$3::jsonb)
    on conflict (user_id,month) do update set payload=excluded.payload, updated_at=now()`, [user, key, JSON.stringify(monthPayload(key, count))]);
  await db.query(`update public.user_data set state=jsonb_build_object('last',$2::text) where user_id=$1`, [user, `${key}:${count}:${Math.random()}`]);
  await db.query('commit');
}

test('el respaldo por tandas trae los meses de cada cuenta igual que la función SQL y se restaura en Postgres', async () => {
  const db = await applicationDatabase();
  try {
    for (const id of [A, B, C]) await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${id.slice(0, 2)}@example.invalid`]);
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'c1','{"id":"c1"}'),($2,'c2','{"id":"c2"}')`, [A, B]);
    // 14 meses de A (unos 18 KB cada uno), 1 de B y ninguno de C.
    await db.query(`insert into public.event_months(user_id,month,payload)
      select $1, to_char(date '2025-01-01' + (g || ' month')::interval, 'YYYY-MM'),
        jsonb_build_object('month', to_char(date '2025-01-01' + (g || ' month')::interval, 'YYYY-MM'),
          'events', (select jsonb_agg(jsonb_build_object('id', md5(g::text || e::text), 'note', md5(e::text))) from generate_series(1,200) e),
          'pauseHistory', '[]'::jsonb)
      from generate_series(0,13) g`, [A]);
    await db.query(`insert into public.event_months(user_id,month,payload) values($1,'2026-12',$2::jsonb)`, [B, JSON.stringify(monthPayload('2026-12', 4))]);
    const original = (await db.query('select public.export_recovery_bundle() as bundle')).rows[0].bundle;
    assert.equal(original.event_months.length, 15);

    const perPart = {};
    const { bundles, complete, stats } = await collect(postgresRpc(db, perPart), { budget: 30000, partAccounts: 1 });
    assert.equal(complete, true);
    assert.equal(bundles.length, 3);
    assert.deepEqual(canon(rowsOf(bundles, 'event_months')), canon(original.event_months));
    assert.deepEqual(bundles.map(bundle => bundle.event_months.map(row => row.user_id).filter((id, at, all) => all.indexOf(id) === at)),
      [[A], [B], []], 'los meses de una cuenta viajan en la parte de esa cuenta');
    assert.ok(perPart.event_months > 1, 'con un presupuesto chico la tabla se lee en varias tandas');
    assert.equal(stats.months, 15);

    const target = await applicationDatabase();
    try {
      const counts = await restoreRecoveryParts(target, bundles);
      assert.equal(counts.event_months, 15);
      const query = 'select user_id,month,payload,created_at,updated_at from public.event_months order by user_id,month';
      assert.deepEqual((await target.query(query)).rows, (await db.query(query)).rows);
      // La copia diaria que crea la restauración ya lleva los meses.
      const copy = (await target.query(`select jsonb_array_length(snapshot->'event_months') as n from public.daily_backups where user_id=$1`, [A])).rows;
      assert.deepEqual(copy, [{ n: 14 }]);
    } finally { await target.close(); }
  } finally { await db.close(); }
});

test('un respaldo hecho antes de los meses se restaura, y uno con meses mal armados se rechaza', async () => {
  const db = await applicationDatabase();
  try {
    await db.query('insert into auth.users(id,email) values($1,$2)', [A, 'a@example.invalid']);
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'c1','{"id":"c1"}')`, [A]);
    await saveMonth(db, A, '2026-11', 2);
    const { bundles } = await collect(postgresRpc(db));
    assert.equal(rowsOf(bundles, 'event_months').length, 1);

    const withoutMonths = bundles.map(({ event_months, ...rest }) => rest);
    const old = await applicationDatabase();
    try {
      const counts = await restoreRecoveryParts(old, withoutMonths);
      assert.equal(counts.calls, 1);
      assert.equal(counts.event_months, 0);
    } finally { await old.close(); }

    for (const broken of [{ ...bundles[0], event_months: 'x' }, { ...bundles[0], event_months: null }, { ...bundles[0], event_months: {} }]) {
      const target = await applicationDatabase();
      try { await assert.rejects(restoreRecoveryParts(target, [broken]), /BACKUP_INVALID/); }
      finally { await target.close(); }
    }
    const strange = { ...bundles[0], event_months: [{ ...bundles[0].event_months[0], not_a_column: 1 }] };
    const target = await applicationDatabase();
    try { await assert.rejects(restoreRecoveryParts(target, [strange]), /RECOVERY_SCHEMA_MISMATCH/); }
    finally { await target.close(); }
  } finally { await db.close(); }
});

test('los meses grandes se insertan en varias consultas y llegan completos', async () => {
  const db = await applicationDatabase();
  try {
    await db.query('insert into auth.users(id,email) values($1,$2)', [A, 'a@example.invalid']);
    const month = n => `2026-${String(n).padStart(2, '0')}`;
    // 6 meses de 1.5 MB: no caben en una sola consulta de 8 MiB.
    const event_months = Array.from({ length: 6 }, (_, i) => ({ user_id: A, month: month(i + 1),
      payload: { month: month(i + 1), events: [{ id: `e${i}`, note: 'x'.repeat(1500000) }], pauseHistory: [] },
      created_at: '2026-12-01T00:00:00+00:00', updated_at: '2026-12-01T00:00:00+00:00' }));
    const { bundles } = await collect(postgresRpc(db));
    const target = await applicationDatabase();
    let inserts = 0;
    const spy = { query: (sql, params) => { if (/insert into "public"."event_months"/.test(sql)) inserts++; return target.query(sql, params); } };
    try {
      const counts = await restoreRecoveryParts(spy, [{ ...bundles[0], event_months }]);
      assert.equal(counts.event_months, 6);
      assert.ok(inserts >= 2, `una consulta por cada tanda de ocho MiB (hubo ${inserts})`);
      const sizes = (await target.query('select month, octet_length(payload::text) as bytes from public.event_months order by month')).rows;
      assert.deepEqual(sizes.map(row => row.month), event_months.map(row => row.month));
      assert.ok(sizes.every(row => row.bytes > 1500000));
    } finally { await target.close(); }
  } finally { await db.close(); }
});

// Real Postgres, with a hook that runs right after the last page of event_months
// was read: that is where a save of a month can land.
async function liveMonths(afterMonths = async () => {}) {
  const db = await applicationDatabase();
  await db.query(`insert into auth.users(id,email) values($1,'a@example.invalid')`, [A]);
  await saveMonth(db, A, '2026-11', 1);
  await db.exec('alter table public.user_data disable trigger user_data_touch_updated_at');
  await db.query(`update public.user_data set updated_at=now()-interval '1 day' where user_id=$1`, [A]);
  await db.exec('alter table public.user_data enable trigger user_data_touch_updated_at');
  const inner = postgresRpc(db);
  const rpc = async (name, body) => {
    const result = await inner(name, body);
    if (body.p_part === 'event_months' && !result.next) await afterMonths(db);
    return result;
  };
  return { db, rpc };
}

test('un mes guardado durante el respaldo nunca queda mezclado en la copia', async () => {
  let saved = false;
  const { db, rpc } = await liveMonths(async database => { if (!saved) { saved = true; await saveMonth(database, A, '2026-11', 2); } });
  try {
    const { bundles, stats } = await collect(rpc);
    assert.ok(stats.reread >= 1, 'una cuenta que acaba de guardar se lee otra vez');
    const months = rowsOf(bundles, 'event_months');
    assert.equal(months.length, 1);
    assert.equal(months[0].payload.events.length, 2, 'la versión nueva del mes, no la que se leyó antes de guardar');
    assert.equal(rowsOf(bundles, 'user_data')[0].state.last.startsWith('2026-11:2:'), true);
  } finally { await db.close(); }
});

test('meses que nunca dejan de cambiar hacen fallar el respaldo en vez de guardar una copia mezclada', async () => {
  let saves = 0;
  const { db, rpc } = await liveMonths(async database => { saves++; await saveMonth(database, A, '2026-11', saves + 1); });
  try {
    await assert.rejects(collect(rpc), /EXPORT_DATA_CHANGING/);
    assert.equal(saves, 4, 'la primera lectura y tres pasadas más');
  } finally { await db.close(); }
});

// The same tables in memory, paged by the same keys as export_recovery_page.
const KEYS = { auth_users: ['id'], auth_identities: ['id'], profiles: ['user_id'], user_data: ['user_id'], calls: ['user_id', 'call_id'], event_months: ['user_id', 'month'], daily_backups: ['backup_date', 'user_id'] };
const compare = (left, right) => { for (let i = 0; i < left.length; i++) { if (left[i] < right[i]) return -1; if (left[i] > right[i]) return 1; } return 0; };
function fakeRpc(data, pageSize = 2) {
  return async (name, body) => {
    if (name === 'export_recovery_schema') return [{ part: body.p_part }];
    const columns = KEYS[body.p_part];
    const sorted = [...(data[body.p_part] || [])].sort((x, y) => compare(columns.map(c => x[c]), columns.map(c => y[c])));
    const rest = body.p_after ? sorted.filter(row => compare(columns.map(c => row[c]), body.p_after) > 0) : sorted;
    const page = rest.slice(0, pageSize);
    return { rows: page, next: rest.length > pageSize ? columns.map(c => page.at(-1)[c]) : null };
  };
}
const old = '2020-01-01T00:00:00+00:00';
const OUTSIDER = '15555555-5555-4555-8555-555555555555'; // sorts between the first and the second account, is not listed
const fiveAccounts = () => {
  const ids = ['1', '2', '3', '4', '5'].map(n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`);
  const months = user_id => ['2026-11', '2026-12'].map(month => ({ user_id, month, payload: { month, events: [{ id: month, note: 'x'.repeat(300) }], pauseHistory: [] } }));
  return { ids, data: {
    auth_users: ids.map(id => ({ id })), auth_identities: [], profiles: ids.map(user_id => ({ user_id })),
    user_data: ids.map(user_id => ({ user_id, updated_at: old })),
    calls: ids.flatMap((user_id, n) => Array.from({ length: n + 1 }, (_, k) => ({ user_id, call_id: `c${k}` }))),
    event_months: [...ids.flatMap(months), ...months(OUTSIDER)], daily_backups: [],
  } };
};

test('una parte también se corta por el tamaño de los meses y los meses de cuentas borradas se dejan fuera', async () => {
  const { ids, data } = fiveAccounts();
  const together = await collect(fakeRpc(data));
  assert.equal(together.bundles.length, 1, 'con el tamaño normal las cinco cuentas caben en una parte');
  assert.equal(rowsOf(together.bundles, 'event_months').length, 10);
  assert.equal(together.stats.leftOut, 2, 'los dos meses de la cuenta que no está en la lista');

  const split = await collect(fakeRpc(data), { partMonthBytes: 500 });
  assert.equal(split.bundles.length, 5, 'una cuenta por parte cuando sus meses ya llenan la parte');
  for (const [at, bundle] of split.bundles.entries()) {
    assert.deepEqual(bundle.auth_users.map(row => row.id), [ids[at]]);
    assert.deepEqual([...new Set(bundle.event_months.map(row => row.user_id))], [ids[at]]);
  }
  assert.equal(rowsOf(split.bundles, 'event_months').some(row => row.user_id === OUTSIDER), false);
  assert.equal(split.stats.months, 10);
});

test('la noche guarda los meses en sus partes, el manifiesto no cambia y la carpeta se verifica con el script', async () => {
  const { data } = fiveAccounts(), files = new Map(), written = [];
  const store = {
    async list(prefix) { return [...files].filter(([name]) => name.startsWith(prefix)).map(([pathname, text]) => ({ pathname, url: `mem:${pathname}`, size: Buffer.byteLength(text) })); },
    async write(pathname, text) { if (files.has(pathname)) return 'exists'; files.set(pathname, text); written.push(pathname); return 'saved'; },
    async remove() {},
  };
  const DAY = '2026-12-17';
  const result = await runRecoveryBackup({ rpc: fakeRpc(data), store, publicKey, day: DAY, exportOptions: { partAccounts: 2, wait: idle } });
  assert.equal(result.status, 'done');
  assert.equal(result.parts, 3);
  const bundles = [...files].filter(([name]) => parsePart(name)).sort(([x], [y]) => x < y ? -1 : 1).map(([, text]) => decryptRecoveryBundle(JSON.parse(text), privateKey));
  assert.equal(rowsOf(bundles, 'event_months').length, 10);
  const manifest = JSON.parse(files.get(manifestPath(DAY)));
  assert.deepEqual(Object.keys(manifest).sort(), ['accounts', 'calls', 'complete', 'created_at', 'day', 'format', 'parts']);
  assert.equal(manifest.accounts, 5); assert.equal(manifest.calls, 15);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pst-meses-'));
  try {
    for (const [name, text] of files) if (name.startsWith(`recovery/${DAY}/`)) fs.writeFileSync(path.join(folder, path.basename(name)), text);
    const seen = [];
    for await (const bundle of recoveryParts(folder, await readRecoveryManifest(folder), privateKey)) seen.push(...bundle.event_months);
    assert.equal(seen.length, 10);
    const keyFile = path.join(os.tmpdir(), `pst-meses-key-${process.pid}.pem`);
    fs.writeFileSync(keyFile, privateKey, { mode: 0o600 });
    try {
      const out = JSON.parse(execFileSync(process.execPath, [SCRIPT, folder, keyFile], { encoding: 'utf8' }));
      assert.deepEqual([out.verified, out.parts, out.accounts, out.calls, out.eventMonths], [true, 3, 5, 15, 10]);
      // Un respaldo de antes de los meses sigue verificándose, con cero meses.
      const first = [...files].find(([name]) => parsePart(name));
      const { event_months, ...legacy } = decryptRecoveryBundle(JSON.parse(first[1]), privateKey);
      assert.ok(event_months);
      const single = path.join(folder, 'single.json');
      const { encryptRecoveryBundle } = await import('../lib/recovery-crypto.js');
      fs.writeFileSync(single, JSON.stringify(encryptRecoveryBundle(legacy, publicKey)));
      const oldOut = JSON.parse(execFileSync(process.execPath, [SCRIPT, single, keyFile], { encoding: 'utf8' }));
      assert.equal(oldOut.verified, true); assert.equal(oldOut.eventMonths, 0);
    } finally { fs.rmSync(keyFile, { force: true }); }
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
