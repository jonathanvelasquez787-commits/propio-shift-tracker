import { PORTAL_ORIGIN, TRACKER_ORIGIN, TWILIO_EVENT_ORIGINS, BRIDGE_MAX_AGE, accountScopeValid, readPropioSignal, readPropioRequestBody, propioRequestKind, validateBridgeEvent, validateBridgePlan, validateBridgeReinforcement, createPropioReducer } from '../../js/propio-bridge-rules.js';
import { validatePortalRecord, portalRecordKey } from '../../js/propio-history-records.js';
import { validateFetchRange, splitRecordsByRange } from '../../js/propio-history-range.js';
import { createAutomationStatus } from '../../js/automation-status.js';
import { validateAutomationLease } from '../../js/automation-lease.js';
import { createWorkerSession } from './worker-session.js';
import { createWorkerLease } from './worker-lease.js';
import { createWorkerData } from './worker-data.js';
import { buildWorkerPlan } from './worker-plan.js';

const KEY = 'bridge-v1';
// Portal nuevo: turno y llamadas (avisos de Twilio y lo que se ve). La API, el historial y los clics siguen siendo del V1.
const PORTAL_V2_ORIGIN = 'https://interpreters-v2.propio-ls.com';
// Cada portal admite una sola sesión: al entrar en uno el otro cae al login, a veces antes de que se reconozca la entrada.
export const PORTAL_SWITCH_MS = 60000;
// Una vista sin reconocer no cierra la sesión de la pestaña: vale lo último confirmado.
const holdsSession = tab => tab.session === 'authenticated' || (tab.session === 'unknown' && tab.signedIn === true);
const URLS = [`${PORTAL_ORIGIN}/*`, ...TWILIO_EVENT_ORIGINS.map(origin => `${origin}/v4/EndpointEvents*`)];
const SIGN_OUT_DESTINATIONS = new Set(['https://propio.com', 'https://www.propio.com']);
const fresh = () => ({ mode: 'observe', accountScope: null, tabs: {}, session: null, queue: [], completed: 0, last: [], attention: null,
  preparation: { enabled: false, availabilityPaused: false, manualStopDay: null, skippedPauses: [], plan: null, doneFor: null, lastAttemptAt: 0,
    spacing: { enabled: false, minutes: 2, lastEndedAt: null }, waitReason: null,
    resume: { break: false, lunch: false, mode: 'manual' }, pendingPause: null, resumedPauses: [], reinforcement: null,
    startTries: { count: 0, lastAt: 0 }, controlLost: { since: 0, seenAt: 0 } } });
const BADGE_PROBLEMS = new Set(['queue-full', 'expired-event', 'event-rejected', 'tracker-needs-review']);
const BADGE_TITLE = 'Propio · Tracker y vista original';
// Cuantos eventos de llamadas seguidos (HTTP 2xx) sin un "name" legible hacen pensar que Propio cambio sus señales.
export const SIGNALS_ODD_LIMIT = 8;
// Salto entre latidos (normal ~30 s) a partir del cual se sospecha que la PC se suspendio.
export const SLEEP_GAP_MS = 3 * 60000;
// Propio caido / pagina congelada / limite de duracion (Twilio corta las llamadas a las 4 h por defecto; 10 min de margen).
// IDLE: la pagina dice "sin llamada" durante tanto tiempo mientras la extension cree que hay una.
// SILENT: la pestaña no reporta nada durante tanto tiempo (pagina congelada).
export const IDLE_LIMIT_MS = 2 * 60000;
export const SILENT_LIMIT_MS = 5 * 60000;
// Margen para retomar las llamadas tras un Break/Lunch que terminó antes de que el worker se enterara (PC dormida, plan tardío).
export const LATE_RESUME_LIMIT_MS = 30 * 60000;
export const CALL_MAX_MS = 250 * 60000;
// Start Calls confirmado START_ATTEMPTS_MAX veces seguidas sin que Propio te ponga disponible: espera START_BACKOFF_MS antes de otra tanda.
export const START_ATTEMPTS_MAX = 5;
export const START_BACKOFF_MS = 5 * 60000;
// Tiempo queriendo pulsar Start Calls sin encontrar el control en el portal antes de avisar con la "!".
export const CONTROL_LOST_LIMIT_MS = 3 * 60000;
// Marca "!" en el icono de Chrome cuando la extension esta vinculada y NO esta registrando (o hay llamadas trabadas).
// "tracker-closed" NO cuenta: con la ventanita cerrada las llamadas esperan en la cola y no se pierden.
export function badgeFor(state, extra = {}) {
  if (!state?.accountScope) return { text: '', title: BADGE_TITLE };
  if (state.mode !== 'auto' || BADGE_PROBLEMS.has(state.attention)) return { text: '!', title: 'Propio: la extensión NO está registrando. Abrí la ventanita para ver por qué.' };
  if (Number(state.diagnostic?.oddRun) >= SIGNALS_ODD_LIMIT) return { text: '!', title: 'Propio: parece que cambió sus señales de llamadas y la extensión podría no registrarlas. Abrí la ventanita.' };
  const prep = state.preparation || {}, nowMs = Number.isFinite(extra.now) ? extra.now : Date.now();
  if (Number(prep.startTries?.count) >= START_ATTEMPTS_MAX && nowMs - Number(prep.startTries.lastAt) < START_BACKOFF_MS) return { text: '!', title: 'Propio: la extensión intentó ponerte disponible varias veces y Propio no respondió. Revisá el portal o hacelo vos.' };
  if (prep.controlLost?.since && nowMs - prep.controlLost.since >= CONTROL_LOST_LIMIT_MS && nowMs - prep.controlLost.seenAt < 60000) return { text: '!', title: 'Propio: la extensión no encuentra el botón para ponerte disponible en el portal. Si Propio cambió sus textos, abrí la ventanita.' };
  // Parte 5: sin sesion propia del worker (falta, vencida o de otra cuenta) NO puede trabajar con todo cerrado; el resto de fallas del modo todo cerrado se ven solo en el cuadro.
  if (extra.workerSession) return { text: '!', title: 'Propio: la extensión no puede trabajar con todo cerrado porque falta la sesión propia del worker. Abrí la ventanita y tocá «Conectar sesión del worker».' };
  // Sesion de Propio cerrada: hay una pestaña del portal con la sesion cerrada y ninguna con la sesion abierta.
  // Sin pestaña de Propio abierta es normal y NO avisa.
  const portals = Object.values(state.tabs || {});
  if (portals.some(tab => tab.session === 'logged-out') && !portals.some(tab => tab.session === 'authenticated')) return { text: '!', title: 'Propio: saliste de tu sesión y no se registran llamadas hasta que vuelvas a entrar.' };
  return { text: '', title: BADGE_TITLE };
}
export function pendingQueueSummary(queue, now = Date.now()) {
  const times = queue.map(item => Date.parse(item?.event?.at)).filter(time => Number.isFinite(time) && time >= 0 && time <= now + 10000);
  if (!times.length) return null;
  const oldest = Math.min(...times), expires = oldest + BRIDGE_MAX_AGE;
  return { oldestAt: new Date(oldest).toISOString(), expiresAt: new Date(expires).toISOString(), expired: now > expires };
}
export function createBridgeWorker(api, { now = () => Date.now(), randomId = () => crypto.randomUUID(), sessionOptions = {} } = {}) {
  const workerSession = createWorkerSession(api, { now, ...sessionOptions });
  const workerLease = createWorkerLease(api, workerSession, { now, ...sessionOptions });
  const workerData = createWorkerData(api, workerSession, { now, ...sessionOptions });
  const reduce = createPropioReducer({ randomId }), pending = new Map();
  let serial = Promise.resolve(), flushing = null, acceptedLease = null, leaseDeadline = 0;
  let shownBadge = null, workerSessionProblem = false;
  const showBadge = async state => {
    const badge = badgeFor(state, { workerSession: workerSessionProblem, now: now() }), key = `${badge.text}|${badge.title}`;
    if (shownBadge === key) return;
    try {
      await api.action?.setBadgeText?.({ text: badge.text });
      if (badge.text) await api.action?.setBadgeBackgroundColor?.({ color: '#f5b301' });
      await api.action?.setTitle?.({ title: badge.title });
      shownBadge = key;
    } catch { /* la marca es solo un aviso: si falla, no se toca el registro */ }
  };
  const transact = operation => {
    const result = serial.then(async () => {
      const stored = (await api.storage.local.get(KEY))[KEY];
      const state = stored?.schema === 1 ? { ...fresh(), ...stored } : fresh();
      state.preparation = { ...fresh().preparation, ...state.preparation, resume: { ...fresh().preparation.resume, ...state.preparation?.resume } };
      state.preparation.spacing = { ...fresh().preparation.spacing, ...state.preparation.spacing };
      const passive = (await api.storage.local.get('automation-device-passive'))['automation-device-passive'];
      if (typeof passive === 'boolean') state.preparation.devicePassive = passive;
      const before = JSON.stringify(state);
      const output = await operation(state);
      if (stored?.schema !== 1 || before !== JSON.stringify(state)) await api.storage.local.set({ [KEY]: { ...state, schema: 1 } });
      await showBadge(state);
      return output;
    });
    serial = result.catch(() => {});
    return result;
  };
  // La ventanita que cae del icono (o el panel lateral) es una pagina de la extension, sin pestaña: se le habla con runtime.sendMessage.
  const EXT_PAGE = 'extension-page';
  async function sendToTab(tabId, packet) {
    let timer;
    try {
      return await Promise.race([tabId === EXT_PAGE ? api.runtime.sendMessage(packet) : api.tabs.sendMessage(tabId, packet, { frameId: 0 }),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 4000); })]);
    } finally { clearTimeout(timer); }
  }
  const ownOrigin = () => { try { return api.runtime?.id ? `chrome-extension://${api.runtime.id}` : null; } catch { return null; } };
  const viaOwnPage = sender => { try { return !sender.tab && ownOrigin() !== null && new URL(sender.url).origin === ownOrigin(); } catch { return false; } };
  // La ventanita del icono es una pagina de la extension sin pestaña: Chrome no le pone frameId (undefined); solo las pestañas lo traen en 0.
  // 2.8.40: una pagina propia de la extension vale como marco principal salvo que sea un marco hijo (frameId > 0); acepta undefined, -1 o null, con o sin pestaña.
  const ownPageUrl = sender => { try { return ownOrigin() !== null && new URL(sender.url).origin === ownOrigin(); } catch { return false; } };
  const topFrame = sender => sender.frameId === 0 || (ownPageUrl(sender) && !(sender.frameId > 0));
  const trackerSender = url => { try { const origin = new URL(url).origin; return origin === TRACKER_ORIGIN || (ownOrigin() !== null && origin === ownOrigin()); } catch { return false; } };
  // La ventana propia del tracker (pagina de la extension) manda sobre la web: si esta abierta y se identifica, las llamadas van solo a ella.
  async function trackers() {
    const own = ownOrigin();
    const ownTabs = own ? await api.tabs.query({ url: `${own}/panel.html*` }) : [];
    const ownFound = (await identify(ownTabs));
    if (ownFound.length) return ownFound;
    const page = own ? await identify([{ id: EXT_PAGE }]) : [];
    if (page.length) return page;
    return identify(await api.tabs.query({ url: `${TRACKER_ORIGIN}/*` }));
  }
  async function identify(tabs) {
    const results = await Promise.all(tabs.map(async tab => {
      try {
        const ready = await sendToTab(tab.id, { kind: 'identify-tracker', refresh: true });
        return accountScopeValid(ready?.accountScope) ? { tabId: tab.id, accountScope: ready.accountScope, plan: validateBridgePlan(ready.plan, now()), reinforcement: validateBridgeReinforcement(ready.reinforcement) } : null;
      } catch { return null; }
    }));
    return results.filter(Boolean);
  }
  function record(state, signal, at, event) {
    state.last = [...state.last, { signal, at }].slice(-20);
    if (state.mode === 'auto' && state.accountScope && event) {
      if (state.queue.length >= 200) { state.mode = 'observe'; state.attention = 'queue-full'; }
      else state.queue.push({ accountScope: state.accountScope, event });
    }
  }
  function callSignal(state, tabId, signal, at, options = {}) {
    const { state: reduced, event } = reduce(state.tabs[tabId], signal, at, options);
    state.tabs[tabId] = { ...state.tabs[tabId], ...reduced };
    if (event?.type === 'call-start' && state.preparation.plan) {
      state.preparation.doneFor = state.preparation.plan.startAt;
      if (state.preparation.pendingPause) finishResume(state);
    }
    if (event?.type === 'call-start') state.preparation.startTries = { count: 0, lastAt: 0 };
    if (event?.type === 'call-end' && validateBridgeEvent(event, now())) state.completed++;
    if (event?.type === 'call-end' && validateBridgeEvent(event, now())) state.preparation.spacing.lastEndedAt = event.at;
    // Latido: la hora de inicio cuenta como "ultimo momento visto" de la llamada.
    if (event?.type === 'call-start') { state.tabs[tabId].aliveAt = at; delete state.tabs[tabId].idleSince; delete state.tabs[tabId].connectedAt; delete state.tabs[tabId].sleepChecks; }
    const queuedBefore = state.queue.length;
    record(state, signal, at, event);
    return { event, queued: state.queue.length > queuedBefore };
  }
  // Se cerro la pestaña de Propio. Si habia una llamada activa NO se pierde: se cierra con la hora del cierre
  // y se marca como final aproximado, para que la app la guarde y diga que paso.
  async function tabRemoved(tabId) {
    await transact(async state => {
      const tab = state.tabs[tabId];
      if (tab?.active) {
        const at = new Date(Math.max(now(), Date.parse(tab.active.startedAt) + 1)).toISOString();
        const closed = callSignal(state, tabId, 'disconnected', at, { endedBy: 'portal-closed' });
        if (!closed?.queued) state.attention = 'portal-closed';
      }
      delete state.tabs[tabId];
      await settleExit(state);
    });
    await flush();
  }
  // Latido (cada vuelta de la alarma, ~30 s): mientras hay una llamada activa se anota el ultimo momento en que la pestaña
  // de Propio se vio viva. Si Chrome se cierra de golpe, se va la luz o se apaga la PC no llega ninguna señal de fin: al
  // volver (onStartup, o cualquier vuelta de la alarma) la llamada huerfana se cierra con ESE momento, marcada como aproximada.
  async function tabIsPortal(tabId) {
    try { const tab = await api.tabs.get(tabId); return typeof tab?.url === 'string' && [PORTAL_ORIGIN, PORTAL_V2_ORIGIN].some(origin => tab.url.startsWith(`${origin}/`)); }
    catch (error) { return !/No tab with id/i.test(String(error?.message || error)); }
  }
  function closeOrphan(state, id, endedBy = 'chrome-restarted', lastMs = null) {
    const tab = state.tabs[id], start = Date.parse(tab.active.startedAt), last = Number.isFinite(lastMs) ? lastMs : Date.parse(tab.aliveAt);
    // Una llamada huerfana de mas de 24 h ya no se puede entregar: se descarta con aviso y NO pausa la grabacion.
    if (now() - start > BRIDGE_MAX_AGE - 60000) state.attention = 'portal-closed';
    else {
      const at = new Date(Math.min(now(), Math.max(Number.isFinite(last) ? last : start, start + 1000))).toISOString();
      const closed = callSignal(state, id, 'disconnected', at, { endedBy });
      if (!closed?.queued) state.attention = 'portal-closed';
    }
    delete state.tabs[id];
  }
  // Propio caido o congelado: la pestaña sigue abierta pero la llamada ya no existe (Propio nunca mando la desconexion).
  // Devuelve el ultimo momento bueno (ms) si la llamada esta trabada, o null si todo va normal. Una llamada larga de
  // verdad NO entra aqui: la pagina dice "conectada" todo el tiempo.
  function stalledAt(tab) {
    const start = Date.parse(tab.active.startedAt), seen = Date.parse(tab.seenAt), idle = Date.parse(tab.idleSince);
    if (Number.isFinite(idle) && now() - idle >= IDLE_LIMIT_MS) { const lastOk = Date.parse(tab.connectedAt); return Number.isFinite(lastOk) ? lastOk : start + 1000; }
    if (Number.isFinite(seen) && now() - seen >= SILENT_LIMIT_MS) return seen;
    if (Number.isFinite(start) && now() - start >= CALL_MAX_MS) return Math.min(Date.parse(tab.aliveAt) || start, start + CALL_MAX_MS - 10 * 60000);
    return null;
  }
  // Parte 2: el worker pide su propio permiso de la nube (90 s) con SU sesion. Solo si hay cuenta, dueño, modo automatico,
  // esta PC no es "solo registro" y la disponibilidad no esta en pausa. Sin sesion del worker no hace nada y lo deja dicho.
  async function renewWorkerLease() {
    const info = await transact(state => ({ scope: state.accountScope, owner: state.coordinationOwner, auto: state.mode === 'auto', passive: state.preparation.devicePassive === true, paused: state.preparation.availabilityPaused === true }));
    if (!info.scope) return workerLease.skip('no-account');
    if (!info.auto || info.passive || info.paused) return workerLease.skip('off');
    if (!info.owner) return workerLease.skip('no-owner');
    return workerLease.renew({ scope: info.scope, owner: info.owner });
  }
  // Parte 5: marca "!" solo si falta la sesion propia del worker (modo auto, esta PC no en "solo registro" y sin ventanita abierta: con ella manda la app).
  async function checkWorkerSessionBadge() {
    let problem = false;
    try {
      const info = await transact(state => ({ scope: state.accountScope, auto: state.mode === 'auto', passive: state.preparation.devicePassive === true }));
      if (info.scope && info.auto && !info.passive) {
        const status = await workerSession.status(info.scope);
        if (['none', 'expired', 'wrong-account'].includes(status.state)) problem = (await trackers()).length === 0;
      }
    } catch { problem = false; }
    if (problem !== workerSessionProblem) { workerSessionProblem = problem; await transact(() => null); }
    return problem;
  }
  // Parte 3: el worker lee los datos de la nube con SU sesion (solo lectura; el plan se calcula en la Parte 4).
  // Mismas condiciones que el permiso, salvo la pausa (leer datos no pulsa nada).
  async function refreshWorkerData() {
    const info = await transact(state => ({ scope: state.accountScope, auto: state.mode === 'auto', passive: state.preparation.devicePassive === true }));
    if (!info.scope) return workerData.skip('no-account');
    if (!info.auto || info.passive) return workerData.skip('off');
    return workerData.refresh({ scope: info.scope });
  }
  // Parte 4b: con todo cerrado el worker arma el plan solo (datos de la nube + su permiso + lo que vio en el portal).
  // Se recalcula cada 5 s como maximo (en cada observacion del portal y en la alarma de 30 s) y vale 12 s.
  let workerPlanCache = null;
  const WORKER_PLAN_USE_MS = 12000;
  async function ensureWorkerPlan(force = false) {
    if (!force && workerPlanCache && now() - workerPlanCache.at < 5000) return;
    const at = now();
    try {
      const info = await transact(state => ({ auto: state.mode === 'auto', passive: state.preparation.devicePassive === true, owner: state.coordinationOwner, lastEndedAt: state.preparation.spacing.lastEndedAt }));
      if (!info.auto || info.passive) { workerPlanCache = { at, plan: null, why: 'off' }; return; }
      const [data, lease] = await Promise.all([workerData.snapshot(), workerLease.status()]);
      const built = buildWorkerPlan({ data, leaseExpiresAt: lease.state === 'granted' ? lease.expiresAt : null, owner: info.owner, lastEndedAt: info.lastEndedAt, now: at });
      workerPlanCache = { at, ...built };
    } catch (err) { workerPlanCache = { at, plan: null, why: 'error' }; }
  }
  function workerFallback(state) {
    const prep = state.preparation, command = prep.command;
    // Mientras hay una orden de pulsar en marcha el plan no cambia (la confirmacion lo compara tal cual).
    if (command && now() - command.at < 5000 && prep.plan) return prep.plan;
    return workerPlanCache?.plan && now() - workerPlanCache.at < WORKER_PLAN_USE_MS ? workerPlanCache.plan : null;
  }
  function workerPlanStatus() {
    const c = workerPlanCache;
    return c ? { state: c.plan ? 'ok' : c.why, at: c.at, inferredStart: c.inferredStart === true } : { state: 'none' };
  }
  async function heartbeat() {
    const active = await transact(async state => {
      await settleExit(state);
      return Object.entries(state.tabs).filter(([, tab]) => tab?.active).map(([id]) => id);
    });
    if (!active.length) return false;
    const lost = new Set();
    for (const id of active) if (!(await tabIsPortal(Number(id)))) lost.add(id);
    await transact(state => {
      const at = new Date(now()).toISOString();
      for (const [id, tab] of Object.entries(state.tabs)) {
        if (!tab?.active) continue;
        if (lost.has(id)) { closeOrphan(state, id); continue; }
        // PC suspendida: el latido normal llega cada ~30 s. Si pasa un salto grande desde el ultimo "sigue viva", la PC
        // pudo dormirse y cortar la llamada. NO se cierra a ciegas: si la pagina de Propio (observacion reciente) sigue
        // diciendo "conectada", la llamada vive; si dice otra cosa, o no responde en 2 vueltas, se cierra con el ultimo
        // momento en que se vio viva.
        const gap = now() - Date.parse(tab.aliveAt);
        if (Number.isFinite(gap) && gap > SLEEP_GAP_MS) {
          const seen = Date.parse(tab.seenAt), fresh = Number.isFinite(seen) && seen <= now() && now() - seen < 15000;
          if (!(fresh && tab.call === 'connected')) {
            tab.sleepChecks = (tab.sleepChecks || 0) + 1;
            if (fresh || tab.sleepChecks >= 2) closeOrphan(state, id, 'computer-slept');
            continue;
          }
        }
        const stalled = stalledAt(tab);
        if (stalled !== null) { closeOrphan(state, id, 'propio-stopped', stalled); continue; }
        tab.aliveAt = at; delete tab.sleepChecks;
      }
    });
    await flush();
    return true;
  }
  function finishResume(state) {
    const prep = state.preparation;
    if (prep.pendingPause) prep.resumedPauses = [...prep.resumedPauses, prep.pendingPause.startedAt].slice(-100);
    prep.pendingPause = null;
  }
  const slotKey = slot => `${slot.type}|${slot.startedAt}`;
  const withoutSkipped = (plan, skipped) => plan && skipped?.length && Array.isArray(plan.scheduledPauses)
    ? { ...plan, scheduledPauses: plan.scheduledPauses.filter(slot => !skipped.includes(slotKey(slot))) } : plan;
  // Un Start Calls tocado a mano dentro de un Break/Lunch planeado lo da por saltado: la extensión deja de esperarlo.
  function skipActivePlannedPauses(state) {
    const prep = state.preparation;
    if (!validateBridgePlan(prep.plan, now())) return;
    const active = (prep.plan.scheduledPauses || []).filter(slot => now() >= Date.parse(slot.startedAt) && now() < Date.parse(slot.endedAt));
    if (!active.length) return;
    prep.skippedPauses = [...(prep.skippedPauses || []), ...active.map(slotKey)].slice(-20);
    prep.plan = withoutSkipped(prep.plan, prep.skippedPauses);
  }
  function dayOf(value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : null;
  }
  function setAvailabilityPaused(state, paused, fromPortal = false) {
    const popupPause = paused && fromPortal && state.preparation.availabilityPaused === true && !state.preparation.manualStopDay;
    state.preparation.availabilityPaused = paused;
    state.preparation.manualStopDay = paused && fromPortal && !popupPause ? dayOf(state.preparation.plan?.startAt) || dayOf(now()) : null;
    if (!paused) { state.preparation.startTries = { count: 0, lastAt: 0 }; return; }
    state.queue = state.queue.filter(item => item.event.type !== 'pause-end');
    if (state.preparation.pendingPause) state.preparation.pendingPause.requestId = null;
  }
  function updatePlan(state, plan, useWorker = false) {
    const prep = state.preparation;
    if (!plan && useWorker) plan = workerFallback(state);
    const cancelPending = () => {
      const requestId = prep.pendingPause?.requestId;
      if (requestId) state.queue = state.queue.filter(item => item.event.id !== requestId);
      prep.pendingPause = null;
    };
    prep.plan = withoutSkipped(plan, prep.skippedPauses);
    const lease = validateAutomationLease(plan?.automationLease, now());
    const sameLease = lease && JSON.stringify(lease) === JSON.stringify(acceptedLease);
    acceptedLease = lease && lease.owner === state.coordinationOwner ? lease : null;
    const nextDeadline = acceptedLease ? performance.now() + Date.parse(acceptedLease.expiresAt) - now() : 0;
    leaseDeadline = sameLease ? Math.min(leaseDeadline, nextDeadline) : nextDeadline;
    if (!plan) return;
    const planDay = prep.availabilityPaused && prep.manualStopDay ? dayOf(validateBridgePlan(plan, now())?.startAt) : null;
    if (planDay && planDay > prep.manualStopDay) { prep.availabilityPaused = false; prep.manualStopDay = null; }
    if (plan.ended) { cancelPending(); return; }
    const active = plan.pause;
    const pending = prep.pendingPause;
    const pendingEnd = pending?.endedAt || pending?.endsAt || pending?.startedAt;
    if (pending && (Date.parse(pending.startedAt) >= Date.parse(plan.endAt) ||
        (active?.startedAt !== pending.startedAt && Date.parse(pendingEnd) <= Date.parse(plan.startAt)))) cancelPending();
    if (active) {
      if (!prep.resume[active.type] || prep.resumedPauses.includes(active.startedAt)) { cancelPending(); return; }
      if (prep.pendingPause?.startedAt !== active.startedAt || prep.pendingPause.endsAt !== active.endsAt) {
        cancelPending();
        prep.pendingPause = { ...active, endedAt: null, requestId: null };
      }
    } else if (prep.pendingPause) {
      if (plan.lastPause?.startedAt === prep.pendingPause.startedAt && plan.lastPause.endedAt) prep.pendingPause.endedAt = plan.lastPause.endedAt;
      else if (!prep.pendingPause.endedAt) cancelPending();
    } else if (plan.lastPause?.endedAt && prep.resume[plan.lastPause.type] && !prep.resumedPauses.includes(plan.lastPause.startedAt) &&
        now() - Date.parse(plan.lastPause.endedAt) <= LATE_RESUME_LIMIT_MS && (!plan.lastCallEndedAt || Date.parse(plan.lastCallEndedAt) <= Date.parse(plan.lastPause.endedAt))) {
      prep.pendingPause = { ...plan.lastPause, endsAt: null, requestId: null };
    }
  }
  function coordinationReason(state) {
    if (state.preparation.devicePassive === true) return 'device-passive';
    if (!acceptedLease || performance.now() >= leaseDeadline || !validateAutomationLease(acceptedLease, now()) || acceptedLease.owner !== state.coordinationOwner) return 'coordination';
    return null;
  }
  function automationStatus(state) {
    return createAutomationStatus({ ...state, coordinationConfirmed: !coordinationReason(state) }, now());
  }
  function schedulePauseEnd(state, packet) {
    const prep = state.preparation, pause = prep.pendingPause, plan = validateBridgePlan(prep.plan, now());
    if (prep.availabilityPaused || coordinationReason(state) || !pause || prep.resume.mode !== 'timed' || !prep.resume[pause.type] || pause.requestId || pause.endedAt ||
        !pause.endsAt || now() < Date.parse(pause.endsAt) || state.mode !== 'auto' || !state.accountScope || !state.session ||
        !plan || plan.ended || now() < Date.parse(plan.startAt) || now() >= Date.parse(plan.endAt) || plan.pause?.startedAt !== pause.startedAt ||
        packet.session !== 'authenticated' || packet.call !== 'idle' || Object.values(state.tabs).some(tab => tab.active)) return;
    const at = new Date(now()).toISOString(), id = randomId();
    record(state, 'pause-end', at, { version: 1, id, type: 'pause-end', at, startedAt: pause.startedAt, pauseType: pause.type });
    if (state.queue.some(item => item.event.id === id)) pause.requestId = id;
  }
  function prepareFirst(state, tabId, packet, otherOnline) {
    const v2 = state.tabs[tabId]?.portal === 'v2';
    const prep = state.preparation, plan = validateBridgePlan(prep.plan, now());
    prep.spacing.waitUntil = null;
    const lost = prep.controlLost || { since: 0, seenAt: 0 };
    prep.controlLost = { since: 0, seenAt: 0 };
    if (plan?.hasCall || plan?.ended || state.tabs[tabId]?.call === 'connected') { if (plan) prep.doneFor = plan.startAt; }
    const hold = reason => { prep.waitReason = reason; return { prepare: false, stopCalls: false }; };
    const command = action => {
      const commandId = randomId();
      prep.command = { id: commandId, action, at: now(), tabId, documentId: packet.documentId, owner: acceptedLease.owner, accountScope: state.accountScope, plan: JSON.stringify(plan) };
      return { prepare: action === 'start', stopCalls: action === 'stop', authorizationUntil: acceptedLease.expiresAt, commandId };
    };
    if (state.tabs[tabId]?.call === 'connected') { if (prep.pendingPause) finishResume(state); return hold('in-call'); }
    const pending = prep.pendingPause;
    const resumeReady = pending?.endedAt && prep.resume[pending.type];
    const completedPause = pending?.endedAt ? pending : plan?.lastPause;
    const plannedPause = plan?.scheduledPauses.some(slot => now() >= Date.parse(slot.startedAt) && now() < Date.parse(slot.endedAt) &&
      !(completedPause?.type === slot.type && completedPause.endedAt &&
        Date.parse(completedPause.startedAt) < Date.parse(slot.endedAt) && Date.parse(completedPause.endedAt) > Date.parse(slot.startedAt)));
    const firstReady = prep.enabled && plan?.scheduleVerified && prep.doneFor !== plan.startAt && !plan.hasCall && !plannedPause;
    if (state.mode !== 'auto' || !state.accountScope || !state.session || packet.session !== 'authenticated') return hold('connection');
    if (!plan || !plan.scheduleVerified) return hold('schedule');
    if (plan.ended || now() >= Date.parse(plan.endAt)) return hold('shift-ended');
    if (now() < Date.parse(plan.startAt)) return hold('before-shift');
    if (state.attention === 'multiple-trackers' || state.attention === 'tracker-needs-review') return hold('review');
    if (packet.call !== 'idle' || Object.values(state.tabs).some(tab => tab.active)) return hold(packet.call === 'incoming' ? 'incoming' : 'portal-state');
    if (prep.availabilityPaused) return hold('manual-paused');
    const coordination = coordinationReason(state);
    if (coordination) return hold(coordination);
    const portals = Object.entries(state.tabs).filter(([, tab]) => (tab.portal === 'v2') === v2 && tab.session === 'authenticated' && tab.blockedDocument !== tab.documentId && now() - Date.parse(tab.seenAt) < 15000);
    if (portals.length !== 1 || portals[0][0] !== String(tabId)) return hold('multiple-portals');
    const spacing = prep.spacing;
    const lastEnded = Math.max(Date.parse(spacing.lastEndedAt) || 0, Date.parse(plan.lastCallEndedAt) || 0);
    const spacingReady = spacing.enabled === true && !firstReady && !resumeReady &&
      (plan.hasCall || (lastEnded >= Date.parse(plan.startAt) && lastEnded <= now()));
    if ((plan.pause && !(pending?.endedAt && plan.pause.startedAt === pending.startedAt)) || plannedPause) return hold('pause');
    const lastPauseEnd = Date.parse(plan.lastPause?.endedAt);
    if (Number.isFinite(lastPauseEnd) && !prep.resume[plan.lastPause.type] && lastEnded <= lastPauseEnd) return hold('pause-return-off');
    const acw = plan.acw;
    // A snapshot from before the call ended cannot resume availability afterward.
    const acwFresh = acw && Date.parse(acw.observedAt) <= now() && now() - Date.parse(acw.observedAt) <= 15000 &&
      (!spacing.lastEndedAt || Date.parse(acw.observedAt) >= Date.parse(spacing.lastEndedAt));
    const waitUntil = spacingReady && acwFresh ? Date.parse(acw.startedAt) + spacing.minutes * 60000 : null;
    prep.spacing.waitUntil = waitUntil ? new Date(waitUntil).toISOString() : null;
    if (spacingReady && (!acwFresh || now() < waitUntil)) {
      prep.waitReason = acwFresh ? 'spacing' : plan.acwVerified ? 'acw-pending' : 'acw-update';
      if (packet.available !== true || now() - (prep.lastStopAttemptAt || 0) < 15000) return { prepare: false, stopCalls: false };
      prep.lastStopAttemptAt = now(); record(state, 'spacing-stop', new Date(now()).toISOString(), null);
      return command('stop');
    }
    if (!firstReady && !resumeReady && !spacingReady) return hold(prep.enabled && (prep.doneFor === plan.startAt || plan.hasCall) ? 'first-done' : !prep.enabled && spacing.enabled === true && !plan.hasCall ? 'first-call-wait' : 'off');
    if (packet.offline !== true) {
      if (packet.available === true) prep.startTries = { count: 0, lastAt: 0 };
      else prep.controlLost = { since: lost.since && now() - lost.seenAt < 60000 ? lost.since : now(), seenAt: now() };
      return hold(packet.available === true ? 'available' : 'offline-control');
    }
    // En línea (o en llamada) por el otro portal: no se pulsa Start en este. Stop sí sigue funcionando.
    if (otherOnline) return hold('multiple-portals');
    if ((prep.startTries?.count || 0) >= START_ATTEMPTS_MAX) {
      if (now() - prep.startTries.lastAt < START_BACKOFF_MS) return hold('start-failing');
      prep.startTries = { count: 0, lastAt: 0 };
    }
    if (now() - prep.lastAttemptAt < 15000) return hold('retry');
    prep.lastAttemptAt = now();
    prep.waitReason = 'starting';
    record(state, 'start-calls', new Date(now()).toISOString(), null);
    return command('start');
  }
  // ¿Alguna de estas pestañas sigue abierta en SU portal? El registro puede quedar atrás (se fue a otra web).
  async function stillOpen(entries) {
    if (!entries.length) return false;
    try {
      const [v1, v2] = await Promise.all([PORTAL_ORIGIN, PORTAL_V2_ORIGIN]
        .map(async origin => (await api.tabs.query({ url: `${origin}/*` })).map(tab => String(tab.id))));
      return entries.some(([id, tab]) => (tab.portal === 'v2' ? v2 : v1).includes(id));
    } catch { return true; } // Sin poder confirmar no se cierra el turno ni se pulsa Start.
  }
  const sessionElsewhere = (state, tabId) => stillOpen(Object.entries(state.tabs)
    .filter(([id, tab]) => id !== String(tabId) && holdsSession(tab) && !(tab.blockedDocument && tab.blockedDocument === tab.documentId)));
  const otherBusy = (state, v2) => stillOpen(Object.entries(state.tabs)
    .filter(([, tab]) => (tab.portal === 'v2') !== v2 && holdsSession(tab) && tab.offline !== true));
  const fromPortal = sender => { try { return [PORTAL_ORIGIN, PORTAL_V2_ORIGIN].includes(new URL(sender.url).origin); } catch { return false; } };
  // Para el aviso del cuadro: en qué portal hay sesión. Si parecen los dos, manda el que entró último
  // (Propio saca al otro, pero una pestaña en segundo plano tarda en enterarse). Una pestaña que
  // lleva dos minutos sin dar lecturas no cuenta.
  async function signedInPortal(state) {
    const held = Object.entries(state.tabs)
      .filter(([, tab]) => holdsSession(tab) && !(tab.blockedDocument && tab.blockedDocument === tab.documentId) && now() - Date.parse(tab.seenAt) < 120000)
      .sort(([, a], [, b]) => String(b.enteredAt || '').localeCompare(String(a.enteredAt || '')));
    for (const entry of held) if (await stillOpen([entry])) return entry[1].portal === 'v2' ? 'v2' : 'v1';
    return null;
  }
  const onPortal = (state, portal) => Object.entries(state.tabs).filter(([, tab]) => (tab.portal || 'v1') === portal);
  // Portal en el que se espera la entrada: esta misma pestaña si cambió de portal, o el otro si sigue abierto.
  async function awaitedPortal(state, previous, portal) {
    if (previous.portal && previous.portal !== portal) return portal;
    const other = portal === 'v2' ? 'v1' : 'v2';
    return await stillOpen(onPortal(state, other)) ? other : null;
  }
  // Salida en espera: si nadie entró a tiempo, o se cerró la pestaña esperada, se cierra con la hora de la salida.
  async function settleExit(state) {
    const exit = state.pendingExit;
    if (!exit) return;
    if (state.session?.sessionId === exit.sessionId) {
      const age = now() - Date.parse(exit.at);
      if (age < PORTAL_SWITCH_MS && await stillOpen(onPortal(state, exit.wait))) return;
      if (age < BRIDGE_MAX_AGE - 60000) closeSession(state, exit.at);
      else state.session = null; // Demasiado vieja para entregarla: no debe frenar la grabación.
    }
    delete state.pendingExit;
  }
  function closeSession(state, at) {
    if (!state.session) return;
    for (const [id, tab] of Object.entries(state.tabs)) {
      if (tab.active) callSignal(state, id, 'disconnected', at);
      // El V2 es una sola carga: solo se bloquea el documento que todavía muestra la sesión que se cierra.
      if (tab.portal !== 'v2' || holdsSession(tab)) state.tabs[id].blockedDocument = tab.documentId;
      delete state.tabs[id].signOutPending;
    }
    const session = state.session; state.session = null;
    // Sin la entrada enviada, la app no unio el turno a esta sesion: el cierre lo pide aparte.
    const closeOpenShift = state.sessionStartSent === false ? { endOpenShift: true } : {};
    record(state, 'session-end', at, state.shiftOnExitPreference === false ? null : { version: 1, id: randomId(), type: 'session-end', ...session, ...closeOpenShift, at });
  }
  async function navigationCommitted(details) {
    if (details.frameId !== 0 || details.tabId < 0) return;
    try { if (!SIGN_OUT_DESTINATIONS.has(new URL(details.url).origin)) return; } catch { return; }
    // Address-bar visits, bookmarks, reloads and Back are not sign-out evidence.
    if (!['link', 'form_submit'].includes(details.transitionType) &&
        !details.transitionQualifiers?.some(value => ['client_redirect', 'server_redirect'].includes(value))) return;
    if (details.transitionQualifiers?.some(value => ['from_address_bar', 'forward_back'].includes(value))) return;
    await transact(async state => {
      const tab = state.tabs[details.tabId], intent = tab?.signOutPending;
      if (!intent || !state.session || intent.sessionId !== state.session.sessionId ||
          now() - intent.at > 60000 || now() < intent.at) return;
      const at = new Date(now()).toISOString();
      if (await sessionElsewhere(state, details.tabId)) {
        if (tab.active) callSignal(state, details.tabId, 'disconnected', at);
        delete state.tabs[details.tabId].signOutPending;
      } else closeSession(state, at);
      state.tabs[details.tabId] = { ...state.tabs[details.tabId], session: 'logged-out', signedIn: false, call: 'unknown', seenAt: at };
    });
    await flush();
  }
  function beforeRequest(details) {
    const kind = propioRequestKind(details.url);
    if (!kind || details.tabId < 0 || pending.size >= 200) return;
    if (kind === 'portal-api' && details.method !== 'POST' && !['xmlhttprequest', 'websocket'].includes(details.type)) return;
    try {
      const from = new URL(details.initiator).origin;
      if (from !== PORTAL_ORIGIN && !(kind === 'twilio' && from === PORTAL_V2_ORIGIN)) return;
    } catch { return; }
    // Other portal APIs contribute only a counter; never inspect their bodies.
    let signal = null, format = 'not-read', odd = false;
    try {
      if (kind !== 'portal-api' && details.method === 'POST') {
        const parsed = readPropioRequestBody(details.requestBody);
        format = parsed.format; signal = readPropioSignal(details.url, parsed.body);
        if (kind === 'twilio') odd = typeof parsed.body?.name !== 'string';
      }
      pending.set(details.requestId, { signal, kind, format, odd, tabId: details.tabId, at: new Date(details.timeStamp).toISOString() });
    } catch { /* Raw bodies, headers and URLs are never retained. */ }
  }
  async function completed(details) {
    const item = pending.get(details.requestId); pending.delete(details.requestId);
    if (!item) return;
    await transact(state => {
      const diagnostic = state.diagnostic || { requests: 0, recognized: 0, last: [] };
      const success = details.statusCode >= 200 && details.statusCode < 300;
      state.diagnostic = { requests: Math.min(1000000, diagnostic.requests + 1), recognized: Math.min(1000000, diagnostic.recognized + Number(success && !!item.signal)),
        last: [...diagnostic.last, { kind: item.kind, format: item.format, status: details.statusCode, result: !success ? 'http-error' : item.signal ? 'recognized' : 'unknown', at: item.at }].slice(-20) };
      // Racha de eventos de llamadas que no se entienden (cambio de formato de Propio); uno legible la reinicia.
      if (success && item.kind === 'twilio') state.diagnostic.oddRun = item.odd ? Math.min(1000, (Number(diagnostic.oddRun) || 0) + 1) : 0;
      else state.diagnostic.oddRun = Number(diagnostic.oddRun) || 0;
      if (!success || !item.signal) return;
      callSignal(state, item.tabId, item.signal, item.at);
    });
    await flush();
  }
  async function flushOnce() {
    const targets = await trackers();
    // Hold delivery while an account has multiple writable app tabs open.
    const queued = await transact(state => {
      if (state.mode !== 'auto') return null;
      const matched = targets.filter(target => target.accountScope === state.accountScope);
      if (matched.length === 1) {
        updatePlan(state, matched[0].plan);
        if (['multiple-trackers', 'tracker-closed'].includes(state.attention)) state.attention = null;
      } else { updatePlan(state, null, matched.length === 0); state.attention = matched.length ? 'multiple-trackers' : 'tracker-closed'; }
      if (!state.queue.length) return null;
      if (matched.length !== 1) { state.attention = matched.length ? 'multiple-trackers' : 'tracker-closed'; return null; }
      const item = state.queue[0];
      if (item.event.type === 'pause-end' && coordinationReason(state)) {
        state.queue.shift();
        if (state.preparation.pendingPause?.requestId === item.event.id) state.preparation.pendingPause.requestId = null;
        return null;
      }
      if (item.accountScope !== state.accountScope || !validateBridgeEvent(item.event, now())) {
        state.mode = 'observe'; state.attention = 'expired-event'; return null;
      }
      return { item, tabId: matched[0].tabId };
    });
    if (!queued) return false;
    let ack;
    try { ack = await sendToTab(queued.tabId, { kind: 'deliver-event', accountScope: queued.item.accountScope, event: queued.item.event }); }
    catch { ack = { status: 'blocked', reason: 'tracker-closed' }; }
    return transact(state => {
      if (state.queue[0]?.event.id !== queued.item.event.id || state.accountScope !== queued.item.accountScope) return false;
      if (ack?.status === 'ok') {
        if (queued.item.event.type === 'history-records') state.historySeen = [...(state.historySeen || []), ...queued.item.event.records.map(row => ({ key: portalRecordKey(row), signature: JSON.stringify(row), at: now() }))].slice(-2000);
        if (queued.item.event.type === 'pause-end' && state.preparation.pendingPause?.requestId === queued.item.event.id) {
          if (ack.superseded) finishResume(state);
          else state.preparation.pendingPause.endedAt = queued.item.event.at;
        }
        state.queue.shift(); state.attention = null; return true;
      }
      if (queued.item.event.type === 'pause-end' && ack?.reason === 'coordination') {
        state.queue.shift();
        if (state.preparation.pendingPause?.requestId === queued.item.event.id) state.preparation.pendingPause.requestId = null;
        return false;
      }
      state.attention = ack?.status === 'rejected' ? 'event-rejected' : 'tracker-needs-review';
      if (ack?.status === 'rejected') state.mode = 'observe';
      return false;
    });
  }
  function flush() {
    if (!flushing) flushing = (async () => { for (let i = 0; i < 200 && await flushOnce(); i++) {} })().finally(() => { flushing = null; });
    return flushing;
  }
  async function refreshBackground() {
    await flush();
    // El V2 también: en segundo plano Chrome frena sus temporizadores y su estado quedaría viejo.
    const found = await Promise.all([PORTAL_ORIGIN, PORTAL_V2_ORIGIN].map(origin => api.tabs.query({ url: `${origin}/*` })));
    const portals = [...new Map(found.flat().map(tab => [tab.id, tab])).values()];
    await Promise.allSettled(portals.filter(tab => !tab.discarded && !tab.frozen)
      .map(tab => sendToTab(tab.id, { kind: 'sample-portal' })));
  }
  async function message(packet, sender) {
    if (sender.id !== api.runtime.id) return null;
    if (packet?.kind === 'portal-layout-observation') {
      if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !['disabled','loading','native-present','waiting-offline','native-missing'].includes(packet.state)) return null;
      try { if (new URL(sender.url).origin !== PORTAL_ORIGIN) return null; } catch { return null; }
      return transact(async state => {
        const saved = (await api.storage.local.get('propio-original-layout-v1'))['propio-original-layout-v1'];
        if (saved?.revision !== packet.revision || !state.tabs[sender.tab.id]) return null;
        state.tabs[sender.tab.id].layout = { state: packet.state, revision: packet.revision, reportedAt: new Date(now()).toISOString() };
        return { ok: true };
      });
    }
    if (packet?.kind === 'acw-pill') {
      // Solo lectura para la pildora de ACW que se dibuja en la pagina de Propio.
      if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return null;
      if (!fromPortal(sender)) return null;
      // El próximo turno va aparte del estado común: solo la píldora lo usa.
      return { ok: true, status: await transact(state => {
        const status = automationStatus(state);
        return status && { ...status, nextStartAt: state.preparation.plan?.nextStartAt || null };
      }) };
    }
    if (packet?.kind === 'confirm-automation-action') {
      if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return null;
      if (!fromPortal(sender)) return null;
      return transact(async state => {
        const prep = state.preparation, command = prep.command, tab = state.tabs[sender.tab.id];
        const elapsed = now() - command?.at;
        if (!command || command.id !== packet.commandId || command.tabId !== sender.tab.id || command.documentId !== packet.documentId ||
            command.owner !== state.coordinationOwner || command.accountScope !== state.accountScope || coordinationReason(state) || prep.availabilityPaused || state.mode !== 'auto' ||
            !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 3000 || JSON.stringify(validateBridgePlan(prep.plan, now())) !== command.plan ||
            !tab || tab.documentId !== packet.documentId || tab.session !== 'authenticated' || tab.call !== 'idle' ||
            Object.values(state.tabs).some(item => item.active || ['incoming','connected'].includes(item.call))) return { ok: false };
        if (command.action === 'start' && await otherBusy(state, tab.portal === 'v2')) { prep.command = null; prep.waitReason = 'multiple-portals'; return { ok: false }; }
        prep.command = null;
        if (command.action === 'start') prep.startTries = { count: (prep.startTries?.count || 0) + 1, lastAt: now() };
        return { ok: true, authorizationUntil: acceptedLease.expiresAt };
      });
    }
    if (packet?.kind === 'apply-portal-layout') {
      if (sender.frameId !== 0 || !sender.tab || !Number.isInteger(sender.tab.id)) return null;
      try { if (new URL(sender.url).origin !== PORTAL_ORIGIN) return null; } catch { return null; }
      return transact(async state => {
        const preferences = (await api.storage.local.get('propio-original-layout-v1'))['propio-original-layout-v1'];
        if (!preferences || preferences.revision !== packet.revision || typeof preferences.enabled !== 'boolean') return { ok: false, reason: 'layout-stale' };
        const tab = state.tabs[sender.tab.id];
        const elapsed = now() - Date.parse(tab?.seenAt);
        if (!tab || tab.session !== 'authenticated' || tab.blockedDocument === tab.documentId || tab.call !== 'idle' || !tab.offline || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 3000 ||
            Object.values(state.tabs).some(item => item.active || ['connected', 'incoming'].includes(item.call)) ||
            (state.preparation.waitReason === 'starting' && now() - state.preparation.lastAttemptAt < 3000)) return { ok: false, reason: 'portal-busy' };
        const portals = await api.tabs.query({ url: `${PORTAL_ORIGIN}/*` });
        if (portals.length !== 1 || portals[0].id !== sender.tab.id) return { ok: false, reason: 'multiple-portals' };
        const previous = (await api.storage.local.get('propio-original-layout-reload'))['propio-original-layout-reload'];
        if (previous?.revision === packet.revision && previous.tabId === sender.tab.id) return { ok: true, alreadyApplied: true };
        await api.storage.local.set({ 'propio-original-layout-reload': { revision: packet.revision, tabId: sender.tab.id } });
        try { await api.tabs.reload(sender.tab.id); }
        catch { await api.storage.local.set({ 'propio-original-layout-reload': previous || null }); return { ok: false, reason: 'layout-reload-failed' }; }
        return { ok: true };
      });
    }
    if (packet?.kind === 'portal-manual-availability') {
      if (sender.frameId !== 0 || !sender.tab || !['start', 'stop'].includes(packet.action)) return null;
      if (!fromPortal(sender)) return null;
      return transact(state => {
        const tab = state.tabs[sender.tab.id];
        if (!state.session || tab?.session !== 'authenticated' || tab.documentId !== packet.documentId || tab.blockedDocument === packet.documentId ||
            now() < Date.parse(tab.seenAt) || now() - Date.parse(tab.seenAt) > 15000) return { ok: false, reason: 'session-not-confirmed' };
        setAvailabilityPaused(state, packet.action === 'stop', true);
        if (packet.action === 'start') skipActivePlannedPauses(state);
        record(state, packet.action === 'stop' ? 'manual-stop' : 'manual-start', new Date(now()).toISOString(), null);
        return { ok: true };
      });
    }
    if (packet?.kind === 'portal-sign-out') {
      if (sender.frameId !== 0 || !sender.tab || !Number.isInteger(sender.tab.id) || sender.tab.id < 0 || !/^[\w-]{12,100}$/.test(packet.documentId || '')) return null;
      try { if (new URL(sender.url).origin !== PORTAL_ORIGIN) return null; } catch { return null; }
      return transact(state => {
        const tab = state.tabs[sender.tab.id];
        if (!state.session || tab?.session !== 'authenticated' || tab.documentId !== packet.documentId || tab.blockedDocument === packet.documentId) return { ok: false, reason: 'session-not-confirmed' };
        tab.signOutPending = { documentId: packet.documentId, sessionId: state.session.sessionId, at: now() };
        return { ok: true };
      });
    }
    if (packet?.kind === 'portal-observation') {
      if (sender.frameId !== 0 || !sender.tab || !Number.isInteger(sender.tab.id) || sender.tab.id < 0) return null;
      let origin;
      try { origin = new URL(sender.url).origin; } catch { return null; }
      if (origin !== PORTAL_ORIGIN && origin !== PORTAL_V2_ORIGIN) return null;
      const portal = origin === PORTAL_V2_ORIGIN ? 'v2' : 'v1';
      if (!/^[\w-]{12,100}$/.test(packet.documentId || '') || !['authenticated', 'logged-out', 'unknown'].includes(packet.session) ||
          !['connected', 'idle', 'incoming', 'unknown'].includes(packet.call) ||
          (packet.signal && !['incoming', 'accepted', 'rejected', 'disconnected'].includes(packet.signal))) return null;
      const at = new Date(now()).toISOString();
      const observed = typeof packet.observedAt === 'string' ? Date.parse(packet.observedAt) : NaN;
      const recentObservation = () => Number.isFinite(observed) && now() >= observed && now() - observed <= 3000;
      await transact(async state => {
        const tabId = sender.tab.id;
        await settleExit(state);
        // F5 a mitad de llamada: la pagina nueva trae otro documentId y la llamada de la anterior se corto sin avisar.
        // No se pierde: se cierra con la hora de la recarga y se marca como final aproximado.
        const before = state.tabs[tabId];
        if (before?.active && before.documentId && before.documentId !== packet.documentId) {
          const closeAt = new Date(Math.max(now(), Date.parse(before.active.startedAt) + 1)).toISOString();
          const closed = callSignal(state, tabId, 'disconnected', closeAt, { endedBy: 'portal-reloaded' });
          if (!closed?.queued) state.attention = 'portal-closed';
        }
        const previous = state.tabs[tabId] || {};
        const blocked = previous.blockedDocument === packet.documentId;
        const signedIn = packet.session === 'authenticated' || (packet.session === 'unknown' && (previous.portal || 'v1') === portal && previous.signedIn === true);
        const enteredAt = signedIn ? (previous.signedIn && (previous.portal || 'v1') === portal && previous.enteredAt) || at : null;
        state.tabs[tabId] = { ...previous, portal, signedIn, enteredAt, documentId: packet.documentId, session: packet.session, call: packet.call, offline: packet.offline === true,
          seenAt: Number.isFinite(observed) ? new Date(observed).toISOString() : at, observationFresh: recentObservation() };
        // A logout page can briefly load inside the portal before the public
        // redirect. Unknown UI keeps the intent; a new authenticated document cancels it.
        if (previous.documentId !== packet.documentId && packet.session === 'authenticated') delete state.tabs[tabId].signOutPending;
        if (packet.session === 'authenticated' && !blocked) delete state.pendingExit;
        if (packet.session === 'authenticated' && !blocked && !state.session) {
          state.session = { sessionId: randomId(), startedAt: at };
          state.sessionStartSent = state.shiftOnEntryPreference !== false;
          record(state, 'session-start', at, state.shiftOnEntryPreference === false ? null : { version: 1, id: randomId(), type: 'session-start', ...state.session, at });
        } else if (packet.session === 'logged-out' && state.session) {
          // Login remains a fallback when the session expires without a click.
          // Con otra pestaña de cualquiera de los dos portales todavía dentro, el turno sigue.
          const elsewhere = await sessionElsewhere(state, tabId);
          const wait = elsewhere || state.pendingExit ? null : await awaitedPortal(state, previous, portal);
          if (elsewhere || wait || state.pendingExit) {
            if (state.tabs[tabId].active) callSignal(state, tabId, 'disconnected', at);
            if (elsewhere) delete state.tabs[tabId].signOutPending;
            else if (wait) state.pendingExit = { sessionId: state.session.sessionId, wait, at };
          } else closeSession(state, at);
        }
        // Seguimiento para detectar a Propio caido: ultima vez "conectada" y desde cuando dice "sin llamada".
        if (state.tabs[tabId].active && packet.session === 'authenticated') {
          if (packet.call === 'connected') { state.tabs[tabId].connectedAt = at; delete state.tabs[tabId].idleSince; }
          else if (packet.call === 'idle' && !state.tabs[tabId].idleSince) state.tabs[tabId].idleSince = at;
        }
        if (packet.session === 'logged-out') delete state.tabs[tabId].blockedDocument;
        if (packet.session === 'authenticated' && !blocked && packet.signal) callSignal(state, tabId, packet.signal, at);
        if (!blocked && recentObservation()) schedulePauseEnd(state, packet);
      });
      await ensureWorkerPlan();
      await flush();
      // El V2 sin sesión no decide nada, y una pestaña vieja en su login no pisa lo que se ve del V2.
      if (portal === 'v2' && packet.session !== 'authenticated') return { ok: true };
      const forAvailability = portal === 'v2' ? { ...packet, offline: packet.canStart === true } : packet;
      const decides = state => recentObservation() && (packet.session === 'authenticated' || !Object.values(state.tabs).some(tab => tab.portal === 'v2' && holdsSession(tab)));
      const historyAllowed = state => state.mode === 'auto' && !!state.accountScope && packet.session === 'authenticated' && packet.call !== 'connected' && !Object.values(state.tabs).some(tab => tab.active);
      return transact(async state => ({ ok: true, ...(decides(state) ? prepareFirst(state, sender.tab.id, forAvailability, await otherBusy(state, portal === 'v2')) : { prepare: false, stopCalls: false }), historyEnabled: historyAllowed(state) }));
    }
    if (packet?.kind === 'portal-history') {
      if (sender.frameId !== 0 || !sender.tab || !Number.isInteger(sender.tab.id) || sender.tab.id < 0) return null;
      try { if (![PORTAL_ORIGIN, PORTAL_V2_ORIGIN].includes(new URL(sender.url).origin)) return null; } catch { return null; }
      if (!Number.isSafeInteger(packet.count) || packet.count < 0 || packet.count > 1000000 ||
          !Number.isSafeInteger(packet.invalid) || packet.invalid < 0 || packet.invalid > 1000000 ||
          !Array.isArray(packet.records) || packet.records.length > 100) return null;
      const result = await transact(state => {
        const tab = state.tabs[sender.tab.id];
        if (!tab || tab.documentId !== packet.documentId || tab.session !== 'authenticated' || tab.blockedDocument === packet.documentId) return { ok: false, reason: 'session-not-confirmed' };
        state.history = { count: packet.count, invalid: packet.invalid, at: new Date(now()).toISOString(), coverage: packet.coverage === 'range' ? 'range' : 'page' };
        if (state.mode !== 'auto' || !state.accountScope || tab.call === 'connected' || Object.values(state.tabs).some(tab => tab.active)) return { ok: true };
        const records = packet.records.map(record => validatePortalRecord(record, now()));
        if (records.some(record => !record)) return { ok: false, reason: 'invalid-record' };
        state.historySeen = (state.historySeen || []).filter(item => now() - item.at < 86400000).slice(-2000);
        const freshRecords = records.filter(record => {
          const key = portalRecordKey(record), signature = JSON.stringify(record);
          return !state.historySeen.some(item => item.key === key && item.signature === signature) &&
            !state.queue.some(item => item.event.type === 'history-records' && item.event.records.some(row => portalRecordKey(row) === key && JSON.stringify(row) === signature));
        });
        if (freshRecords.length) record(state, 'history', new Date(now()).toISOString(), { version: 1, id: randomId(), type: 'history-records', at: new Date(now()).toISOString(), records: freshRecords });
        return { ok: true };
      });
      await flush(); return result;
    }
    if (packet?.kind === 'tracker-status') {
      if (!topFrame(sender) || (!Number.isInteger(sender.tab?.id) && !viaOwnPage(sender)) || !accountScopeValid(packet.accountScope)) return null;
      if (!trackerSender(sender.url)) return null;
      return transact(state => state.accountScope === packet.accountScope ? automationStatus(state) : null);
    }
    if (packet?.kind === 'tracker-coordination') {
      // Cuando no hay permiso se responde el motivo (solo para el cuadro de diagnostico).
      const refuse = why => ({ owner: null, enabled: false, why });
      if (!topFrame(sender)) return refuse(`frame:${String(sender.frameId)}/${sender.tab ? 'tab' : 'sin-tab'}/${ownPageUrl(sender) ? 'propia' : 'ajena'}`);
      if (!Number.isInteger(sender.tab?.id) && !viaOwnPage(sender)) return refuse('sender');
      if (!accountScopeValid(packet.accountScope)) return refuse('scope-bad');
      if (!trackerSender(sender.url)) return refuse('origin');
      return transact(state => {
        if (state.accountScope !== packet.accountScope) return refuse(state.accountScope ? 'scope-mismatch' : 'worker-unpaired');
        if (!state.coordinationOwner) state.coordinationOwner = crypto.randomUUID();
        return { owner: state.coordinationOwner, enabled: state.mode === 'auto' && state.preparation.devicePassive !== true && !state.preparation.availabilityPaused };
      });
    }
    if (packet?.kind === 'tracker-ready') {
      if (!topFrame(sender) || (!sender.tab && !viaOwnPage(sender)) || !accountScopeValid(packet.accountScope)) return null;
      if (!trackerSender(sender.url)) return null;
      const targets = await trackers();
      await transact(state => {
        if (!state.accountScope && targets.length > 1) state.attention = 'multiple-trackers';
        if (!state.accountScope && !state.queue.length && targets.length === 1 && targets[0].accountScope === packet.accountScope && targets[0].tabId === (sender.tab ? sender.tab.id : EXT_PAGE)) {
          state.accountScope = targets[0].accountScope;
          state.mode = state.recordingPreference === false ? 'observe' : 'auto';
          state.preparation.enabled = state.firstCallPreference !== false;
          state.tabs = {}; state.session = null; state.attention = null; state.history = null; state.historySeen = [];
        }
        const matched = targets.filter(target => target.accountScope === state.accountScope);
        if (matched.length === 1 && packet.accountScope === state.accountScope) { updatePlan(state, matched[0].plan); state.preparation.reinforcement = matched[0].reinforcement; }
        else if (matched.length > 1) { updatePlan(state, null); state.preparation.reinforcement = null; state.attention = 'multiple-trackers'; }
      });
      await flush(); return { ok: true };
    }
    // Los controles de la extension viven en la app dentro de la extension (panel.html, ?popup=1 incluido).
    const controlPage = (() => { const base = api.runtime.getURL('panel.html'), url = String(sender.url || ''); return url === base || url.startsWith(base + '?') || url.startsWith(base + '#'); })();
    if (!controlPage) return null;
    if (packet?.kind === 'worker-session-signin') {
      const scope = await transact(state => state.accountScope);
      const signed = await workerSession.signIn(scope);
      await checkWorkerSessionBadge().catch(() => {});
      return signed;
    }
    if (packet?.kind === 'worker-session-signout') { await workerLease.clear(); await workerData.clear(); const out = await workerSession.signOut(); await checkWorkerSessionBadge().catch(() => {}); return out; }
    if (packet?.kind === 'shift-on-entry') {
      if (typeof packet.enabled !== 'boolean') return { ok: false, reason: 'invalid-mode' };
      return transact(state => {
        if (!state.accountScope) return { ok: false, reason: 'account-needed' };
        state.shiftOnEntryPreference = packet.enabled;
        return { ok: true };
      });
    }
    if (packet?.kind === 'shift-on-exit') {
      if (typeof packet.enabled !== 'boolean') return { ok: false, reason: 'invalid-mode' };
      return transact(state => {
        if (!state.accountScope) return { ok: false, reason: 'account-needed' };
        state.shiftOnExitPreference = packet.enabled;
        return { ok: true };
      });
    }
    if (packet?.kind === 'device-passive') {
      if (typeof packet.enabled !== 'boolean') return { ok: false, reason: 'invalid-mode' };
      return transact(async state => {
        await api.storage.local.set({ 'automation-device-passive': packet.enabled });
        state.preparation.devicePassive = packet.enabled;
        acceptedLease = null; leaseDeadline = 0;
        state.queue = state.queue.filter(item => item.event.type !== 'pause-end');
        if (state.preparation.pendingPause) state.preparation.pendingPause.requestId = null;
        return { ok: true };
      });
    }
    if (packet?.kind === 'pause-availability') {
      if (typeof packet.paused !== 'boolean') return { ok: false, reason: 'invalid-mode' };
      return transact(state => {
        if (!state.accountScope) return { ok: false, reason: 'account-needed' };
        setAvailabilityPaused(state, packet.paused);
        return { ok: true };
      });
    }
    if (packet?.kind === 'fetch-propio-history') {
      const d = new Date(now()), today = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
      const range = validateFetchRange(packet.from, packet.to, today);
      if (!range.ok) return { ok: false, reason: range.reason };
      const gate = await transact(state => !state.accountScope ? 'account-needed' : Object.values(state.tabs).some(tab => tab.active) ? 'active-portal-call' : '');
      if (gate) return { ok: false, reason: gate };
      // Solo un portal admite sesión a la vez: el que no tenga historial a la vista contesta «no-history» y se sigue.
      const tabs = (await api.tabs.query({ url: [`${PORTAL_ORIGIN}/*`, `${PORTAL_V2_ORIGIN}/*`] })).filter(tab => Number.isInteger(tab.id) && !tab.discarded);
      if (!tabs.length) return { ok: false, reason: 'no-portal' };
      tabs.sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
      let answer = null;
      for (const tab of tabs) {
        let timer;
        try {
          answer = await Promise.race([api.tabs.sendMessage(tab.id, { kind: 'collect-history', from: packet.from, to: packet.to }, { frameId: 0 }),
            new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), 3600000); })]);
        } catch { answer = null; } finally { clearTimeout(timer); }
        if (answer?.ok || (answer?.reason && answer.reason !== 'no-history')) break;
      }
      if (!answer?.ok) return { ok: false, reason: answer?.reason || 'no-history' };
      if (!Array.isArray(answer.records)) return { ok: false, reason: 'scan-failed' };
      const valid = answer.records.map(record => validatePortalRecord(record, now()));
      const { inside, outside } = splitRecordsByRange(valid.filter(Boolean), packet.from, packet.to);
      return { ok: true, records: inside, outside, invalid: valid.filter(record => !record).length + (Number(answer.invalid) || 0), total: Number(answer.total) || 0,
        shown: Array.isArray(answer.shown) ? answer.shown.slice(0, 2).map(text => String(text).slice(0, 40)) : [] };
    }
    if (packet?.kind === 'status') {
      const state = await transact(state => ({ ...state }));
      const portals = Object.values(state.tabs).filter(tab => now() - Date.parse(tab.seenAt) < 15000);
      const authenticated = portals.filter(tab => tab.session === 'authenticated' && tab.blockedDocument !== tab.documentId);
      const call = ['connected', 'incoming', 'idle'].find(kind => authenticated.some(tab => tab.call === kind)) || 'unknown';
      const classic = portals.filter(tab => tab.portal !== 'v2');
      const layout = classic.length === 1 && classic[0].layout && now() >= Date.parse(classic[0].layout.reportedAt) && now() - Date.parse(classic[0].layout.reportedAt) < 15000 ? classic[0].layout : null;
      const workerSessionState = await workerSession.status(state.accountScope);
      return { workerSession: workerSessionState, workerLease: await workerLease.status(), workerData: await workerData.status(), workerPlan: workerPlanStatus(), mode: state.mode, shiftOnEntry: state.shiftOnEntryPreference !== false, shiftOnExit: state.shiftOnExitPreference !== false, paired: !!state.accountScope, active: Object.values(state.tabs).some(tab => tab.active), completed: state.completed, history: state.history || null, layout, preparation: state.preparation, automationStatus: automationStatus(state), queued: state.queue.length, queueSummary: pendingQueueSummary(state.queue, now()), queueItems: state.queue.slice(0, 50).map(item => ({ type: item.event.type, at: item.event.at })), last: state.last, attention: state.attention, call, portalVersion: await signedInPortal(state), portal: authenticated.length ? 'authenticated' : portals.some(tab => tab.session === 'logged-out') ? 'logged-out' : 'unknown', diagnostic: state.diagnostic || { requests: 0, recognized: 0, last: [] } };
    }
    if (packet?.kind === 'pair') {
      const targets = await trackers();
      if (targets.length !== 1) return { ok: false, reason: targets.length ? 'multiple-trackers' : 'tracker-closed' };
      return transact(state => {
        if (state.accountScope === targets[0].accountScope) { updatePlan(state, targets[0].plan); state.preparation.reinforcement = targets[0].reinforcement; return { ok: true }; }
        if (state.queue.length && state.accountScope !== targets[0].accountScope) return { ok: false, reason: 'pending-account' };
        if (state.mode === 'auto' && Object.values(state.tabs).some(tab => tab.active)) return { ok: false, reason: 'active-portal-call' };
        state.accountScope = targets[0].accountScope; state.mode = 'observe'; state.tabs = {}; state.session = null; state.attention = null; state.history = null; state.historySeen = [];
        state.preparation = { ...fresh().preparation, plan: targets[0].plan, reinforcement: targets[0].reinforcement };
        return { ok: true };
      });
    }
    if (packet?.kind === 'mode') {
      const result = await transact(state => {
        if (!['observe', 'auto'].includes(packet.mode)) return { ok: false, reason: 'invalid-mode' };
        if (packet.mode === 'auto' && !state.accountScope) return { ok: false, reason: 'account-needed' };
        if (packet.mode === 'observe' && state.mode === 'auto' && Object.values(state.tabs).some(tab => tab.active)) return { ok: false, reason: 'active-portal-call' };
        if (state.mode !== packet.mode) { state.tabs = {}; state.session = null; }
        state.mode = packet.mode; state.recordingPreference = packet.mode === 'auto';
        return { ok: true };
      });
      await flush(); return result;
    }
    if (packet?.kind === 'spacing') {
      if (typeof packet.enabled !== 'boolean' || !Number.isInteger(packet.minutes) || packet.minutes < 1 || packet.minutes > 60) return { ok: false, reason: 'invalid-spacing' };
      return transact(state => {
        if (!state.accountScope) return { ok: false, reason: 'account-needed' };
        state.preparation.spacing.enabled = packet.enabled; state.preparation.spacing.minutes = packet.minutes;
        return { ok: true };
      });
    }
    if (packet?.kind === 'reinforcement') {
      const value = validateBridgeReinforcement(packet);
      if (!value) return { ok: false, reason: 'invalid-reinforcement' };
      const scope = await transact(state => state.accountScope);
      if (!scope) return { ok: false, reason: 'account-needed' };
      const matched = (await trackers()).filter(target => target.accountScope === scope);
      if (matched.length !== 1) return { ok: false, reason: matched.length > 1 ? 'multiple-trackers' : 'tracker-closed' };
      let ack;
      try { ack = await sendToTab(matched[0].tabId, { kind: 'deliver-settings', accountScope: scope, reinforcement: value }); }
      catch { ack = { status: 'blocked', reason: 'tracker-closed' }; }
      if (ack?.status !== 'ok') return { ok: false, reason: ack?.reason || 'tracker-closed' };
      return transact(state => {
        if (state.accountScope !== scope) return { ok: false, reason: 'account-needed' };
        state.preparation.reinforcement = value;
        return { ok: true };
      });
    }
    if (packet?.kind === 'prepare-first') {
      if (typeof packet.enabled !== 'boolean') return { ok: false, reason: 'invalid-mode' };
      const targets = await trackers();
      return transact(state => {
        if (!state.accountScope) return { ok: false, reason: 'account-needed' };
        state.preparation.enabled = packet.enabled; state.firstCallPreference = packet.enabled;
        const matched = targets.filter(target => target.accountScope === state.accountScope);
        if (matched.length === 1) updatePlan(state, matched[0].plan);
        else if (matched.length > 1) updatePlan(state, null);
        return { ok: true };
      });
    }
    if (packet?.kind === 'resume-options') {
      if (typeof packet.break !== 'boolean' || typeof packet.lunch !== 'boolean' || !['manual','timed'].includes(packet.mode)) return { ok: false, reason: 'invalid-mode' };
      const targets = await trackers();
      return transact(state => {
        if (!state.accountScope) return { ok: false, reason: 'account-needed' };
        state.preparation.resume = { break: packet.break, lunch: packet.lunch, mode: packet.mode };
        state.queue = state.queue.filter(item => item.event.type !== 'pause-end' || (packet.mode === 'timed' && packet[item.event.pauseType]));
        if (state.preparation.pendingPause?.requestId && !state.queue.some(item => item.event.id === state.preparation.pendingPause.requestId)) state.preparation.pendingPause.requestId = null;
        const matched = targets.filter(target => target.accountScope === state.accountScope);
        updatePlan(state, matched.length === 1 ? matched[0].plan : null, matched.length === 0);
        return { ok: true };
      });
    }
    if (packet?.kind === 'open-tracker') {
      const existing = (await api.tabs.query({ url: `${TRACKER_ORIGIN}/*` }))[0];
      if (existing && api.tabs.update) {
        await api.tabs.update(existing.id, { active: true });
        if (api.windows?.update && existing.windowId != null) await api.windows.update(existing.windowId, { focused: true });
      } else await api.tabs.create({ url: `${TRACKER_ORIGIN}/` });
      return { ok: true };
    }
    if (packet?.kind === 'refresh-tracker') {
      const targets = await trackers();
      return transact(async state => {
        if (Object.values(state.tabs).some(tab => tab.active || ['connected','incoming'].includes(tab.call))) return { ok: false, reason: 'active-portal-call' };
        const matched = targets.filter(target => target.accountScope === state.accountScope);
        if (matched.length !== 1) return { ok: false, reason: matched.length > 1 ? 'multiple-trackers' : 'tracker-closed' };
        await api.tabs.reload(matched[0].tabId);
        return { ok: true };
      });
    }
    if (packet?.kind === 'clear-reviewed') return transact(state => {
      if (Object.values(state.tabs).some(tab => tab.active || ['connected','incoming'].includes(tab.call))) return { ok: false, reason: 'active-portal-call' };
      state.mode = 'observe'; state.recordingPreference = false; state.queue = []; state.tabs = {}; state.session = null; state.attention = null; return { ok: true };
    });
    return null;
  }
  function install() {
    api.webNavigation.onCommitted.addListener(details => { navigationCommitted(details).catch(() => {}); },
      { url: [{ schemes: ['https'], hostEquals: 'propio.com' }, { schemes: ['https'], hostEquals: 'www.propio.com' }] });
    api.webRequest.onBeforeRequest.addListener(beforeRequest, { urls: URLS }, ['requestBody']);
    api.webRequest.onCompleted.addListener(details => { completed(details).catch(() => {}); }, { urls: URLS });
    api.webRequest.onErrorOccurred.addListener(details => { completed({ ...details, statusCode: 0 }).catch(() => {}); }, { urls: URLS });
    api.runtime.onMessage.addListener((packet, sender, respond) => {
      message(packet, sender).then(respond, () => respond({ ok: false, reason: 'storage' })); return true;
    });
    api.alarms.create('retry-bridge', { periodInMinutes: 0.5 });
    api.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'retry-bridge') { renewWorkerLease().catch(() => {}); refreshWorkerData().catch(() => {}); ensureWorkerPlan(true).catch(() => {}); checkWorkerSessionBadge().catch(() => {}); heartbeat().then(beat => beat || flush()).catch(() => {}); } });
    api.runtime.onStartup?.addListener(() => { renewWorkerLease().catch(() => {}); refreshWorkerData().catch(() => {}); ensureWorkerPlan(true).catch(() => {}); checkWorkerSessionBadge().catch(() => {}); heartbeat().catch(() => {}); });
    renewWorkerLease().catch(() => {});
    refreshWorkerData().catch(() => {});
    heartbeat().catch(() => {});
    api.tabs.onRemoved.addListener(tabId => { tabRemoved(tabId).catch(() => {}); });
  }
  return { install, beforeRequest, completed, message, navigationCommitted, flush, refreshBackground, tabRemoved, heartbeat, renewWorkerLease, refreshWorkerData, ensureWorkerPlan, checkWorkerSessionBadge, workerPlanStatus, workerDataSnapshot: () => workerData.snapshot() };
}
