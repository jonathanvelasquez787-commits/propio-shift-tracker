function numericPay(value) {
  const n = Number(String(value ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

// choice vacío = sin cambios; 'auto' = lo que digan las ventanas; 'none' o un nivel = puesto a mano.
export function withHigherRateChoice(call, choice, amountFor) {
  const current = call.frozenHigherRateBonus;
  if (!choice || (choice === 'auto' && !current?.manual)) return call;
  const previous = current?.manual ? current.previous : current;
  const next = { ...call };
  if (choice !== 'auto') next.frozenHigherRateBonus = { tier: choice, amount: amountFor(choice, call), windowId: '', manual: true, ...(previous ? { previous } : {}) };
  else if (previous) next.frozenHigherRateBonus = previous;
  else delete next.frozenHigherRateBonus;
  return next;
}

export function unfinishedCallIntervals({ activeCall, pendingLiveCallBackup } = {}, now = Date.now()) {
  const intervals = [];
  if (activeCall?.startedAt) intervals.push({ startISO: activeCall.startedAt, endISO: new Date(now).toISOString() });
  if (pendingLiveCallBackup) intervals.push({ startISO: pendingLiveCallBackup.startedAtISO || pendingLiveCallBackup.candidate?.startISO,
    endISO: pendingLiveCallBackup.endedAtISO || pendingLiveCallBackup.candidate?.endISO });
  return intervals.filter(interval => Number.isFinite(Date.parse(interval.startISO)) && Number.isFinite(Date.parse(interval.endISO))
    && Date.parse(interval.endISO) >= Date.parse(interval.startISO));
}

export function observedCallRecord(call) {
  if (call?.records?.tool) return { ...call.records.tool };
  if (call?.source !== 'live') return null;
  const start = Date.parse(call.startISO), end = Date.parse(call.endISO);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { id: call.id, startISO: call.startISO, endISO: call.endISO, durationMs: end - start,
    pay: numericPay(call.pay), detectedBy: call.propioBridge ? 'extension' : 'tool',
    ...(call.propioBridge?.callId ? { callId: call.propioBridge.callId } : {}),
    ...(call.propioBridge?.endedBy ? { endedBy: call.propioBridge.endedBy } : {}) };
}

// Llamada traída del CSV de Mochi. Desde 3.9.2 lleva importOrigin:'mochi'; las que se importaron con 3.9.1 no lo traen
// y se reconocen por venir importadas sin Customer ID (Propio siempre trae uno).
export function isMochiCall(call) {
  if (call?.source !== 'import') return false;
  if (call.importOrigin !== undefined) return call.importOrigin === 'mochi';
  return !String(call.customerId ?? '').trim();
}

export function reportedCallRecord(call) {
  if (call?.records?.propio) return { ...call.records.propio };
  if (call?.source !== 'import') return null;
  return { startISO: call.startISO, endISO: call.endISO, durationMin: Number(call.durationMin),
    pay: numericPay(call.pay), customerId: call.customerId, receivedAt: call.officialCorrection?.at || call.importedAt || null };
}

// El servidor rechaza una llamada de más de 65,536 bytes (calls_payload_size): solo si el historial
// de versiones estorbara a ese límite de seguridad se sueltan las más viejas; con uso normal nunca ocurre.
const CALL_PAYLOAD_SAFE_CHARS = 60000;

export function preserveCallRecords(incoming, previous, at) {
  const tool = observedCallRecord(previous), prior = reportedCallRecord(previous);
  const propio = { startISO: incoming.startISO, endISO: incoming.endISO, durationMin: Number(incoming.durationMin),
    pay: numericPay(incoming.pay), customerId: incoming.customerId, receivedAt: at };
  const old = previous?.records?.changes || [];
  const changed = prior && ['startISO', 'endISO', 'durationMin', 'pay'].some(key => prior[key] !== propio[key]);
  const changes = [...old, ...(changed ? [prior] : [])];
  const result = { ...incoming, records: { ...(tool ? { tool } : {}), propio, ...(changed || old.length ? { changes } : {}) } };
  while (changes.length && JSON.stringify(result).length > CALL_PAYLOAD_SAFE_CHARS) changes.shift();
  return result;
}

export function compareCallRecords(call) {
  const tool = observedCallRecord(call), propio = reportedCallRecord(call);
  return { tool, propio,
    differenceMs: tool && propio ? Date.parse(tool.endISO) - Date.parse(propio.endISO) : null,
    payDifference: tool && propio ? Number((tool.pay - propio.pay).toFixed(2)) : null };
}

export function acwCallRecord(calls, startedAt) {
  const time = Date.parse(startedAt);
  return calls.find(call => Date.parse(call.endISO || call.records?.propio?.endISO) === time) || null;
}

// El reloj de cada segundo pregunta por la fecha de fin de TODAS las llamadas: cada texto se interpreta una vez y se
// recuerda. La clave es el texto, así que una llamada corregida (otro texto) se lee sola de nuevo.
const parsedTimes = new Map();
export function parsedTimeMs(value) {
  let ms = parsedTimes.get(value);
  if (ms === undefined) {
    if (parsedTimes.size >= 500000) parsedTimes.clear();
    parsedTimes.set(value, ms = Date.parse(value));
  }
  return ms;
}

export function latestCompletedCall(calls, nowMs = Date.now()) {
  let latest = null, latestEnd = -Infinity;
  for (const call of calls) {
    const end = parsedTimeMs(call.records?.tool?.endISO || call.endISO);
    if (Number.isFinite(end) && end <= nowMs && end > latestEnd) { latest = call; latestEnd = end; }
  }
  return latest;
}

export function callElapsedMs(call) {
  return call?.source === 'live' && Number.isFinite(Date.parse(call.startISO)) && Number.isFinite(Date.parse(call.endISO))
    ? Math.max(0, Date.parse(call.endISO) - Date.parse(call.startISO)) : Math.max(0, Number(call?.durationMin) || 0) * 60000;
}
