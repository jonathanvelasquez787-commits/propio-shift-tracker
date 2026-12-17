import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const OLD_LIMIT = 100000;
const PUSH = 'public.push_user_data_v2(jsonb,jsonb,jsonb,text[],timestamptz,text,text)';
const RESTORE = 'public.restore_user_backup(uuid,date,timestamptz)';

test('an account keeps receiving, pushing and restoring calls past the old 100,000 limit', async () => {
  const db = await applicationDatabase();
  const uid = '33333333-3333-4333-8333-333333333333';
  const total = async () => (await db.query('select count(*)::integer as n from public.calls where user_id=$1', [uid])).rows[0].n;
  const counter = async () => Number((await db.query('select call_count from public.call_quotas where user_id=$1', [uid])).rows[0].call_count);
  const revision = async () => (await db.query('select updated_at from public.user_data where user_id=$1', [uid])).rows[0].updated_at;
  try {
    await db.query(`insert into auth.users(id,email) values($1,'long-history@example.invalid')`, [uid]);
    await db.exec('alter table public.calls disable trigger user');
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1, 'c'||g, jsonb_build_object('id','c'||g,'durationMin',12) from generate_series(1,$2::integer) g`, [uid, OLD_LIMIT]);
    await db.exec('alter table public.calls enable trigger user');
    await db.query(`insert into public.call_quotas(user_id,call_count) values($1,$2)
      on conflict (user_id) do update set call_count = excluded.call_count`, [uid, OLD_LIMIT]);
    assert.equal(await total(), OLD_LIMIT);

    // The signed-in app pushes new calls to an account that already holds the old maximum.
    const before = await revision();
    await db.exec(`set role authenticated; set request.jwt.claim.sub='${uid}';`);
    const pushed = (await db.query(`select public.push_user_data_v2('{}','{}',$1,'{}',$2) as result`,
      [JSON.stringify([{ id: 'new-1' }, { id: 'new-2' }]), before])).rows[0].result;
    await db.exec('reset role');
    assert.equal(pushed.ok, true);
    assert.equal(await total(), OLD_LIMIT + 2);
    assert.equal(await counter(), OLD_LIMIT + 2);

    // A direct write (an import or a restore of a new project) goes through the same counter.
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'direct-1','{"id":"direct-1"}')`, [uid]);
    assert.equal(await total(), OLD_LIMIT + 3);
    assert.equal(await counter(), OLD_LIMIT + 3);

    // A daily copy with more than 100,000 calls restores.
    await db.query('select public.create_daily_backup()');
    const saved = (await db.query(`select jsonb_array_length(snapshot->'calls') as n from public.daily_backups where user_id=$1`, [uid])).rows[0].n;
    assert.equal(saved, OLD_LIMIT + 3);
    const expected = await revision();
    await db.exec('alter table public.calls disable trigger user');
    const restored = (await db.query('select public.restore_user_backup($1,current_date,$2) as result', [uid, expected])).rows[0].result;
    await db.exec('alter table public.calls enable trigger user');
    assert.equal(restored.ok, true);
    assert.equal(await total(), OLD_LIMIT + 3);

    // Who may call what did not change.
    const can = async (role, fn) => (await db.query(`select has_function_privilege($1,$2,'execute') as ok`, [role, fn])).rows[0].ok;
    assert.equal(await can('authenticated', PUSH), true);
    assert.equal(await can('anon', PUSH), false);
    assert.equal(await can('service_role', RESTORE), true);
    assert.equal(await can('authenticated', RESTORE), false);
    assert.equal(await can('anon', RESTORE), false);
  } finally { await db.close(); }
});

test('the newest definition of every function that used to cap calls carries no call limit', () => {
  const files = fs.readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
  for (const fn of ['reserve_call_quota', 'push_user_data_v2', 'restore_user_backup']) {
    const defining = files.filter(name => new RegExp(`create or replace function public\\.${fn}\\(`, 'i')
      .test(fs.readFileSync(new URL(name, migrations), 'utf8')));
    assert.ok(defining.length >= 2, `${fn} is redefined after its first version`);
    const newest = fs.readFileSync(new URL(defining.at(-1), migrations), 'utf8').replace(/^\s*--.*$/gm, '');
    assert.doesNotMatch(newest, /\b100000\b|TOO_MANY_CALLS/, `${fn} in ${defining.at(-1)}`);
  }
});
