export const FETCH_MAX_DAYS = 31;

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_PATTERN = /^(\d{2})\/(\d{2})\/(\d{4})$/;

function dayNumber(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return Math.round(date.getTime() / 86400000);
}

export function isoDayToUs(value) {
  const match = typeof value === 'string' && value.match(DAY_PATTERN);
  if (!match || dayNumber(Number(match[1]), Number(match[2]), Number(match[3])) === null) return null;
  return `${match[2]}/${match[3]}/${match[1]}`;
}

export function usDayNumber(value) {
  const match = typeof value === 'string' && value.match(US_PATTERN);
  return match ? dayNumber(Number(match[3]), Number(match[1]), Number(match[2])) : null;
}

// Valida el rango MM/DD/YYYY pedido a la extensión. `today` es el día de hoy en la misma forma.
export function validateFetchRange(from, to, today) {
  const start = usDayNumber(from), end = usDayNumber(to), current = usDayNumber(today);
  if (start === null || end === null || start > end) return { ok: false, reason: 'invalid-range' };
  if (current !== null && start > current) return { ok: false, reason: 'future-range' };
  if (end - start + 1 > FETCH_MAX_DAYS) return { ok: false, reason: 'range-too-long' };
  return { ok: true, start, end };
}

export function splitRecordsByRange(records, from, to) {
  const start = usDayNumber(from), end = usDayNumber(to), inside = [];
  let outside = 0;
  for (const record of records) {
    const day = usDayNumber(record.callDate);
    if (day !== null && start !== null && end !== null && day >= start && day <= end) inside.push(record); else outside++;
  }
  return { inside, outside };
}

// Textos que puede mostrar el portal en un campo de fecha para el día `from`/`to` (MM/DD/YYYY).
export function portalDayForms(value) {
  const match = typeof value === 'string' && value.match(US_PATTERN);
  if (!match) return [];
  const [month, day, year] = [Number(match[1]), Number(match[2]), match[3]];
  const long = new Date(Date.UTC(Number(year), month - 1, day)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return [`${month}/${day}/${year}`, `${match[1]}/${match[2]}/${year}`, `${year}-${match[1]}-${match[2]}`, long];
}

// Formas en que se prueba escribir un día; primero la que el portal ya usa en ese campo.
export function portalTypingForms(value, current) {
  const forms = portalDayForms(value);
  if (!forms.length) return [];
  const text = String(current ?? '').trim();
  const first = /^[A-Za-z]+\.?\s+\d{1,2},?\s+\d{4}$/.test(text) ? 3 : /^\d{4}-\d{2}-\d{2}$/.test(text) ? 2 : /^\d{2}\/\d{2}\/\d{4}$/.test(text) ? 1 : /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(text) ? 0 : 3;
  return [first, 3, 0, 1, 2].map(index => forms[index]).filter((form, at, list) => list.indexOf(form) === at);
}

export function portalFieldShows(input, value) {
  return portalDayForms(value).includes(String(input.value).trim());
}
