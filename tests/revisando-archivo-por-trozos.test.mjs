import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseMochiCsv, parseMochiCsvSteps } from '../js/mochi-csv.js';

const deps = () => { let id = 0; return {
  toDateFromInputs: (day, time) => { const [m, d, y] = day.split('/').map(Number); const [h, mi] = time.split(/[: ]/).map(Number); return new Date(y, m - 1, d, h % 12 + (/PM/.test(time) ? 12 : 0), mi); },
  callDedupeKey: row => `${row.callDate}|${row.callStart}`, makeLocalId: () => `id${id++}`, maxDurationMin: 600 }; };
const csv = (n) => ['Service Date,Start Time,Quantity,Earnings,Billable,Dropped', ...Array.from({ length: n }, (_, k) => `01/${String(1 + k % 28).padStart(2, '0')}/2026,${1 + Math.floor(k / 28) % 11}:${String(k % 60).padStart(2, '0')} AM,7,$0.35,Yes,No`)].join('\r\n');

test('leer el CSV por trozos cede el control con avance que sube y da el mismo resultado que de una vez', () => {
  const text = csv(20000);
  const steps = []; const run = parseMochiCsvSteps(text, deps());
  let next; while (!(next = run.next()).done) steps.push(next.value);
  assert.ok(steps.length >= 8, 'cede varias veces: la barra puede moverse y la pantalla respirar');
  assert.ok(steps.some(step => step[0] === 0) && steps.some(step => step[0] === 1), 'avisa al leer las líneas y al armar las filas');
  const order = steps.map(([part, done, total]) => { assert.ok(done > 0 && done <= total); return part * 10 + done / total; });
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'el avance nunca retrocede');
  assert.deepEqual(next.value, parseMochiCsv(text, deps()));
});

test('un CSV chico no cede y parseMochiCsv sigue siendo síncrono y con las mismas diagnósticas', () => {
  const text = csv(50) + '\r\n01/05/2026,99:00 PM,5,1,Yes,No\r\n';
  const run = parseMochiCsvSteps(text, deps());
  assert.equal(run.next().done, true);
  const res = parseMochiCsv(text, deps());
  assert.equal(res.rows.length, 50);
  assert.deepEqual(res.diagnostics.map(item => item.reason), ['date-time']);
  assert.deepEqual(parseMochiCsv('a,b\n1,2', deps()).missing.length, 6);
});

test('la app pasa por la lectura por trozos y la pantalla la maneja con tiempo y Cancelar', () => {
  assert.match(fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8'), /parse: text => parseMochiCsvSteps\(/);
  const screen = fs.readFileSync(new URL('../js/mochi-import.js', import.meta.url), 'utf8');
  assert.match(screen, /typeof parsed\?\.next === 'function'/);
  assert.match(screen, /!cancelled;\) \{[\s\S]*?await nextFrame\(\)/);
});
