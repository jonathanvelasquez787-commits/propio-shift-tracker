// Prueba de lectura: ¿el plan del worker (todo cerrado) se entera de un break/almuerzo ya tomado?
// SOLO MIDE. No toca el repo. Usa buildWorkerPlan tal cual está en main (4.1.6).
import { mock } from 'node:test';
import { buildWorkerPlan } from '/tmp/repo/extension/propio-bridge/worker-plan.js';

const at = (hh, mm) => new Date(2026, 10, 16, hh, mm, 0, 0);   // lunes 16-nov-2026, hora local
const hm = iso => iso ? new Date(iso).toTimeString().slice(0, 5) : '—';
const OWNER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
mock.timers.enable({ apis: ['Date'], now: at(7, 0).getTime() });

// Réplica EXACTA de la cuenta de bridge-worker.js:381 (plannedPause): ¿el worker cree que hay un break/almuerzo planeado ahora?
function plannedPauseNow(plan, now) {
  const completedPause = plan.lastPause;
  return plan.scheduledPauses.some(slot => now >= Date.parse(slot.startedAt) && now < Date.parse(slot.endedAt) &&
    !(completedPause?.type === slot.type && completedPause.endedAt &&
      Date.parse(completedPause.startedAt) < Date.parse(slot.endedAt) && Date.parse(completedPause.endedAt) > Date.parse(slot.startedAt)));
}

// State completo (lo que ve la app abierta) y state «de la nube» (slimStateObject: SIN events ni pauseHistory, con marcador).
const full = pauses => ({ shiftStartedAt: at(7, 0).toISOString(), shiftEndedAt: null, activeCall: null, activePause: null,
  lastCallEndedAt: null, pauseHistory: pauses.map(p => ({ type: p.type, startedAt: at(...p.from).toISOString(), endedAt: at(...p.to).toISOString() })), events: [] });
const cloudOf = state => { const c = { ...state }; delete c.events; delete c.pauseHistory; c.eventStore = { idb: 1, rev: 'x', n: 12 }; return c; };

function run(label, pauses, nowHM) {
  const now = at(...nowHM);
  mock.timers.setTime(now.getTime());
  console.log(`\n=== ${label} (ahora ${hm(now.toISOString())}) ===`);
  for (const [name, state] of [['APP ABIERTA (state completo)', full(pauses)], ['TODO CERRADO (state de la nube, sin pausas)', cloudOf(full(pauses))]]) {
    const { plan, why } = buildWorkerPlan({ data: { result: 'ok', state, settings: {}, calls: [], checkedAt: Date.now() },
      owner: OWNER, leaseExpiresAt: now.getTime() + 80000, lastEndedAt: null, now: now.getTime() });
    if (!plan) { console.log(`  ${name}: SIN PLAN (${why})`); continue; }
    const sp = plan.scheduledPauses.map(s => `${s.type} ${hm(s.startedAt)}-${hm(s.endedAt)}`).join(', ') || 'ninguna';
    console.log(`  ${name}\n     pausas planeadas que quedan: ${sp}\n     última pausa vista: ${plan.lastPause ? plan.lastPause.type + ' ' + hm(plan.lastPause.startedAt) + '-' + hm(plan.lastPause.endedAt) : 'ninguna'}\n     ¿cree que hay pausa planeada AHORA?: ${plannedPauseNow(plan, now.getTime()) ? 'SÍ' : 'no'}`);
  }
}

run('0. Control: no tomó ninguna pausa', [], [9, 15]);
run('1. Break tomado ANTES de su hora', [{ type: 'break', from: [8, 50], to: [9, 5] }], [9, 15]);
run('2. Break tomado A su hora, ya de vuelta', [{ type: 'break', from: [9, 10], to: [9, 25] }], [9, 27]);
run('3. Almuerzo tomado antes de su hora', [{ type: 'lunch', from: [12, 30], to: [13, 0] }], [13, 10]);
