import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';

const user = '11111111-1111-4111-8111-111111111111';

test('an account past 100,000 calls keeps syncing and its daily copy can be restored', async () => {
  const db = await applicationDatabase();
  try {
    await db.query("insert into auth.users(id,email) values($1,'long@example.invalid')", [user]);
    // Seed with triggers off, then leave the old counter at the old ceiling.
    await db.exec('alter table public.calls disable trigger user');
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1, 'c'||g, jsonb_build_object('id','c'||g) from generate_series(1,100000) g`, [user]);
    await db.exec('alter table public.calls enable trigger user');
    await db.query(`insert into public.call_quotas(user_id,call_count) values($1,100000)
      on conflict (user_id) do update set call_count = 100000`, [user]);

    await db.exec(`set role authenticated; set request.jwt.claim.sub='${user}';`);
    const revision = (await db.query('select updated_at from public.user_data')).rows[0].updated_at;
    const pushed = await db.query("select public.push_user_data_v2('{}','{}',$1,'{}',$2) as result",
      [JSON.stringify([{ id: 'one-more' }, { id: 'and-another' }]), revision]);
    assert.equal(pushed.rows[0].result.ok, true);
    await db.exec('reset role');

    await db.query('select public.create_daily_backup()');
    await db.query("delete from public.calls where call_id = 'one-more'");
    const current = (await db.query('select updated_at from public.user_data where user_id=$1', [user])).rows[0].updated_at;
    const restored = await db.query('select public.restore_user_backup($1,current_date,$2) as result', [user, current]);
    assert.equal(restored.rows[0].result.ok, true);
    assert.equal((await db.query('select count(*)::integer as n from public.calls')).rows[0].n, 100002);
  } finally { await db.close(); }
});
