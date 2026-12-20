import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

async function seeded() {
  const db = await applicationDatabase();
  for (const id of [A, B, C]) {
    await db.query('insert into auth.users(id,email) values($1,$2)', [id, `${id}@example.com`]);
    // Al crear el usuario, la base ya crea su fila de user_data.
    await db.query(`update public.user_data set state = '{"x":1}' where user_id = $1`, [id]);
  }
  await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'1','{"id":"1"}')`, [A]);
  return db;
}
const copies = async db => (await db.query('select user_id from public.daily_backups order by user_id')).rows.map(r => r.user_id);

test('copia diaria: una cuenta que falla no frena a las demás y queda anotada', async () => {
  const db = await seeded();
  try {
    await db.exec(`alter table public.daily_backups add constraint solo_para_la_prueba check (user_id <> '${B}')`);
    await db.query('select public.create_daily_backup()');
    assert.deepEqual(await copies(db), [A, C]);
    const errors = (await db.query(`select kind, path, message from public.app_errors where kind = 'daily_backup'`)).rows;
    assert.equal(errors.length, 1);
    assert.equal(errors[0].path, B);
    const snapshot = (await db.query('select snapshot from public.daily_backups where user_id = $1', [A])).rows[0].snapshot;
    assert.deepEqual(snapshot.calls, [{ id: '1' }]);
    assert.deepEqual(snapshot.event_months, []);
    assert.equal(snapshot.schema_version, 2);
  } finally { await db.close(); }
});

test('copia diaria: sin fallas copia todas las cuentas, se puede correr dos veces y sigue borrando lo de más de 30 días', async () => {
  const db = await seeded();
  try {
    await db.query(`insert into public.daily_backups(backup_date,user_id,snapshot) values (current_date - 31, $1, '{}'), (current_date - 30, $1, '{}')`, [A]);
    await db.query('select public.create_daily_backup()');
    await db.query('select public.create_daily_backup()');
    assert.deepEqual(await copies(db), [A, A, B, C]);
    assert.equal((await db.query(`select count(*)::int n from public.app_errors where kind = 'daily_backup'`)).rows[0].n, 0);
  } finally { await db.close(); }
});

test('copia diaria: el archivo SQL termina en LISTO y se puede correr dos veces seguidas', async () => {
  const db = await seeded();
  try {
    const sql = await fs.readFile(new URL('../supabase/migrations/20261220180000_daily_backup_per_account.sql', import.meta.url), 'utf8');
    assert.match(sql.trim(), /select 'LISTO' as resultado;$/);
    await db.exec(sql); await db.exec(sql);
    await db.query('select public.create_daily_backup()');
    assert.deepEqual(await copies(db), [A, B, C]);
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select public.create_daily_backup()'), /permission denied/);
  } finally { await db.close(); }
});
