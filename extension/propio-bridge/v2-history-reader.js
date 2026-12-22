// Historial oficial del Portal V2 («All jobs history»): solo lee la tabla a la vista, sin clics.
// Trae Job Type, Call Date, Call start, Duration y Pay; no trae Customer ID, Billable ni Dropped.
// Las horas vienen en hora central (America/Chicago) y se pasan a la hora de esta PC.
import { validatePortalRecord } from '../../js/propio-history-records.js';

const COLUMNS = 'jobtype,calldate,callstart,duration,pay';
const CENTRAL = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
const text = element => String(element?.textContent || '').replace(/\s+/g, ' ').trim();
const two = number => String(number).padStart(2, '0');

const centralParts = ms => Object.fromEntries(CENTRAL.formatToParts(ms).map(item => [item.type, Number(item.value)]));
export function centralDay(ms) {
  const part = centralParts(ms);
  return `${two(part.month)}/${two(part.day)}/${part.year}`;
}
function centralOffset(ms) {
  const part = centralParts(ms);
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute) - ms;
}

// Solo trabajos de interpretación y de más de 0 minutos (sin Customer ID no se sabe de cuál llamada es un 0).
export const isV2Call = row => /^interpretation$/i.test(row[0]) && !/^0+ ?min$/i.test(row[3]);

export function readV2Row(row, now) {
  const [, date, start, duration, pay] = row;
  const day = date.match(/^(\d{2})\/(\d{2})\/(\d{4})$/), clock = start.match(/^(\d{1,2}):(\d{2}) ?(AM|PM)$/i);
  const minutes = duration.match(/^(\d{1,4}) ?min$/i);
  if (!day || !clock || !minutes || !/^\$[\d,]+\.\d{2}$/.test(pay)) return null;
  const [month, dayOfMonth, year] = day.slice(1).map(Number), hour = Number(clock[1]), minute = Number(clock[2]);
  if (hour < 1 || hour > 12 || minute > 59 || new Date(Date.UTC(year, month - 1, dayOfMonth)).getUTCDate() !== dayOfMonth || month > 12) return null;
  const wall = Date.UTC(year, month - 1, dayOfMonth, hour % 12 + (clock[3].toUpperCase() === 'PM' ? 12 : 0), minute);
  const local = new Date(wall - centralOffset(wall - centralOffset(wall)));
  // «V2» ocupa el lugar del Customer ID. Lo que muestra este historial es lo facturable.
  return validatePortalRecord({ customerId: 'V2', callDate: `${two(local.getMonth() + 1)}/${two(local.getDate())}/${local.getFullYear()}`,
    callStart: `${local.getHours() % 12 || 12}:${two(local.getMinutes())} ${local.getHours() < 12 ? 'AM' : 'PM'}`,
    durationMin: Number(minutes[1]), billable: 'Yes', dropped: 'No', pay }, now);
}

// Las filas a la vista de «All jobs history», como textos; null si la tabla no está.
export function v2HistoryRows(document) {
  for (const table of document.querySelectorAll('table[aria-label="Data table"]')) {
    const names = [...table.querySelectorAll('thead th')].map(cell => text(cell).toLowerCase().replace(/[^a-z]/g, ''));
    if (names.join() !== COLUMNS) continue;
    // Fuera la fila de «No data available yet».
    return [...table.querySelectorAll('tbody tr')].map(row => [...row.children]).filter(cells => cells.length === 5).map(cells => cells.map(text));
  }
  return null;
}

export function readV2History(document, now = Date.now()) {
  const rows = v2HistoryRows(document);
  if (!rows) return null;
  const records = []; let count = 0, invalid = 0;
  for (const row of rows.filter(isV2Call)) {
    count++;
    const record = readV2Row(row, now);
    if (record) records.push(record); else invalid++;
  }
  return { records, count, invalid };
}
