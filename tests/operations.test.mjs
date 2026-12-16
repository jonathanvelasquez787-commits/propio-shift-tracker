import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/operations.js';
function response(){
  const result={headers:{}};
  return {result,setHeader(k,v){result.headers[k]=v},status(code){result.status=code;return this},json(body){result.body=body},end(){}};
}
test('operations require the independent secret before requesting private data',async t=>{
  const old=process.env.CRON_SECRET,oldFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=oldFetch;if(old===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=old});
  process.env.CRON_SECRET='test-only-operations';globalThis.fetch=()=>assert.fail('unauthorized database access');
  for(const authorization of [undefined,'Bearer wrong','Bearer test-only-operationx']){
    const res=response();await handler({method:'GET',headers:{authorization},query:{mode:'backup'}},res);
    assert.equal(res.result.status,401);
  }
});
test('monitor verifies database readiness and the live app headers, records failures',async t=>{
  const old=process.env.CRON_SECRET,oldFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=oldFetch;if(old===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=old});
  process.env.CRON_SECRET='test-only-operations';const records=[];
  for(const healthy of [true,false]){
    globalThis.fetch=async(url,options)=>{
      if(String(url).endsWith('/app'))return {ok:healthy,headers:new Headers({'content-security-policy':"default-src 'self'",'strict-transport-security':'max-age=31536000'})};
      if(String(url).endsWith('/record_operation'))records.push(JSON.parse(options.body));
      return {ok:true,text:async()=>String(url).endsWith('/record_operation')?'':JSON.stringify({ok:true})};
    };
    const res=response();await handler({method:'GET',headers:{authorization:'Bearer test-only-operations'},query:{mode:'monitor'}},res);
    assert.equal(res.result.status,healthy?200:503);
    assert.equal(records.at(-1).p_ok,healthy);
  }
});
function captureErrors(t){
  const old=console.error,lines=[];console.error=(...a)=>lines.push(a.join(' '));
  t.after(()=>{console.error=old});return lines;
}
test('a failed run names the step and the database code, never the error text',async t=>{
  const old=process.env.CRON_SECRET,oldFetch=globalThis.fetch,lines=captureErrors(t);
  t.after(()=>{globalThis.fetch=oldFetch;if(old===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=old});
  process.env.CRON_SECRET='test-only-operations';
  globalThis.fetch=async()=>({ok:false,status:500,text:async()=>JSON.stringify({code:'57014',message:'detail (secret-value) maria@example.com'})});
  const res=response();await handler({method:'GET',headers:{authorization:'Bearer test-only-operations'},query:{mode:'monitor'}},res);
  assert.equal(res.result.status,503);
  assert.equal(res.result.body.error,'OPERATIONS_UNAVAILABLE');
  assert.equal(res.result.body.reason,'readiness: Error OPERATIONS_DATABASE_UNAVAILABLE production_readiness http_500 code_57014');
  assert.match(lines.at(-1),/^operations: monitor failed \(readiness: .*code_57014\)$/);
  assert.doesNotMatch(lines.join('\n')+JSON.stringify(res.result.body),/secret-value|maria@/);
});
test('a failed run redacts credentials that appear in an error message',async t=>{
  const old=process.env.CRON_SECRET,oldFetch=globalThis.fetch,lines=captureErrors(t);
  t.after(()=>{globalThis.fetch=oldFetch;if(old===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=old});
  process.env.CRON_SECRET='test-only-operations';
  globalThis.fetch=async url=>{
    if(String(url).endsWith('/app'))throw new Error('refused with Bearer abc.def.ghi at https://x.test/a?token=zzz');
    return {ok:true,text:async()=>JSON.stringify({ok:true})};
  };
  const res=response();await handler({method:'GET',headers:{authorization:'Bearer test-only-operations'},query:{mode:'monitor'}},res);
  assert.equal(res.result.status,503);
  assert.match(res.result.body.reason,/^app: Error /);
  assert.doesNotMatch(lines.join('\n')+res.result.body.reason,/abc\.def|token=zzz/);
});
test('a backup without its keys fails at the config step and says so',async t=>{
  const old={c:process.env.CRON_SECRET,k:process.env.BACKUP_PUBLIC_KEY,b:process.env.BLOB_STORE_ID},oldFetch=globalThis.fetch,lines=captureErrors(t);
  t.after(()=>{globalThis.fetch=oldFetch;for(const [n,v] of [['CRON_SECRET',old.c],['BACKUP_PUBLIC_KEY',old.k],['BLOB_STORE_ID',old.b]]){if(v===undefined)delete process.env[n];else process.env[n]=v}});
  process.env.CRON_SECRET='test-only-operations';delete process.env.BACKUP_PUBLIC_KEY;delete process.env.BLOB_STORE_ID;
  globalThis.fetch=async()=>({ok:true,text:async()=>''});
  const res=response();await handler({method:'GET',headers:{authorization:'Bearer test-only-operations'},query:{mode:'backup'}},res);
  assert.equal(res.result.status,503);
  assert.equal(res.result.body.reason,'config: Error BACKUP_NOT_CONFIGURED');
  assert.equal(lines.at(-1),'operations: backup failed (config: Error BACKUP_NOT_CONFIGURED)');
});
test('a download names a day and, when it names a part, only one of our part files', async t => {
  const old = process.env.CRON_SECRET;
  t.after(() => { if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old; });
  process.env.CRON_SECRET = 'test-only-operations';
  const ask = async query => { const res = response(); await handler({ method: 'GET', headers: { authorization: 'Bearer test-only-operations' }, query: { mode: 'download', ...query } }, res); return res.result; };
  assert.equal((await ask({ date: 'yesterday' })).body.error, 'DATE_INVALID');
  for (const part of ['../manifest.json', 'manifest.json', '0001_x_1_1.json', '0001_11111111-1111-4111-8111-111111111111_1_1.json/../x'])
    assert.equal((await ask({ date: '2026-12-17', part })).body.error, 'PART_INVALID', part);
});
