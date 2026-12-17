import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const MIGRATION = new URL('../supabase/migrations/20261217210000_event_months.sql', import.meta.url);

const month = (key, count = 3) => ({
  month: key,
  events: Array.from({ length: count }, (_, i) => ({ id: `${key}-e${i}`, ts: `${key}-0${i + 1}T14:00:00.000Z`, type: 'shift', title: 'Turno iniciado' })),
  pauseHistory: [{ id: `${key}-p`, type: 'break', startedAt: `${key}-02T15:00:00.000Z`, endedAt: `${key}-02T15:10:00.000Z` }],
});
const textArray = items => `{${items.join(',')}}`;

async function database(...users) {
  const db = await applicationDatabase();
  for (const id of users) await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${id.slice(0, 2)}@example.invalid`]);
  return db;
}
const asUser = (db, id) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${id}';`);
const asService = db => db.exec('reset role;');
async function revision(db, id) {
  return (await db.query('select updated_at from public.user_data where user_id=$1', [id])).rows[0].updated_at;
}
async function push(db, { months = [], deletes = [], expected = null, state = '{}' } = {}) {
  return (await db.query(
    "select public.push_user_data_v2($1::jsonb,'{}'::jsonb,'[]'::jsonb,'{}'::text[],$2::timestamptz,null,null,$3::jsonb,$4::text[]) as r",
    [state, expected, JSON.stringify(months), textArray(deletes)])).rows[0].r;
}
const monthRows = async (db, id) => (await db.query('select month, payload from public.event_months where user_id=$1 order by month', [id])).rows;

test('un cliente que no manda meses sigue subiendo igual y no hay dos versiones de la función', async () => {
  const db = await database(A);
  try {
    assert.equal((await db.query(`select count(*)::integer as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
      where s.nspname = 'public' and p.proname = 'push_user_data_v2'`)).rows[0].n, 1);
    await asUser(db, A);
    const positional = await db.query("select public.push_user_data_v2('{}','{}',$1,'{}',$2) as r",
      [JSON.stringify([{ id: 'c1' }, { id: 'c2' }]), await revision(db, A)]);
    assert.equal(positional.rows[0].r.ok, true);
    const named = await db.query(`select public.push_user_data_v2(p_state => '{"a":1}', p_settings => '{}', p_call_upserts => '[{"id":"c3"}]',
      p_expected_updated_at => $1, p_device_id => 'pc', p_device_label => 'PC') as r`, [await revision(db, A)]);
    assert.equal(named.rows[0].r.ok, true);
    assert.equal((await db.query('select count(*)::integer as n from public.calls')).rows[0].n, 3);
    assert.equal((await monthRows(db, A)).length, 0);
  } finally { await db.close(); }
});

test('un mes se sube, se reemplaza y se borra sin tocar los demás', async () => {
  const db = await database(A);
  try {
    await asUser(db, A);
    const first = await push(db, { months: [month('2026-11'), month('2026-12', 2)], expected: await revision(db, A) });
    assert.equal(first.ok, true);
    assert.deepEqual((await monthRows(db, A)).map(row => row.month), ['2026-11', '2026-12']);
    assert.equal((await monthRows(db, A))[1].payload.events.length, 2);
    const before = (await db.query("select updated_at from public.event_months where month='2026-11'")).rows[0].updated_at;

    const second = await push(db, { months: [month('2026-12', 5)], expected: first.updated_at });
    assert.equal(second.ok, true);
    const rows = await monthRows(db, A);
    assert.equal(rows.find(row => row.month === '2026-12').payload.events.length, 5);
    assert.deepEqual(rows.find(row => row.month === '2026-11').payload, month('2026-11'));
    assert.deepEqual((await db.query("select updated_at from public.event_months where month='2026-11'")).rows[0].updated_at, before);

    const third = await push(db, { deletes: ['2026-11'], expected: second.updated_at });
    assert.equal(third.ok, true);
    assert.deepEqual((await monthRows(db, A)).map(row => row.month), ['2026-12']);
    // Cada subida mueve la revisión de la cuenta, aunque solo cambie un mes.
    assert.notDeepEqual(third.updated_at, first.updated_at);
  } finally { await db.close(); }
});

test('una cuenta puede guardar 20 años de meses y leerlos en orden', async () => {
  const db = await database(A);
  try {
    await asUser(db, A);
    let expected = await revision(db, A);
    const keys = [];
    for (let year = 2007; year <= 2026; year++) for (let m = 1; m <= 12; m++) keys.push(`${year}-${String(m).padStart(2, '0')}`);
    for (let from = 0; from < keys.length; from += 60) {
      const sent = await push(db, { months: keys.slice(from, from + 60).map(key => month(key, 8)), expected });
      assert.equal(sent.ok, true);
      expected = sent.updated_at;
    }
    assert.equal((await monthRows(db, A)).length, 240);
    const page = (await db.query('select month from public.event_months where user_id=$1 order by month offset 100 limit 3', [A])).rows;
    assert.deepEqual(page.map(row => row.month), keys.slice(100, 103));
  } finally { await db.close(); }
});

test('un mes mal formado, repetido o enorme se rechaza y no se escribe nada', async () => {
  const db = await database(A);
  try {
    await asUser(db, A);
    const expected = await revision(db, A);
    const attempt = months => push(db, { months, expected });
    const bad = [
      [{ ...month('2026-13') }], [{ ...month('2026-1') }], [{ events: [], pauseHistory: [] }], ['2026-01'],
      [{ month: '2026-01', events: {}, pauseHistory: [] }], [{ month: '2026-01', events: [], pauseHistory: 'x' }],
    ];
    for (const months of bad) await assert.rejects(attempt(months), /MONTHS_INVALID/, JSON.stringify(months).slice(0, 60));
    await assert.rejects(push(db, { expected, months: { month: '2026-01' } }), /MONTHS_INVALID/);
    await assert.rejects(attempt([month('2026-01'), month('2026-02'), month('2026-01', 1)]), /MONTHS_DUPLICATE/);
    const huge = { month: '2026-03', events: [{ id: 'x', note: 'x'.repeat(4500000) }], pauseHistory: [] };
    await assert.rejects(attempt([huge]), /MONTH_TOO_LARGE/);
    const big = key => ({ month: key, events: [{ id: key, note: 'x'.repeat(3000000) }], pauseHistory: [] });
    await assert.rejects(attempt([big('2026-04'), big('2026-05')]), /MONTH_BATCH_TOO_LARGE/);
    await assert.rejects(push(db, { expected, state: JSON.stringify({ pad: 'x'.repeat(2097200) }), months: [month('2026-07')] }), /STATE_TOO_LARGE/);
    // Nada de lo rechazado se escribió, y con la misma revisión un mes bueno sí entra.
    assert.equal((await monthRows(db, A)).length, 0);
    assert.equal((await attempt([month('2026-06')])).ok, true);
    assert.deepEqual((await monthRows(db, A)).map(row => row.month), ['2026-06']);
  } finally { await db.close(); }
});

test('si la nube cambió, la subida avisa conflicto y no escribe ningún mes', async () => {
  const db = await database(A);
  try {
    await asUser(db, A);
    const stale = await revision(db, A);
    assert.equal((await push(db, { months: [month('2026-01')], expected: stale })).ok, true);
    const conflict = await push(db, { months: [month('2026-02')], deletes: ['2026-01'], expected: stale });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict, true);
    assert.deepEqual((await monthRows(db, A)).map(row => row.month), ['2026-01']);
  } finally { await db.close(); }
});

test('cada cuenta ve solo sus meses y quien no inició sesión no ve nada', async () => {
  const db = await database(A, B);
  try {
    await asUser(db, A);
    assert.equal((await push(db, { months: [month('2026-12')], expected: await revision(db, A) })).ok, true);
    await asUser(db, B);
    assert.equal((await monthRows(db, A)).length, 0);
    await assert.rejects(db.query(`insert into public.event_months(user_id,month,payload) values($1,'2026-11','{}')`, [A]), /row-level security/);
    await db.query('update public.event_months set payload = $1::jsonb', [JSON.stringify({ hacked: true })]);
    await db.query('delete from public.event_months');
    await asUser(db, A);
    assert.deepEqual((await monthRows(db, A)).map(row => row.payload), [month('2026-12')]);
    await assert.rejects(db.query(`insert into public.event_months(user_id,month,payload) values($1,'2026-13','{}')`, [A]), /event_months_month_format/);
    await db.exec('reset role; set role anon;');
    await assert.rejects(db.query('select * from public.event_months'), /permission denied/);
    await assert.rejects(db.query("select public.push_user_data_v2('{}','{}')"), /permission denied/);
  } finally { await db.close(); }
});

test('la copia diaria guarda los meses y restaurarla devuelve exactamente esos meses', async () => {
  const db = await database(A);
  try {
    await asUser(db, A);
    const sent = await push(db, { months: [month('2026-10'), month('2026-11')], state: '{"legacy":true}', expected: await revision(db, A) });
    await asService(db);
    await db.query('select public.create_daily_backup()');
    const snapshot = (await db.query('select snapshot from public.daily_backups where user_id=$1', [A])).rows[0].snapshot;
    assert.deepEqual(snapshot.event_months, [month('2026-10'), month('2026-11')]);

    await asUser(db, A);
    const changed = await push(db, { months: [month('2026-11', 9), month('2026-12')], deletes: ['2026-10'], expected: sent.updated_at });
    assert.equal(changed.ok, true);
    await asService(db);
    const restored = await db.query('select public.restore_user_backup($1,current_date,$2) as r', [A, changed.updated_at]);
    assert.equal(restored.rows[0].r.ok, true);
    assert.deepEqual((await monthRows(db, A)).map(row => row.payload), [month('2026-10'), month('2026-11')]);

    // Una copia hecha antes de esta versión no trae meses: la cuenta queda sin filas de meses.
    await db.query(`update public.daily_backups set snapshot = snapshot - 'event_months' where user_id=$1`, [A]);
    const old = await db.query('select public.restore_user_backup($1,current_date,$2) as r', [A, await revision(db, A)]);
    assert.equal(old.rows[0].r.ok, true);
    assert.equal((await monthRows(db, A)).length, 0);

    // Una copia con meses dañados no cambia nada.
    await asUser(db, A);
    const again = await push(db, { months: [month('2026-09')], expected: await revision(db, A) });
    assert.equal(again.ok, true);
    await asService(db);
    for (const [broken, message] of [
      [[{ month: 'mal' }], /BACKUP_INVALID_MONTH/], [[month('2026-01'), month('2026-01')], /BACKUP_DUPLICATE_MONTH/], ['no es lista', /BACKUP_INVALID/],
    ]) {
      await db.query(`update public.daily_backups set snapshot = jsonb_set(snapshot, '{event_months}', $2::jsonb) where user_id=$1`, [A, JSON.stringify(broken)]);
      await assert.rejects(db.query('select public.restore_user_backup($1,current_date,$2)', [A, await revision(db, A)]), message);
      assert.deepEqual((await monthRows(db, A)).map(row => row.month), ['2026-09']);
    }
  } finally { await db.close(); }
});

test('el respaldo externo puede leer los meses por páginas y la huella cambia cuando cambia un mes', async () => {
  const db = await database(A, B);
  try {
    await db.query(`insert into public.event_months(user_id,month,payload)
      select $1, to_char(date '1900-01-01' + (g || ' months')::interval, 'YYYY-MM'),
        jsonb_build_object('month', to_char(date '1900-01-01' + (g || ' months')::interval, 'YYYY-MM'), 'events', '[]'::jsonb, 'pauseHistory', '[]'::jsonb)
      from generate_series(0, 1099) g`, [A]);
    await db.query(`insert into public.event_months(user_id,month,payload) values($1,'2026-12','{"month":"2026-12","events":[],"pauseHistory":[]}')`, [B]);
    const seen = [];
    let after = null, pages = 0;
    do {
      const page = (await db.query('select public.export_recovery_page($1,$2::jsonb,1000000) as page', ['event_months', after && JSON.stringify(after)])).rows[0].page;
      seen.push(...page.rows.map(row => [row.user_id, row.month]));
      after = page.next; pages++;
    } while (after);
    assert.equal(seen.length, 1101);
    assert.equal(pages, 3);
    assert.equal(new Set(seen.map(key => key.join('|'))).size, 1101);
    assert.deepEqual(seen, [...seen].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0)));

    const stamp = async () => (await db.query('select public.export_recovery_stamp() as s')).rows[0].s;
    const first = await stamp();
    assert.match(first.event_months, /^1101:/);
    await db.query(`update public.event_months set payload = payload || '{"x":1}' where user_id=$1 and month='2026-12'`, [B]);
    const second = await stamp();
    assert.notEqual(second.event_months, first.event_months);
    assert.equal(second.calls, first.calls);

    const bundle = (await db.query('select public.export_recovery_bundle() as b')).rows[0].b;
    assert.equal(bundle.event_months.length, 1101);

    await asUser(db, A);
    await assert.rejects(db.query(`select public.export_recovery_page('event_months')`), /permission denied/);
  } finally { await db.close(); }
});

test('la revisión de salud vigila la tabla nueva y borrar una cuenta o sus datos borra sus meses', async () => {
  const db = await database(A, B);
  try {
    const rls = async () => (await db.query(`select public.production_readiness()->'checks'->>'rls' as rls`)).rows[0].rls;
    assert.equal(await rls(), 'true');
    await db.exec('alter table public.event_months disable row level security');
    assert.equal(await rls(), 'false');
    await db.exec('alter table public.event_months enable row level security');
    assert.equal(await rls(), 'true');

    await asUser(db, A);
    assert.equal((await push(db, { months: [month('2026-12')], expected: await revision(db, A) })).ok, true);
    await asUser(db, B);
    assert.equal((await push(db, { months: [month('2026-12')], expected: await revision(db, B) })).ok, true);
    await db.query('select public.wipe_my_data()');
    await asService(db);
    assert.deepEqual((await db.query('select user_id from public.event_months')).rows.map(row => row.user_id), [A]);
    await db.query('delete from auth.users where id=$1', [A]);
    assert.equal((await db.query('select count(*)::integer as n from public.event_months')).rows[0].n, 0);
  } finally { await db.close(); }
});

test('el archivo que se pega en Supabase se puede correr otra vez sin perder nada y termina en LISTO', async () => {
  const db = await database(A);
  try {
    const script = `${await fs.readFile(MIGRATION, 'utf8')}\nselect 'LISTO' as resultado;\n`;
    await asUser(db, A);
    assert.equal((await push(db, { months: [month('2026-12')], expected: await revision(db, A) })).ok, true);
    await asService(db);
    for (let run = 0; run < 2; run++) {
      const results = await db.exec(script);
      assert.equal(results.at(-1).rows[0].resultado, 'LISTO');
    }
    assert.deepEqual((await monthRows(db, A)).map(row => row.payload), [month('2026-12')]);
    assert.equal((await db.query(`select count(*)::integer as n from pg_policies where tablename = 'event_months'`)).rows[0].n, 4);
    assert.equal((await db.query(`select count(*)::integer as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
      where s.nspname = 'public' and p.proname = 'push_user_data_v2'`)).rows[0].n, 1);
    await asUser(db, A);
    assert.equal((await push(db, { months: [month('2027-01')], expected: await revision(db, A) })).ok, true);
  } finally { await db.close(); }
});
