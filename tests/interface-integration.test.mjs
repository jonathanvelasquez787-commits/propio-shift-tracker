import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parse} from 'parse5';
const html=fs.readFileSync(new URL('../app.html',import.meta.url),'utf8'),errors=[];
const document=parse(html,{onParseError:error=>errors.push(error.code)}),ids=new Map();
function walk(node){const id=node.attrs?.find(a=>a.name==='id')?.value;if(id)ids.set(id,node);for(const child of node.childNodes||[])walk(child);}walk(document);
function within(id,parent){for(let node=ids.get(id);node;node=node.parentNode)if(node===ids.get(parent))return true;return false;}
test('call comparison and correction share the existing detail and pending cases use the call filter',()=>{
 assert.deepEqual(errors,[]);
 assert.equal(within('callRecordsContent','callEditModal'),true);
 assert.equal(within('saveCallEditBtn','callEditFields'),true);
 assert.equal(ids.has('callRecordsModal'),false);assert.equal(ids.has('latestCallRecordRow'),false);
 assert.equal(within('callSourceFilter','blocksCallsView'),true);
 assert.equal(ids.has('pendingCallRecordsBtn'),false);
});
test('workday, allocation, recovery and support reside in their existing functional destinations',()=>{
 for(const [id,parent] of [['workDayReviewContent','pageReports'],['financeAutoFillInput','financeSection'],['snapshotRecoveryBtn','goalsModal'],['positiveInactivityMinutesInput','setPanelAvisos']])assert.equal(within(id,parent),true,id);
 for(const id of ['workDayReviewModal','financeDistributionModal','cycleGoalInput'])assert.equal(ids.has(id),false,id);
 assert.equal(ids.has('cycleGoalAmountInput'),true);
 for(const id of ['financePlanDetails','financeMonthInput','financePaymentHistory','financeRowBudgetPeriodInput','financeRowExpenseTypeInput'])assert.equal(ids.has(id),false,id);
});

test('approved placements keep the existing Home controls and one copy of each detail',()=>{
 for(const id of ['callsSection','earningsAccordion','scheduleAccordion','blocksView','blocksCallsView'])assert.equal(within(id,'pageHome'),true,id);
 for(const id of ['earningsDayBreakdown','earningsCycleBreakdown','workDayReviewDetails'])assert.equal(within(id,'pageReports'),true,id);
 assert.equal(ids.has('automationPanel'),false);
 assert.match(fs.readFileSync(new URL('../js/extension-box.js',import.meta.url),'utf8'),/'automationPanel'/);
 assert.equal(ids.has('automationStatusBtn'),false);
 assert.equal(ids.has('workDayReviewBtn'),false);
 assert.equal(within('acwLiveChip','heroSection'),true);
 assert.equal(within('daySelector','heroSection'),true);
 assert.equal(within('daySelector','clockDate'),false);
 assert.equal(ids.get('daySelector').parentNode,ids.get('clockDate').parentNode);
 assert.equal(ids.get('acwLiveChip').parentNode.parentNode.parentNode,ids.get('clockDate').parentNode.parentNode.parentNode.parentNode);
 assert.equal(within('daySelector','acwLiveChip'),false);
 assert.equal(within('daySelector','stateText'),false);
 const mainJs=fs.readFileSync(new URL('../js/app-main.js',import.meta.url),'utf8'),shellCss=fs.readFileSync(new URL('../css/app-shell.css',import.meta.url),'utf8');
 assert.doesNotMatch(mainJs,/placeStateChip/);
 assert.equal(ids.get('stateDot').parentNode,ids.get('stateText').parentNode);
 assert.equal(ids.get('stateDot').parentNode.attrs.some(a=>a.name==='class'&&a.value==='brand'),true);
 assert.match(shellCss,/\/\* estado en el punto de la marca \*\/\s*\.brand>\.state-sr\{/);
 assert.match(shellCss,/\/\* pildora de estado \*\/[^]*\.brand\[data-state=lunch\]\{--st:var\(--blue\)\}[^]*html:root \.brand\[data-state\]\{background:color-mix[^]*html:root\.theme-dark \.brand\[data-state\]\{color:color-mix/);
 assert.match(mainJs,/dot\.parentNode\.dataset\.state = stateKey/);
 assert.match(mainJs,/earningsTagsRowEl\.innerHTML = earningsTagsParts\.join\(''\);\s*if \(acwChipEl\) earningsTagsRowEl\.prepend\(acwChipEl\);/);
 assert.match(shellCss,/\/\* acw junto a las pildoras \*\/\s*#earningsTagsRow>#acwLiveChip\{/);
 assert.match(mainJs,/if \(acwChipEl\) earningsTagsRowEl\.prepend\(acwChipEl\);\s*if \(acwChipEl && acwDiffEl\) acwChipEl\.after\(acwDiffEl\);/);
 assert.match(shellCss,/\/\* diferencia junto al acw \*\/\s*#earningsTagsRow>#acwRecordDifference\{[^}]*\}\s*#earningsTagsRow>#acwRecordDifference\[hidden\]\{display:none\}/);
 assert.match(shellCss,/\/\* hora y fecha arriba \*\/\s*@media\(min-width:506px\)\{[^\n]*#clockNow\{grid-row:1;align-self:start;transform:none\}[^\n]*\}\s*@media\(max-width:505px\)\{[^\n]*#clockNow\{[^}]*font-size:21px/);
 assert.equal(ids.get('daySelector').parentNode.parentNode.parentNode.attrs.some(a=>a.name==='class'&&a.value==='clockbox'),true);
 assert.equal(ids.has('earningsHigherRateLiveCard'),false);
 assert.equal(within('higherRateLiveCard','higherRateModal'),true);
 assert.equal(within('positiveEvidenceCard','pagePositive'),true);
 assert.equal(within('positiveEvidenceCard','pageHome'),false);
 assert.equal(within('callRecordingHelp','callEditModal'),true);
 for(const id of ['workDayReviewDetails','automationPanel','callRecordingHelp'])assert.equal(within(id,'pageHome'),false,id);
 for(const id of ['workDayReviewDetails','earningsDayBreakdown','earningsCycleBreakdown'])assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1,id);
});

test('en el panel angosto con tres botones la pildora usa letra chica para caber en la misma fila',()=>{
 const shellCss=fs.readFileSync(new URL('../css/app-shell.css',import.meta.url),'utf8'),boxJs=fs.readFileSync(new URL('../js/extension-box.js',import.meta.url),'utf8');
 assert.match(shellCss,/\/\* pildora chica en panel angosto \*\/\s*@media\(max-width:429px\)\{html:root \.hero-top-row:has\(\.ext-status-btn\) \.brand\{font-size:7px;[^}]*\}html:root \.hero-top-row:has\(\.ext-status-btn\) \.brand \.dot-state\{width:7px;height:7px\}\}/);
 assert.match(shellCss,/\.hero-top-row:has\(\.ext-status-btn\) \.brand\{[^}]*padding:8px 6px;/,'la pildora chica mide 27 px de alto, como en la ventana ancha');
 assert.match(boxJs,/ext-status-btn/);
});
