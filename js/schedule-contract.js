// Contrato de horario: desde un día antes, el horario de ese día queda congelado y solo se
// libera escribiendo un mensaje largo. El horario congelado vive en settings.scheduleHistoryByDay
// (dayConfigFor ya le da prioridad); settings.scheduleContracts solo marca qué días tienen contrato.
const DAY_KEY = /^(\d{2})\/(\d{2})\/(\d{4})$/;

export function dayKeyOrder(key) {
  const m = DAY_KEY.exec(String(key || ''));
  return m ? Number(m[3]) * 10000 + Number(m[1]) * 100 + Number(m[2]) : null;
}

export function contractRecords(settings) {
  const records = settings && settings.scheduleContracts;
  return records && typeof records === 'object' && !Array.isArray(records) ? records : {};
}

export function contractFor(settings, dayKey) {
  const record = contractRecords(settings)[dayKey];
  return record && typeof record === 'object' ? record : null;
}

// Un contrato manda desde que se firma hasta el final de su día; después el día queda como historial.
export function contractIsActive(settings, dayKey, todayKey) {
  const day = dayKeyOrder(dayKey), today = dayKeyOrder(todayKey);
  return !!contractFor(settings, dayKey) && day !== null && today !== null && day >= today;
}

export function activeContractDays(settings, todayKey) {
  return Object.keys(contractRecords(settings))
    .filter(key => contractIsActive(settings, key, todayKey))
    .sort((a, b) => dayKeyOrder(a) - dayKeyOrder(b));
}

export function hasActiveContracts(settings, todayKey) {
  return activeContractDays(settings, todayKey).length > 0;
}

// Se firma con un día de anticipación: hoy y los días pasados no se pueden firmar.
export function canSignDay(settings, dayKey, todayKey) {
  const day = dayKeyOrder(dayKey), today = dayKeyOrder(todayKey);
  return day !== null && today !== null && day > today && !contractFor(settings, dayKey);
}

// entries: [{ dayKey, config }]. Devuelve cuántos días quedaron firmados.
export function signContractDays(settings, entries, todayKey, signedAtIso) {
  let signed = 0;
  (entries || []).forEach(entry => {
    if (!entry || !entry.config || !canSignDay(settings, entry.dayKey, todayKey)) return;
    if (!settings.scheduleContracts || typeof settings.scheduleContracts !== 'object' || Array.isArray(settings.scheduleContracts)) settings.scheduleContracts = {};
    if (!settings.scheduleHistoryByDay || typeof settings.scheduleHistoryByDay !== 'object') settings.scheduleHistoryByDay = {};
    settings.scheduleContracts[entry.dayKey] = { signedAt: signedAtIso };
    settings.scheduleHistoryByDay[entry.dayKey] = JSON.parse(JSON.stringify(entry.config));
    signed += 1;
  });
  return signed;
}

// Romper libera solo ese día: vuelve a seguir la plantilla o la semana personalizada.
export function breakContractDay(settings, dayKey, todayKey) {
  if (!contractIsActive(settings, dayKey, todayKey)) return false;
  delete settings.scheduleContracts[dayKey];
  if (settings.scheduleHistoryByDay && typeof settings.scheduleHistoryByDay === 'object') delete settings.scheduleHistoryByDay[dayKey];
  return true;
}

// Mayúsculas y espacios repetidos no cuentan; las letras, tildes y signos sí.
function normalizeContractText(value) {
  return String(value || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
}

export function contractTypingProgress(typed, message) {
  const target = normalizeContractText(message).trim();
  const written = normalizeContractText(typed).replace(/^ /, '');
  let matched = 0;
  while (matched < written.length && matched < target.length && written[matched] === target[matched]) matched += 1;
  const wrong = written.slice(matched).trim() !== '';
  return { matched, total: target.length, wrong, exact: !wrong && matched === target.length };
}
