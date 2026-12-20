import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parse} from 'acorn';
import {callRecordSource,matchesCallReview} from '../js/call-review-model.js';
import {renderImportOutcome} from '../js/call-review-view.js';
import {pendingQueueSummary,createBridgeWorker} from '../extension/propio-bridge/bridge-worker.js';
import { appMainSource } from './helpers/app-main-source.mjs';
const source=appMainSource();
const declarations=parse(source,{ecmaVersion:'latest',sourceType:'module'}).body.map(node=>node.declaration||node);
const fn=name=>{const node=declarations.find(node=>node.type==='FunctionDeclaration'&&node.id.name===name);return source.slice(node.start,node.end).replace(/^export /,'');};
const ui=(parts,...values)=>parts.reduce((out,part,i)=>out+part+(values[i]??''),'');

test('call review distinguishes estimates, official corrections, user corrections and unverified legacy sources',()=>{
  assert.equal(callRecordSource({source:'live'}),'estimated');
  assert.equal(callRecordSource({source:'import',propioBridge:{payEstimated:true}}),'estimated');
  assert.equal(callRecordSource({source:'import',customerId:'AB-59143',propioBridge:{payEstimated:false},officialCorrection:{kind:'reconciled'}}),'official');
  assert.equal(callRecordSource({source:'import',customerId:'AB-59143',officialCorrection:{kind:'corrected'}}),'official-correction');
  assert.equal(callRecordSource({source:'import',manualCorrectionAt:'2026-10-19T14:00:00Z'}),'manual-correction');
  assert.equal(callRecordSource({source:'manual'}),'manual');assert.equal(callRecordSource({}),'unknown');
});

test('Customer ID and source filters compose without changing the saved records',()=>{
  const call=Object.freeze({customerId:'AB-59143',source:'import',officialCorrection:Object.freeze({kind:'corrected'})});
  assert.equal(matchesCallReview(call,'591','corrected'),true);assert.equal(matchesCallReview(call,'ab-','corrected'),true);
  assert.equal(matchesCallReview(call,'591','estimated'),false);assert.equal(matchesCallReview(call,'other','corrected'),false);
  assert.equal(matchesCallReview(call,'','all'),true);
});

function parser(){
  const h=vm.createContext({MAX_CALL_DURATION_MIN:1440,makeLocalId:()=> 'id'});
  vm.runInContext(['parseMoney','toDateFromInputs','callDedupeKey','parseCalls'].map(fn).join('\n'),h);return h.parseCalls;
}
const row=(id='59143',duration='10',extra={})=>[id,'10/19/2026','08:00 AM',duration,'Yes','No','1.20'].map((value,index)=>extra[index]??value);

test('the real import parser reports duplicated input once without treating parser passes as duplicate rows',()=>{
  const parse=parser(),single=row().join('\t');const once=parse(single);assert.equal(once.length,1);assert.equal(once.diagnostics.length,0);
  const twice=parse(single+'\n'+single);assert.equal(twice.length,1);assert.equal(twice.diagnostics.length,1);assert.equal(twice.diagnostics[0].reason,'duplicate-input');
});

test('the real parser supports vertical Propio data and keeps zero-minute calls',()=>{
  const result=parser()(['Customer ID','Call Date','Call Start','Duration (Minutes)','Billable','Dropped','Pay',...row('59143','0')].join('\n'));
  assert.equal(result.length,1);assert.equal(result[0].durationMin,0);assert.equal(result.diagnostics.length,0);
});

test('the real parser explains bad dates, duration, payment, flags and unreadable rows',()=>{
  const samples=[[row('1','10',{1:'02/30/2026'}),'date-time'],[row('2','-1'),'duration'],[row('3','10',{6:'not-money'}),'pay'],
    [row('4','10',{4:'maybe'}),'flags'],[['broken'],'format']];
  for(const [parts,reason] of samples){const result=parser()(parts.join('\t'));assert.equal(result.length,0);assert.equal(result.diagnostics[0].reason,reason);}
});

// DOM mínimo: la lista de filas se arma al abrir el <details> (evento toggle) y al bajar con el scroll; reemplazar innerHTML suelta la lista vieja.
const OUTCOME_ROW_PX = 70;
function outcomeDom() {
  const dom = { list: null, details: null, html: '', style: {}, handlers: {} };
  const fresh = () => {
    const list = { chunks: [], rendered: 0, isConnected: true, scrollTop: 0, clientHeight: 340, get scrollHeight() { return this.rendered * OUTCOME_ROW_PX; },
      addEventListener: (type, fn) => { dom.handlers[type] = fn; },
      insertAdjacentHTML(_where, html) { this.chunks.push(html); this.rendered += html.split('import-outcome-row').length - 1; } };
    dom.handlers = {}; dom.list = list;
    dom.details = { open: false, addEventListener: (type, fn) => { dom.handlers[type] = fn; } };
  };
  fresh();
  return Object.defineProperties(dom, {
    chunks: { get: () => dom.list.chunks }, rendered: { get: () => dom.list.rendered },
    innerHTML: { get: () => dom.html, set: value => { dom.list.isConnected = false; dom.html = value; fresh(); } },
    querySelector: { value: selector => selector === 'details' ? dom.details : selector === '.import-outcome-list' ? dom.list : null },
    insertAdjacentHTML: { value: (_where, html) => { dom.html += html; } },
    open: { value: () => { dom.details.open = true; dom.handlers.toggle(); } },
    scrollToEnd: { value: () => { dom.list.scrollTop = Math.max(0, dom.list.scrollHeight - dom.list.clientHeight); dom.handlers.scroll(); } },
  });
}
const outcomeEscapeHtml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

test('import outcome lists successful, updated and omitted rows with escaped identifiers',()=>{
  const node=outcomeDom();globalThis.document={getElementById:()=>node};
  const context={ui,translateText:x=>x,escapeHtml:outcomeEscapeHtml};
  try{renderImportOutcome(context,[{customerId:'duplicate'}],[],[],[],[],[{customerId:'<img onerror=bad>'}],[{customerId:'bad',line:8,reason:'pay'}]);}
  finally{delete globalThis.document;}
  assert.match(node.innerHTML,/Resultado de la última importación/);assert.match(node.innerHTML,/1 guardada\(s\) · 2 sin importar o sin cambios/);
  node.open();const html=node.chunks.join('');
  assert.match(html,/Agregada/);assert.match(html,/Sin cambios/);assert.match(html,/Pago inválido/);
  assert.match(html,/Línea 8/);assert.doesNotMatch(html,/<img onerror/);assert.match(html,/&lt;img/);assert.equal(node.rendered,3);
});

test('import outcome builds its row list only when it is opened and keeps adding rows as the list is scrolled, without dropping any',()=>{
  const total=3500,added=Array.from({length:total},(_, index)=>({customerId:String(index),callDate:'2026-01-01',callStart:'10:00'}));
  const node=outcomeDom();globalThis.document={getElementById:()=>node};
  let translations=0;const context={ui,translateText:x=>{translations++;return x;},escapeHtml:outcomeEscapeHtml};
  try{renderImportOutcome(context,[],[],[],[],[],added,[]);}finally{delete globalThis.document;}
  assert.match(node.innerHTML,new RegExp(total+' guardada'));
  assert.equal(node.rendered,0,'al terminar la importación no se arma ninguna fila');
  assert.ok(translations<40,'los textos fijos se traducen una vez, no una vez por fila: '+translations);
  node.open();assert.ok(node.rendered>0&&node.rendered<total/4,'al abrir solo se arma el primer trozo: '+node.rendered);
  const first=node.rendered;node.open();assert.equal(node.rendered,first,'abrir de nuevo no repite filas');
  for(let guard=0;node.rendered<total&&guard<100;guard++)node.scrollToEnd();
  const html=node.chunks.join('');assert.equal(node.rendered,total);assert.equal(html.split('import-outcome-row').length-1,total);
  assert.ok(html.includes('#0 · Agregada')&&html.includes('#3499 · Agregada'));assert.equal(html.split('#1234 · Agregada').length-1,1);
  node.scrollToEnd();assert.equal(node.rendered,total,'al llegar al final no se agrega nada más');
});

test('import outcome does not keep filling a list that a newer result replaced',()=>{
  const added=Array.from({length:5000},(_, index)=>({customerId:String(index)}));
  const node=outcomeDom();globalThis.document={getElementById:()=>node};
  const context={ui,translateText:x=>x,escapeHtml:outcomeEscapeHtml};
  try{renderImportOutcome(context,[],[],[],[],[],added,[]);}finally{delete globalThis.document;}
  const oldList=node.list,oldScroll=node.handlers.scroll;node.open();const before=node.rendered;
  node.innerHTML='<p>resultado nuevo</p>';
  oldList.scrollTop=oldList.scrollHeight;oldScroll();
  assert.equal(oldList.isConnected,false);assert.equal(oldList.scrollHeight,before*OUTCOME_ROW_PX,'tras reemplazar el resultado, la lista vieja no sigue llenándose');
});

test('pending queue deadlines use the oldest signal and stop at the existing 24-hour limit',()=>{
  const now=Date.parse('2026-10-19T15:00:00Z'),queue=[{event:{at:new Date(now-2*3600000).toISOString()}},{event:{at:new Date(now-3600000).toISOString()}}];
  const summary=pendingQueueSummary(queue,now);assert.equal(Date.parse(summary.expiresAt),now+22*3600000);assert.equal(summary.expired,false);
  assert.equal(pendingQueueSummary(queue,now+23*3600000).expired,true);assert.equal(queue.length,2);
  assert.equal(pendingQueueSummary([{event:{at:'invalid'}}],now),null);
});

test('opening the tracker reuses an existing tab rather than adding another writer',async()=>{
  const actions=[],api={runtime:{id:'extension',getURL:name=>'chrome-extension://extension/'+name},
    tabs:{query:async()=>[{id:7,windowId:9}],update:async(id,options)=>actions.push({id,options}),create:async()=>{throw Error('Duplicate tab');}},
    windows:{update:async(id,options)=>actions.push({id,options})}};
  const worker=createBridgeWorker(api);const result=await worker.message({kind:'open-tracker'},{id:'extension',url:api.runtime.getURL('panel.html')});
  assert.equal(result.ok,true);assert.deepEqual(actions,[{id:7,options:{active:true}},{id:9,options:{focused:true}}]);
});
