import {validPayReceipt,validPayReceipts,payReceiptFor,payReceiptKey,payCycleExpected} from './pay-receipt-model.js';

const officialIcon='<svg class="ic-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="m9 16 2 2 4-4"/></svg>';
let editor=null;
let lastRender=null;
const amountHtml=(ctx,amount)=>`${ctx.money(amount)}${ctx.financeConvertedInline(amount)}`;
const records=ctx=>Array.isArray(ctx.data().settings.payReceipts)?ctx.data().settings.payReceipts:[];
const expected=(ctx,cycle)=>payCycleExpected(ctx.data().calls,cycle.cycleStart,cycle.cycleEnd,
  call=>ctx.isoDateFromDayKey(call.callDate),call=>ctx.parseMoney(call.pay)+(Number(ctx.higherRateBonusForCall(call)?.amount)||0));
const receiptSignature=record=>JSON.stringify(record || null);

function renderPayDates(context) {
  const {ui,translateText,displayLocale,todayRange,cycleBoundsForOffset,formatCallDayLabel,todayCallDateKey,escapeHtml,iconHtml}=context;
  const body=document.getElementById('payDatesBody');if(!body)return;
  const today=todayRange();
  const cycles=[-2,-1,0,1,2].map(offset=>{
    const {start,end,payDate}=cycleBoundsForOffset(offset);
    return {start,end,payDate,cycleStart:context.isoDateFromDayKey(todayCallDateKey(start)),cycleEnd:context.isoDateFromDayKey(todayCallDateKey(end)),scheduledDate:context.isoDateFromDayKey(todayCallDateKey(payDate)),
      isCurrent:today>=start&&today<=todayRange(end),past:todayRange(payDate)<today};
  });
  const next=cycles.find(c=>!c.past)||cycles[2];
  const full=date=>{
    const label=new Intl.DateTimeFormat(displayLocale(),{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(date);
    return label.charAt(0).toUpperCase()+label.slice(1);
  };
  const short=date=>new Intl.DateTimeFormat(displayLocale(),{day:'numeric',month:'long'}).format(date);
  const range=cycle=>`${formatCallDayLabel(todayCallDateKey(cycle.start))} – ${formatCallDayLabel(todayCallDateKey(cycle.end))}`;
  const days=Math.max(0,Math.round((todayRange(next.payDate)-today)/86400000));
  const nextHtml=ui`
    <div class="pd-next-card">
      <div><div class="pd-next-label">Próximo pago</div><div class="pd-next-date">${escapeHtml(full(next.payDate))}</div><div class="pd-next-sub">Del ciclo ${escapeHtml(range(next))}</div></div>
      <div class="pd-next-days-wrap"><div class="pd-next-days">${days}</div><div class="pd-next-days-label">días restantes</div></div>
    </div>
    <div class="pd-legend-row">
      <span class="pd-legend-item"><span class="pd-legend-dot" style="background:var(--accent-blue-2, var(--cyan));"></span>Ciclo actual</span>
      <span class="pd-legend-item"><span class="pd-legend-dot" style="background:var(--good);"></span>Recibido</span>
      <button type="button" class="pd-official-btn" data-official-calendar>${officialIcon}<span>Calendario oficial</span></button>
    </div>`;
  const row=cycle=>{
    const record=payReceiptFor(records(context),cycle.cycleStart,cycle.cycleEnd);
    const status=record?translateText('Recibido'):cycle.past?translateText('Fecha pasada'):cycle===next?ui`En ${Math.max(0,Math.round((todayRange(cycle.payDate)-today)/86400000))} días`:translateText('Próximo');
    return ui`
      <div class="wk-row ${cycle.isCurrent?'is-today':''}">
        <span class="wk-row-icon ${record?'tone-good':cycle===next?'tone-cyan':'tone-neutral'}">${iconHtml(record?'checkCircle':'calendar')}</span>
        <div class="wk-row-main">
          <div class="wk-row-title">Ciclo: ${escapeHtml(range(cycle))}${cycle.isCurrent?ui` <span class="wk-row-badge tone-cyan">Actual — día ${Math.min(14,Math.max(1,Math.round((today-todayRange(cycle.start))/86400000)+1))} de 14</span>`:''}</div>
          <div class="wk-row-sub">${cycle.isCurrent?ui`Hoy, ${short(today)}`:translateText('14 días')}</div>
        </div>
        <div class="wk-row-right"><div class="wk-row-amount" style="color:${cycle===next?'var(--accent-blue-2, var(--cyan))':'var(--text)'}">${escapeHtml(short(cycle.payDate))}</div><div class="wk-row-amount-sub">${escapeHtml(status)}</div></div>
      </div>`;
  };
  const html=nextHtml+`<div class="wk-list">${cycles.map(row).join('')}</div>`;
  if(lastRender?.body!==body||lastRender.owner!==context.data().settings||lastRender.html!==html){body.innerHTML=html;lastRender={body,owner:context.data().settings,html};}
}

function openReceipt(ctx,raw) {
  const [cycleStart,cycleEnd,scheduledDate]=String(raw||'').split('|');
  const cycle={cycleStart,cycleEnd,scheduledDate};
  const record=payReceiptFor(records(ctx),cycleStart,cycleEnd);
  const today=ctx.isoDateFromDayKey(ctx.todayCallDateKey(new Date()));
  if(!validPayReceipt({id:'preview',...cycle,date:today,usd:0,expectedAtSave:0}))return false;
  editor={owner:ctx.data().settings,cycle,signature:receiptSignature(record),id:record?.id};
  const dateFormat=new Intl.DateTimeFormat(ctx.displayLocale(),{day:'numeric',month:'short',year:'numeric'});
  document.getElementById('payReceiptScope').textContent=dateFormat.formatRange(new Date(`${cycleStart}T12:00:00`),new Date(`${cycleEnd}T12:00:00`));
  document.getElementById('payReceiptAmount').value=record?String(record.usd):'';
  document.getElementById('payReceiptDate').value=record?.date||today;
  document.getElementById('payReceiptStatus').textContent='';
  document.getElementById('payReceiptDeleteBtn').hidden=!record;
  updateReceiptPreview(ctx);
  ctx.openModal('payReceiptModal');return true;
}

function currentEditor(ctx) {
  if(!editor||ctx.data().settings!==editor.owner||!ctx.canPersistLocalChanges())return false;
  return receiptSignature(payReceiptFor(records(ctx),editor.cycle.cycleStart,editor.cycle.cycleEnd))===editor.signature;
}

function updateReceiptPreview(ctx) {
  const {ui}=ctx;
  if(!editor||ctx.data().settings!==editor.owner)return;
  const raw=document.getElementById('payReceiptAmount').value.trim(),usd=Number(raw),estimate=expected(ctx,editor.cycle);
  const amount=raw&&Number.isFinite(usd)&&usd>=0&&usd<=1e9?usd:null;
  document.getElementById('payReceiptExpected').innerHTML=ui`<span>Esperado según tus llamadas</span><strong>${amountHtml(ctx,estimate)}</strong>`;
  const difference=amount===null?null:Math.round((amount-estimate)*100)/100;
  document.getElementById('payReceiptPreview').innerHTML=difference===null?'':ui`<div class="review-line"><span>Diferencia con lo esperado</span><strong class="${difference>0?'review-positive':difference<0?'review-negative':''}">${difference>0?'+':''}${amountHtml(ctx,difference)}</strong></div>`;
}

function saveReceipt(ctx) {
  const {translateText}=ctx;
  const status=document.getElementById('payReceiptStatus');
  if(!currentEditor(ctx)){status.textContent=translateText('Los datos cambiaron. Cerrá y abrí este registro antes de guardar.');return false;}
  const raw=document.getElementById('payReceiptAmount').value.trim(),date=document.getElementById('payReceiptDate').value;
  const record={id:editor.id||ctx.makeLocalId(),...editor.cycle,date,usd:Number(raw),expectedAtSave:expected(ctx,editor.cycle)};
  if(!raw||!validPayReceipt(record)||date>ctx.isoDateFromDayKey(ctx.todayCallDateKey(new Date()))){status.textContent=translateText('Revisá el monto y la fecha: la recepción no puede estar en el futuro.');return false;}
  const previous=editor.owner.payReceipts;
  if(previous!==undefined&&!validPayReceipts(previous)){status.textContent=translateText('Los datos cambiaron. Cerrá y abrí este registro antes de guardar.');return false;}
  const next=[...(Array.isArray(previous)?previous:[]).filter(item=>payReceiptKey(item.cycleStart,item.cycleEnd)!==payReceiptKey(record.cycleStart,record.cycleEnd)),record];
  if(!validPayReceipts(next)){status.textContent=translateText('Los datos cambiaron. Cerrá y abrí este registro antes de guardar.');return false;}
  editor.owner.payReceipts=next;
  if(ctx.saveSettingsOnly({ pastDays: false })===false){if(ctx.data().settings===editor.owner){if(previous===undefined)delete editor.owner.payReceipts;else editor.owner.payReceipts=previous;}status.textContent=translateText('No se guardó la recepción. Tu borrador sigue abierto.');return false;}
  editor=null;ctx.closeModal('payReceiptModal');ctx.render();ctx.toast(translateText('Recepción registrada. Tus llamadas, ganancias y reservas se conservan.'));return true;
}

function deleteReceipt(ctx) {
  const {translateText}=ctx;
  if(!currentEditor(ctx)||!editor.id)return false;
  const active=editor;
  ctx.appConfirm(translateText('¿Eliminar esta recepción manual? Las llamadas, ganancias y reservas no cambian.'),()=>{
    if(editor!==active||!currentEditor(ctx))return false;
    const previous=active.owner.payReceipts;active.owner.payReceipts=previous.filter(record=>record.id!==active.id);
    if(ctx.saveSettingsOnly({ pastDays: false })===false){if(ctx.data().settings===active.owner)active.owner.payReceipts=previous;return false;}
    editor=null;ctx.closeModal('payReceiptModal');ctx.render();return true;
  });
}

function setOfficialCalendarZoom(zoomed,x=0,y=0) {
  const view=document.getElementById('officialCalendarView');
  view.classList.toggle('is-zoomed',zoomed);
  document.getElementById('officialCalendarZoomBtn').setAttribute('aria-pressed',String(zoomed));
  view.scrollLeft=zoomed?x*view.scrollWidth-view.clientWidth/2:0;
  view.scrollTop=zoomed?y*view.scrollHeight-view.clientHeight/2:0;
}

function zoomOfficialCalendar(event) {
  const view=document.getElementById('officialCalendarView'),box=view.getBoundingClientRect();
  // Con teclado no hay punto tocado: se amplía el centro.
  const x=event.detail?(event.clientX-box.left)/box.width:.5,y=event.detail?(event.clientY-box.top)/box.height:.5;
  setOfficialCalendarZoom(!view.classList.contains('is-zoomed'),x,y);
}

// La imagen se descarga recién al abrir la ventana.
function openOfficialCalendar(ctx) {
  const image=document.getElementById('officialCalendarImg');
  if(!image.getAttribute('src'))image.setAttribute('src',image.getAttribute('data-src'));
  document.getElementById('officialCalendarZoomBtn').onclick=zoomOfficialCalendar;
  ctx.openModal('officialCalendarModal');
  setOfficialCalendarZoom(false);
}

export function payReceiptAction(context,action,value) {
  if(action==='official')return openOfficialCalendar(context);
  if(action==='render'||action==='retry')return renderPayDates(context);
  if(action==='open')return openReceipt(context,value);
  if(action==='preview')return updateReceiptPreview(context);
  if(action==='save')return saveReceipt(context);
  if(action==='delete')return deleteReceipt(context);
}
