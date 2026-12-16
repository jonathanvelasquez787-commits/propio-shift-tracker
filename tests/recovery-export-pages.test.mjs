import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { encryptRecoveryBundle, decryptRecoveryBundle } from '../lib/recovery-crypto.js';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';
import { restoreRecoveryBundle } from '../lib/restore-recovery.js';
import { exportRecoveryBundle } from '../lib/recovery-export.js';
import { cleanDiagnostic } from '../lib/diagnostic-redaction.js';

const idle = async () => {};
const TABLES = ['auth_users', 'auth_identities', 'profiles', 'user_data', 'calls', 'daily_backups'];
const canon = rows => rows.map(row => JSON.stringify(row)).sort();

test('the paged export gives the same bundle as the single SQL function and restores in Postgres',async()=>{
  const db=await applicationDatabase();
  const a='11111111-1111-4111-8111-111111111111', b='22222222-2222-4222-8222-222222222222', c='33333333-3333-4333-8333-333333333333';
  try {
    for(const id of [a,b,c]){
      await db.query(`insert into auth.users(id,email) values($1,$2)`,[id,`${id.slice(0,2)}@example.invalid`]);
      await db.query(`insert into auth.identities(id,user_id,provider,identity_data) values(gen_random_uuid(),$1,'google','{}')`,[id]);
    }
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1,g::text,jsonb_build_object('id',g::text,'duration',60,'note',md5(g::text)) from generate_series(1,1300) g`,[a]);
    await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'only','{"id":"only"}')`,[b]);
    await db.query(`update public.user_data set state=jsonb_build_object('events',
      (select jsonb_agg(jsonb_build_object('i',g,'note',md5(g::text))) from generate_series(1,3000) g)) where user_id=$1`,[a]);
    await db.query('select public.create_daily_backup()');
    await db.query(`insert into public.daily_backups(backup_date,user_id,snapshot)
      select current_date-g,user_id,snapshot from public.daily_backups,generate_series(1,5) g`);
    const original=(await db.query('select public.export_recovery_bundle() as bundle')).rows[0].bundle;
    assert.equal(original.calls.length,1301);
    assert.equal(original.daily_backups.length,18);

    const perPart={};
    const rpc=async(name,body)=>{
      perPart[body.p_part]=(perPart[body.p_part]||0)+1;
      if(name==='export_recovery_stamp')return (await db.query('select public.export_recovery_stamp() as r')).rows[0].r;
      if(name==='export_recovery_page')return (await db.query('select public.export_recovery_page($1::text,$2::jsonb,$3::integer) as r',
        [body.p_part,body.p_after==null?null:JSON.stringify(body.p_after),body.p_budget])).rows[0].r;
      if(name==='export_recovery_schema')return (await db.query('select public.export_recovery_schema($1::text) as r',[body.p_part])).rows[0].r;
      throw new Error(`unexpected ${name}`);
    };
    const {bundle,stats}=await exportRecoveryBundle(rpc,{budget:30000,wait:idle});
    assert.equal(bundle.format,original.format);
    assert.equal(bundle.schema_version,original.schema_version);
    for(const key of TABLES)assert.deepEqual(canon(bundle[key]),key==='daily_backups'?[]:canon(original[key]),key);
    assert.deepEqual(Object.keys(bundle.schema_manifest).sort(),Object.keys(original.schema_manifest).sort());
    for(const key of Object.keys(original.schema_manifest))assert.deepEqual(canon(bundle.schema_manifest[key]),canon(original.schema_manifest[key]),`schema ${key}`);
    assert.ok(perPart.user_data>1&&perPart.calls>1,'small budgets must split large tables into several pages');
    assert.equal(perPart.daily_backups,undefined);
    assert.equal(stats.orphans,0);

    const target=await applicationDatabase();
    try {
      const counts=await restoreRecoveryBundle(target,bundle);
      assert.equal(counts.auth_users,3);assert.equal(counts.calls,1301);assert.equal(counts.daily_backups,0);
    } finally { await target.close(); }

    await assert.rejects(rpc('export_recovery_page',{p_part:'secrets',p_after:null,p_budget:1}),/EXPORT_PART_UNKNOWN/);
    await assert.rejects(rpc('export_recovery_schema',{p_part:'secrets'}),/EXPORT_PART_UNKNOWN/);
    await db.exec(`set role authenticated; set request.jwt.claim.sub='${a}';`);
    await assert.rejects(db.query(`select public.export_recovery_page('calls')`),/permission denied/);
    await assert.rejects(db.query(`select public.export_recovery_schema('columns')`),/permission denied/);
    await assert.rejects(db.query(`select public.export_recovery_stamp()`),/permission denied/);
  } finally { await db.close(); }
});

function fakeRpc(data,{failures={}}={}){
  const seen={};
  return async(name,body)=>{
    if(name==='export_recovery_stamp')return Object.fromEntries(TABLES.map(part=>[part,'same']));
    const key=`${name}:${body.p_part}`;seen[key]=(seen[key]||0)+1;
    if(failures[key]?.(seen[key]))throw new Error('OPERATIONS_DATABASE_UNAVAILABLE export_recovery_page http_500 code_57014');
    if(name==='export_recovery_schema')return [{part:body.p_part}];
    const rows=data[body.p_part]||[],start=body.p_after?body.p_after[0]:0;
    return {rows:rows.slice(start,start+2),next:start+2<rows.length?[start+2]:null};
  };
}
const sample=()=>({
  auth_users:[{id:'u1'},{id:'u2'},{id:'u3'}],auth_identities:[{id:'i1',user_id:'u1'}],profiles:[{user_id:'u1'},{user_id:'u2'},{user_id:'u3'}],
  user_data:[{user_id:'u1'}],calls:[{user_id:'u1',call_id:'1'},{user_id:'u1',call_id:'2'},{user_id:'u2',call_id:'3'}],daily_backups:[],
});

test('a failing page is repeated once and the failure names the page that broke',async()=>{
  const once=fakeRpc(sample(),{failures:{'export_recovery_page:calls':n=>n===1}});
  const {bundle}=await exportRecoveryBundle(once,{wait:idle});
  assert.equal(bundle.calls.length,3);
  const always=fakeRpc(sample(),{failures:{'export_recovery_page:calls':()=>true}});
  await assert.rejects(exportRecoveryBundle(always,{wait:idle}),error=>/code_57014 calls#1$/.test(error.message)&&error.name==='Error');
  const schema=fakeRpc(sample(),{failures:{'export_recovery_schema:policies':()=>true}});
  await assert.rejects(exportRecoveryBundle(schema,{wait:idle}),/schema_policies$/);
  assert.match(cleanDiagnostic('OPERATIONS_DATABASE_UNAVAILABLE export_recovery_page http_500 code_57014 daily_backups#3',160),/code_57014 daily_backups#3$/);
});

test('rows of an account deleted during the run are left out and a broken cursor never loops',async()=>{
  const data=sample();data.calls.push({user_id:'gone',call_id:'9'});data.user_data.push({user_id:'gone'});
  const {bundle,stats}=await exportRecoveryBundle(fakeRpc(data),{wait:idle});
  assert.equal(stats.orphans,2);assert.equal(bundle.calls.length,3);assert.deepEqual(bundle.user_data,[{user_id:'u1'}]);
  assert.equal(bundle.auth_users.length,3);assert.equal(bundle.format,'pst-backup-v1');
  const stuck=async(name,body)=>name==='export_recovery_stamp'?fakeRpc({})(name,body):name==='export_recovery_schema'?[]:{rows:[{id:'x',user_id:'x'}],next:body.p_after||[1]};
  await assert.rejects(exportRecoveryBundle(stuck,{wait:idle}),/EXPORT_CURSOR_STUCK/);
  const empty=sample();empty.auth_users=[];
  await assert.rejects(exportRecoveryBundle(fakeRpc(empty),{wait:idle}),/EXPORT_INCONSISTENT/);
});

// Real Postgres behind the same calls the server makes, with a hook that runs
// right after the calls table was read, where a sync from a user can land.
async function liveDatabase(afterCalls=async()=>{}){
  const db=await applicationDatabase(), user='11111111-1111-4111-8111-111111111111';
  await db.query(`insert into auth.users(id,email) values($1,'a@example.invalid')`,[user]);
  await db.query(`insert into public.calls(user_id,call_id,payload) values($1,'1','{"id":"1"}')`,[user]);
  const rpc=async(name,body)=>{
    if(name==='export_recovery_stamp')return (await db.query('select public.export_recovery_stamp() as r')).rows[0].r;
    if(name==='export_recovery_schema')return (await db.query('select public.export_recovery_schema($1::text) as r',[body.p_part])).rows[0].r;
    const r=(await db.query('select public.export_recovery_page($1::text,$2::jsonb,$3::integer) as r',
      [body.p_part,body.p_after==null?null:JSON.stringify(body.p_after),body.p_budget])).rows[0].r;
    if(body.p_part==='calls'&&!r.next)await afterCalls(db,user);
    return r;
  };
  return {db,rpc,user};
}
const sync=async(db,user,id)=>{
  await db.query('begin');
  await db.query(`insert into public.calls(user_id,call_id,payload) values($1,$2,'{}')`,[user,id]);
  await db.query(`update public.user_data set state=jsonb_build_object('lastCall',$2::text) where user_id=$1`,[user,id]);
  await db.query('commit');
};

test('a save that lands during the export is never mixed into the copy',async()=>{
  let saved=false;
  const {db,rpc}=await liveDatabase(async(database,user)=>{if(!saved){saved=true;await sync(database,user,'2');}});
  try {
    const {bundle,stats}=await exportRecoveryBundle(rpc,{wait:idle});
    assert.equal(stats.passes,2);
    assert.equal(bundle.user_data[0].state.lastCall,'2');
    assert.deepEqual(bundle.calls.map(row=>row.call_id).sort(),['1','2']);
  } finally { await db.close(); }
});

test('data that never stops changing fails the backup instead of keeping a mixed copy',async()=>{
  let id=1;
  const {db,rpc}=await liveDatabase((database,user)=>sync(database,user,String(++id)));
  try {
    await assert.rejects(exportRecoveryBundle(rpc,{wait:idle}),/EXPORT_DATA_CHANGING/);
    assert.equal(id,4,'three passes');
  } finally { await db.close(); }
});

test('a page is measured by the JSON it returns, not by its compressed size on disk',async()=>{
  const {db,rpc,user}=await liveDatabase();
  try {
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1,'big'||g,jsonb_build_object('note',repeat('x',60000)) from generate_series(1,20) g`,[user]);
    let after=null, total=0;
    do {
      const page=await rpc('export_recovery_page',{p_part:'calls',p_after:after,p_budget:200000});
      assert.ok(JSON.stringify(page.rows).length<=201000,'page over budget');
      total+=page.rows.length;after=page.next;
    } while(after);
    assert.equal(total,21);
  } finally { await db.close(); }
});

test('the nightly copy holds each call once and a recovered project starts its own daily copies',async()=>{
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,
    publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  const {db,rpc,user}=await liveDatabase();
  try {
    await db.query(`insert into public.calls(user_id,call_id,payload)
      select $1,'c'||g,jsonb_build_object('id','c'||g,'note','only-once-'||g) from generate_series(1,300) g`,[user]);
    await db.query(`update public.user_data set settings='{"theme":"lavender"}',created_at=now()-interval '3 days' where user_id=$1`,[user]);
    await db.query('select public.create_daily_backup()');
    await db.query(`insert into public.daily_backups(backup_date,user_id,snapshot)
      select current_date-g,user_id,snapshot from public.daily_backups,generate_series(1,30) g`);
    const {bundle}=await exportRecoveryBundle(rpc,{wait:idle});
    assert.equal(bundle.daily_backups.length,0);
    assert.equal(JSON.stringify(bundle).split('"only-once-7"').length-1,1);

    const recovered=decryptRecoveryBundle(encryptRecoveryBundle(bundle,publicKey),privateKey);
    const target=await applicationDatabase();
    try {
      await restoreRecoveryBundle(target,recovered);
      for(const query of ['select user_id,call_id,payload from public.calls order by call_id',
        'select user_id,state,settings,calls from public.user_data'])
        assert.deepEqual((await target.query(query)).rows,(await db.query(query)).rows,query);
      const copies=(await target.query(`select backup_date=current_date as today,jsonb_array_length(snapshot->'calls') as calls from public.daily_backups`)).rows;
      assert.deepEqual(copies,[{today:true,calls:301}]);
      const {r:readiness}=(await target.query('select public.production_readiness() as r')).rows[0];
      assert.equal(readiness.checks.backup_coverage,true);
      const {revision}=(await target.query('select updated_at::text as revision from public.user_data')).rows[0];
      const back=(await target.query('select public.restore_user_backup($1,current_date,$2::timestamptz) as r',[user,revision])).rows[0].r;
      assert.equal(back.ok,true);
    } finally { await target.close(); }
  } finally { await db.close(); }
});

test('stalled calls end inside the time budget so the failure can still be recorded',async()=>{
  let clock=0;const given=[];
  const stalled=async(name,body,{timeout})=>{given.push(timeout);clock+=timeout;throw new Error('timeout');};
  await assert.rejects(exportRecoveryBundle(stalled,{wait:idle,now:()=>clock,retries:5}),/stamp$/);
  assert.deepEqual(given,[15000,15000,10000]);
  assert.equal(clock,40000);
});

test('the nightly backup asks for pages, not for the whole bundle, and the function has room to finish',()=>{
  const operations=fs.readFileSync(new URL('../api/operations.js',import.meta.url),'utf8');
  assert.match(operations,/exportRecoveryBundle\(rpc\)/);
  assert.doesNotMatch(operations,/rpc\('export_recovery_bundle'\)/);
  const config=JSON.parse(fs.readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.ok(config.functions['api/operations.js'].maxDuration>=60);
});
