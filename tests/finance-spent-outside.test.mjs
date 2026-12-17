import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settings, calls, setAppSettings, setAppState, setAppCalls } from '../js/app-context.js';
import { setLanguage } from '../js/i18n.js';
import { configureFinanceContext, openFinanceSpentModal, saveFinanceSpentModal, financeUndoSpentOutside, financeClearSpentOutside,
  updateFinanceAutoFillSetting, financeRunAutoFillCascade, renderFinanceSection, updateFinanceSpentPreview } from '../js/finance.js';
import { validFinanceSettings, validFinanceSpent } from '../js/finance-plan-model.js';

function harness(t) {
  setLanguage('es');
  const oldDocument = globalThis.document;
  const fields = new Map();
  const field = id => { if (!fields.has(id)) fields.set(id, {value:'',textContent:'',innerHTML:'',style:{},hidden:false,disabled:false,classList:{add(){},remove(){},toggle(){}},setAttribute(){},focus(){}}); return fields.get(id); };
  globalThis.document = {getElementById:field,querySelectorAll:()=>[]};
  t.after(()=>{if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;});
  const food={id:'food',name:'Comida',categoryId:'otro',kind:'gasto',targetAmount:80,assignedAmount:30,priority:1,recurring:true,budgetPeriod:'monthly'};
  const rent={id:'rent',name:'Renta',categoryId:'otro',kind:'gasto',targetAmount:40,assignedAmount:10,priority:2,recurring:true,budgetPeriod:'monthly'};
  const goal={id:'goal',name:'Meta',categoryId:'ahorro',kind:'meta',targetAmount:100,assignedAmount:10,priority:1};
  setAppSettings({financeAutoFill:false,financeCategories:{otro:{rows:[food,rent]},ahorro:{rows:[goal]},casa:{rows:[]}},customFinanceCategories:[],financePayments:[],rate:.12,productiveGoalMin:360,currencyLabel:'L',exchangeRate:26.8});
  setAppState({});setAppCalls([{id:'earnings',pay:200,callDate:'10/12/2026'}]);
  let rejected=false,hold=false,decline=false,sequence=0,snapshot=JSON.stringify(settings);const messages=[],opened=[],closed=[],confirms=[],pending=[];
  const save=()=>{if(rejected)return false;snapshot=JSON.stringify(settings);return true;};
  const context={money:n=>'$'+Number(n).toFixed(2),convertedAmountText:n=>`≈ L ${(n*Number(settings.exchangeRate)).toFixed(2)}`,parseMoney:Number,higherRateBonusForCalls:()=>0,saveSettingsOnly:save,render(){},escapeHtml:String,iconHtml:name=>name==='check'?'<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="5 12 10 17 19 6"/></svg>':'',toast:m=>messages.push(m),appConfirm:(m,run)=>{confirms.push(m);if(hold){pending.push(run);return;}if(!decline)run();},openModal:id=>opened.push(id),closeModal:id=>closed.push(id),makeLocalId:()=>`new-${++sequence}`,renderEmojiPicker(){},usdCeilFromCurrencyAmount:(n,rate)=>Math.ceil(n/rate*100)/100};
  configureFinanceContext(context);
  const rows=[food,rent,goal];
  return {field,messages,opened,closed,confirms,pending,rows,holdConfirm:()=>{hold=true;},declineConfirm:()=>{decline=true;},reject:()=>{rejected=true;},allow:()=>{rejected=false;},reload:()=>setAppSettings(JSON.parse(snapshot)),
    avail:()=>{renderFinanceSection();return field('financeAvailableAmt').textContent;},
    spend:value=>{field('financeSpentAmountInput').value=String(value);return saveFinanceSpentModal();}};
}
const reserved = h => h.rows.reduce((sum,row)=>sum+row.assignedAmount,0);

test('Ya lo gasté baja el Disponible sin tocar llamadas, ganancias, reservas ni pagos',t=>{
  const h=harness(t);
  assert.equal(h.avail(),'$150.00');
  assert.equal(openFinanceSpentModal(),true);
  assert.deepEqual(h.opened,['financeSpentModal']);
  assert.equal(h.field('financeSpentAmountInput').value,'150.00');
  assert.match(h.field('financeSpentNote').textContent,/Disponible ahora: \$150\.00/);
  assert.equal(h.spend('64.10'),true);
  assert.deepEqual(h.closed,['financeSpentModal']);
  assert.equal(h.avail(),'$85.90');
  assert.equal(settings.financeSpentOutside.length,1);assert.equal(settings.financeSpentOutside[0].usd,64.1);
  assert.equal(calls.length,1);assert.equal(calls[0].pay,200);
  assert.equal(reserved(h),50);assert.equal(settings.financePayments.length,0);
  assert.match(h.field('financeSpentLine').innerHTML,/\$64\.10/);assert.equal(h.field('financeSpentLine').hidden,false);
  assert.equal(h.field('financeSpentBtn').disabled,false);
});

test('el tope es el Disponible: más no se quita, y exactamente todo deja $0 con el botón apagado',t=>{
  const h=harness(t);openFinanceSpentModal();
  assert.equal(h.spend('150.01'),false);assert.equal(settings.financeSpentOutside,undefined);assert.match(h.messages.at(-1),/Solo tienes \$150\.00/);
  assert.equal(h.spend('0'),false);assert.equal(h.spend(''),false);assert.equal(h.spend('-5'),false);assert.equal(settings.financeSpentOutside,undefined);
  assert.equal(h.spend('150.00'),true);assert.equal(h.avail(),'$0.00');assert.equal(h.field('financeSpentBtn').disabled,true);
  assert.equal(openFinanceSpentModal(),false);assert.match(h.messages.at(-1),/No hay Disponible para quitar/);
  assert.equal(h.opened.length,1);
});

test('Deshacer quita solo el último registro y la línea desaparece al quedar vacía',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('40');openFinanceSpentModal();h.spend('25.5');
  assert.equal(h.avail(),'$84.50');
  assert.equal(financeUndoSpentOutside(),true);assert.deepEqual(settings.financeSpentOutside.map(r=>r.usd),[40]);assert.equal(h.avail(),'$110.00');
  assert.equal(financeUndoSpentOutside(),true);assert.deepEqual(settings.financeSpentOutside,[]);assert.equal(h.avail(),'$150.00');
  assert.equal(h.field('financeSpentLine').hidden,true);assert.equal(h.field('financeSpentLine').innerHTML,'');
  assert.equal(financeUndoSpentOutside(),false);
});

test('un guardado rechazado no deja rastro y Deshacer rechazado conserva el registro',t=>{
  const h=harness(t);openFinanceSpentModal();h.reject();
  assert.equal(h.spend('10'),false);assert.equal(Object.hasOwn(settings,'financeSpentOutside'),false);assert.match(h.messages.at(-1),/No se quitó del Disponible/);
  h.allow();assert.equal(h.spend('10'),true);h.reject();
  assert.equal(financeUndoSpentOutside(),false);assert.equal(settings.financeSpentOutside.length,1);assert.match(h.messages.at(-1),/No se deshizo/);
  h.allow();h.reload();assert.equal(settings.financeSpentOutside[0].usd,10);
});

test('si se borran llamadas, se recortan reservas como hoy, lo gastado fuera no se toca y el Disponible nunca es negativo',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('100');
  assert.equal(h.avail(),'$50.00');
  setAppCalls([{id:'earnings',pay:90,callDate:'10/12/2026'}]);
  assert.equal(financeRunAutoFillCascade(),true);
  assert.equal(h.rows.map(r=>r.assignedAmount).join(','),'0,0,0');
  assert.deepEqual(settings.financeSpentOutside.map(r=>r.usd),[100]);
  assert.equal(h.avail(),'$0.00');
  setAppCalls([{id:'earnings',pay:300,callDate:'10/12/2026'}]);
  assert.equal(h.avail(),'$200.00');
});

test('el reparto automático no vuelve a repartir el dinero ya gastado',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('120');
  assert.equal(h.avail(),'$30.00');
  updateFinanceAutoFillSetting(true);
  assert.equal(reserved(h),80);assert.equal(h.avail(),'$0.00');assert.deepEqual(settings.financeSpentOutside.map(r=>r.usd),[120]);
});

test('lo gastado fuera es una fuente más del respaldo: se valida y se rechaza lo corrupto',()=>{
  const ok={id:'a',usd:12.5,at:'2026-12-12T16:30:00.000Z'};
  assert.equal(validFinanceSpent(ok),true);
  assert.equal(validFinanceSettings({financeSpentOutside:[ok,{...ok,id:'b'}]}),true);
  assert.equal(validFinanceSettings({}),true);
  for(const bad of [{...ok,usd:0},{...ok,usd:-1},{...ok,usd:'5'},{...ok,usd:Infinity},{...ok,usd:2e9},{...ok,id:''},{...ok,at:'ayer'},{...ok,at:5},null,'x'])
    assert.equal(validFinanceSettings({financeSpentOutside:[bad]}),false,JSON.stringify(bad));
  assert.equal(validFinanceSettings({financeSpentOutside:[ok,ok]}),false);
  assert.equal(validFinanceSettings({financeSpentOutside:{}}),false);
});

test('registros inválidos ya guardados se ignoran al calcular y no rompen el Disponible',t=>{
  const h=harness(t);
  settings.financeSpentOutside=[{id:'x',usd:-5,at:'2026-12-12T00:00:00Z'},{id:'y',usd:'7',at:'2026-12-12T00:00:00Z'},{id:'ok',usd:20,at:'2026-12-12T00:00:00Z'}];
  assert.equal(h.avail(),'$130.00');
  settings.financeSpentOutside='roto';assert.equal(h.avail(),'$150.00');
});

test('la vista previa de la ventana muestra el equivalente y el Disponible ahora',t=>{
  const h=harness(t);openFinanceSpentModal();
  h.field('financeSpentAmountInput').value='10';updateFinanceSpentPreview();
  assert.equal(h.field('financeSpentNote').textContent,'≈ L 268.00 · Disponible ahora: $150.00');
});

test('Reiniciar todos los datos trata lo gastado fuera como parte de Finanzas',()=>{
  const source=fs.readFileSync(new URL('../js/app-main.js',import.meta.url),'utf8');
  const list=source.match(/const FINANCE_SETTING_KEYS = \[([^\]]*)\]/)[1];
  assert.match(list,/'financeSpentOutside'/);
  const html=fs.readFileSync(new URL('../app.html',import.meta.url),'utf8');
  for(const id of ['financeSpentBtn','financeSpentLine','financeSpentModal','financeSpentAmountInput','financeSpentNote','financeSpentSaveBtn'])
    assert.equal(html.split(`id="${id}"`).length,2,id);
});

test('Borrar pide confirmar con el monto, quita el renglón y el dinero NO vuelve a Disponible',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('64.10');
  assert.equal(h.avail(),'$85.90');
  assert.match(h.field('financeSpentLine').innerHTML,/id="financeSpentClearBtn"[^>]*>Borrar</);
  assert.match(h.field('financeSpentLine').innerHTML,/class="fin-spent-actions"><button[^>]*id="financeSpentUndoBtn"/);
  assert.equal(financeClearSpentOutside(),true);
  assert.equal(h.confirms.length,1);
  assert.match(h.confirms[0],/^El renglón desaparece y los \$64\.10 \(≈ L 1717\.88\) no vuelven a Disponible\. Tus llamadas y ganancias no cambian\. No se puede deshacer\.$/);
  assert.equal(h.field('confirmModalTitle').textContent,'¿Borrar este dinero?');
  assert.match(h.field('confirmModalOkBtn').innerHTML,/^<svg[^>]*>.*<\/svg> Sí, borrar$/);
  assert.equal(settings.financeSpentOutside.length,1);assert.equal(settings.financeSpentOutside[0].cleared,true);assert.equal(settings.financeSpentOutside[0].usd,64.1);
  assert.equal(h.avail(),'$85.90');
  assert.equal(h.field('financeSpentLine').hidden,true);assert.equal(h.field('financeSpentLine').innerHTML,'');
  assert.equal(calls.length,1);assert.equal(calls[0].pay,200);assert.equal(reserved(h),50);assert.equal(settings.financePayments.length,0);
  assert.equal(financeClearSpentOutside(),false);assert.equal(h.confirms.length,1);
  assert.equal(financeUndoSpentOutside(),false);assert.equal(settings.financeSpentOutside.length,1);
  assert.equal(validFinanceSettings(settings),true);
});

test('Borrar quita TODO lo que suma el renglón, no solo el último, y cancelar no cambia nada',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('40');openFinanceSpentModal();h.spend('25.5');
  assert.equal(h.avail(),'$84.50');
  h.declineConfirm();
  assert.equal(financeClearSpentOutside(),true);
  assert.match(h.confirms[0],/\$65\.50/);
  assert.deepEqual(settings.financeSpentOutside.map(r=>r.cleared),[undefined,undefined]);
  assert.match(h.field('financeSpentLine').innerHTML,/\$65\.50/);assert.equal(h.avail(),'$84.50');
});

test('después de Borrar, un gasto nuevo muestra solo lo nuevo y Deshacer conserva lo ya borrado',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('40');openFinanceSpentModal();h.spend('25.5');
  financeClearSpentOutside();
  assert.deepEqual(settings.financeSpentOutside.map(r=>r.cleared),[true,true]);assert.equal(h.avail(),'$84.50');
  openFinanceSpentModal();h.spend('10');
  assert.equal(h.avail(),'$74.50');
  assert.match(h.field('financeSpentLine').innerHTML,/\$10\.00/);assert.doesNotMatch(h.field('financeSpentLine').innerHTML,/\$75\.50/);
  assert.equal(financeUndoSpentOutside(),true);
  assert.deepEqual(settings.financeSpentOutside.map(r=>[r.usd,r.cleared]),[[40,true],[25.5,true]]);
  assert.equal(h.avail(),'$84.50');assert.equal(h.field('financeSpentLine').hidden,true);
  openFinanceSpentModal();h.spend('5');financeClearSpentOutside();
  assert.deepEqual(settings.financeSpentOutside.map(r=>r.cleared),[true,true,true]);assert.equal(h.avail(),'$79.50');
});

test('un Borrar que no se pudo guardar conserva el renglón y avisa; si cambió la cuenta no hace nada',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('10');
  h.reject();
  assert.equal(financeClearSpentOutside(),true);
  assert.equal(settings.financeSpentOutside[0].cleared,undefined);assert.match(h.messages.at(-1),/No se borró porque no se pudo guardar/);
  h.allow();h.reload();assert.equal(settings.financeSpentOutside[0].cleared,undefined);assert.equal(h.avail(),'$140.00');
  h.holdConfirm();
  const before=JSON.stringify(settings.financeSpentOutside);
  financeClearSpentOutside();assert.equal(h.pending.length,1);
  setAppSettings({...JSON.parse(JSON.stringify(settings)),financeSpentOutside:[{id:'otra',usd:3,at:'2026-12-12T00:00:00Z'}]});
  h.pending[0]();
  assert.equal(settings.financeSpentOutside[0].cleared,undefined);assert.equal(settings.financeSpentOutside.length,1);
  assert.notEqual(JSON.stringify(settings.financeSpentOutside),before);
});

test('lo borrado sigue restando: el reparto automático y el recorte por llamadas borradas no lo devuelven',t=>{
  const h=harness(t);openFinanceSpentModal();h.spend('120');financeClearSpentOutside();
  assert.equal(h.avail(),'$30.00');
  updateFinanceAutoFillSetting(true);
  assert.equal(reserved(h),80);assert.equal(h.avail(),'$0.00');
  setAppCalls([{id:'earnings',pay:90,callDate:'10/12/2026'}]);
  assert.equal(financeRunAutoFillCascade(),true);
  assert.equal(h.rows.map(r=>r.assignedAmount).join(','),'0,0,0');
  assert.deepEqual(settings.financeSpentOutside.map(r=>[r.usd,r.cleared]),[[120,true]]);
  setAppCalls([{id:'earnings',pay:300,callDate:'10/12/2026'}]);
  assert.equal(h.avail(),'$180.00');
});

test('el campo cleared del respaldo solo vale como verdadero o falso',()=>{
  const ok={id:'a',usd:12.5,at:'2026-12-12T16:30:00.000Z'};
  assert.equal(validFinanceSpent({...ok,cleared:true}),true);assert.equal(validFinanceSpent({...ok,cleared:false}),true);
  for(const bad of ['si',1,null,{}])assert.equal(validFinanceSpent({...ok,cleared:bad}),false,JSON.stringify(bad));
  assert.equal(validFinanceSettings({financeSpentOutside:[{...ok,cleared:true},{...ok,id:'b'}]}),true);
});

test('el clic de Borrar, su import y que los dos enlaces bajen juntos están cableados',()=>{
  const main=fs.readFileSync(new URL('../js/app-main.js',import.meta.url),'utf8');
  assert.match(main,/financeUndoSpentOutside, financeClearSpentOutside, financePreviewRowView \} from '\.\/finance\.js'/);
  assert.match(main,/closest\('#financeSpentClearBtn'\)\) \{ financeClearSpentOutside\(\); return; \}/);
  const css=fs.readFileSync(new URL('../css/app-shell.css',import.meta.url),'utf8');
  assert.match(css,/\.fin-spent-actions\{white-space:nowrap\}/);
});
