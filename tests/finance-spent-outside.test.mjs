import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settings, calls, setAppSettings, setAppState, setAppCalls } from '../js/app-context.js';
import { setLanguage } from '../js/i18n.js';
import { configureFinanceContext, openFinanceSpentModal, saveFinanceSpentModal, financeUndoSpentOutside,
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
  let rejected=false,sequence=0,snapshot=JSON.stringify(settings);const messages=[],opened=[],closed=[];
  const save=()=>{if(rejected)return false;snapshot=JSON.stringify(settings);return true;};
  const context={money:n=>'$'+Number(n).toFixed(2),convertedAmountText:n=>`≈ L ${(n*Number(settings.exchangeRate)).toFixed(2)}`,parseMoney:Number,higherRateBonusForCalls:()=>0,saveSettingsOnly:save,render(){},escapeHtml:String,iconHtml:()=>'',toast:m=>messages.push(m),appConfirm:(_m,run)=>run(),openModal:id=>opened.push(id),closeModal:id=>closed.push(id),makeLocalId:()=>`new-${++sequence}`,renderEmojiPicker(){},usdCeilFromCurrencyAmount:(n,rate)=>Math.ceil(n/rate*100)/100};
  configureFinanceContext(context);
  const rows=[food,rent,goal];
  return {field,messages,opened,closed,rows,reject:()=>{rejected=true;},allow:()=>{rejected=false;},reload:()=>setAppSettings(JSON.parse(snapshot)),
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
