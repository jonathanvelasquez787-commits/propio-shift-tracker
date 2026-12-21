import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = file => fs.readFileSync(new URL('../'+file,import.meta.url),'utf8');
test('unified extension keeps session detection separate from original layout and removes its custom summary',()=>{
 const manifest=JSON.parse(read('extension/propio-bridge/manifest.json'));
 assert.deepEqual(manifest.content_scripts.map(s=>s.matches),[['https://interpreters.propio-ls.com/portal*'],['https://interpreters.propio-ls.com/portal*'],['https://interpreters.propio-ls.com/*'],['https://propio-shift-tracker.vercel.app/*'],['https://interpreters-v2.propio-ls.com/*']]);
 assert.deepEqual(manifest.content_scripts[2].js,['portal-content.js']);
 assert.deepEqual(manifest.permissions,['storage','webRequest','alarms','webNavigation','sidePanel','identity']);
 assert.equal(fs.existsSync(new URL('../extension/propio-bridge/summary-content.js',import.meta.url)),false);
 for(const size of [16,32,48,128]) {
   assert.equal(manifest.icons[size],`icons/icon-${size}.png`);
   const png=fs.readFileSync(new URL(`../extension/propio-bridge/icons/icon-${size}.png`,import.meta.url));
   assert.equal(png.readUInt32BE(16),size);assert.equal(png.readUInt32BE(20),size);
 }
 assert.equal(fs.existsSync(new URL('../extension/propio-bridge/portal-history.js',import.meta.url)),false);
 assert.deepEqual(manifest.content_scripts[1].css,['portal-dark.css']);
 assert.doesNotMatch(read('extension/propio-bridge/portal-dark.css'),/filter\s*:|invert\(|video\s*\{|img\s*\{/);
});

test('automation diagnostics belong to the extension and optional work metadata remains bounded',async()=>{
 const {validateBridgePlan}=await import('../js/propio-bridge-rules.js');
 const now=Date.parse('2026-10-25T18:00:00Z'),startAt='2026-10-25T12:00:00Z',endAt='2026-10-25T22:00:00Z';
 const work={startedAt:'2026-10-25T11:55:00Z',endedAt:null,manual:true,callAtStart:false,privateNote:'never copied'};
 const plan=validateBridgePlan({startAt,endAt,workSession:work},now);
 assert.deepEqual(plan.workSession,{startedAt:new Date(work.startedAt).toISOString(),endedAt:null,manual:true,callAtStart:false});
 assert.equal(validateBridgePlan({startAt,endAt,workSession:{startedAt:'invalid'}},now).workSession,null);
 assert.equal(validateBridgePlan({startAt,endAt,workSession:{startedAt:'2026-10-20T10:00:00Z'}},now).workSession,null);
 assert.equal(validateBridgePlan({startAt,endAt},now).workSession,null);
 assert.doesNotMatch(read('app.html'),/id="automationPanel"/);
 assert.doesNotMatch(read('js/boot.js'),/installAutomationStatusUi|automationUi/);
 assert.ok(read('js/extension-box.js').includes("'automationPanel'"));
 assert.ok(read('js/extension-box.js').includes('automationUi.update('));
});
