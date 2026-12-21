// Compara el parseo de main (copia en /tmp/m/mochi-csv-main.mjs: git show origin/main~N:js/mochi-csv.js) contra la rama y mide el tramo más largo sin ceder. Uso: node t_parse.mjs (necesita /tmp/m/c10.csv y /tmp/repo)
import fs from 'fs';
import * as A from '/tmp/m/mochi-csv-main.mjs';
import * as B from '/tmp/repo/js/mochi-csv.js';
const text = A.decodeCsvBytes(fs.readFileSync('/tmp/m/c10.csv'));
const mk = () => { let id = 0; return {
  toDateFromInputs: (d, s) => { const [m, dd, y] = d.split('/').map(Number); const mm = s.match(/(\d+):(\d+) (AM|PM)/); let h = +mm[1] % 12 + (mm[3] === 'PM' ? 12 : 0); return new Date(y, m - 1, dd, h, +mm[2]); },
  callDedupeKey: r => r.callDate + '|' + r.callStart + '|' + r.durationMin, makeLocalId: () => 'id' + (id++), maxDurationMin: 600 }; };
console.log('igual:', JSON.stringify(A.parseMochiCsv(text, mk())) === JSON.stringify(B.parseMochiCsv(text, mk())));
const it = B.parseMochiCsvSteps(text, mk()); let last = performance.now(), max = 0, n = 0;
for (;;) { const s = it.next(), now = performance.now(); max = Math.max(max, now - last); last = now; if (s.done) { console.log('pasos', n, 'tramo máx', max.toFixed(0), 'ms'); break; } n++; }
