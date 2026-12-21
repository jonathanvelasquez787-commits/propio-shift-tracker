import fs from 'node:fs';
import { decodeCsvBytes, parseMochiCsv } from '/tmp/repo_ro/js/mochi-csv.js';
const buf = fs.readFileSync('/mnt/user-data/uploads/mochi-call-tracker-11_28_2026.csv');
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const dec = decodeCsvBytes(ab);
const text = typeof dec === 'string' ? dec : dec.text;
const deps = {
  toDateFromInputs: (d, t) => { const [m, dd, y] = d.split('/').map(Number);
    const mt = t.match(/^(\d+):(\d+) (AM|PM)$/); let h = Number(mt[1]) % 12;
    if (mt[3] === 'PM') h += 12; return new Date(y, m - 1, dd, h, Number(mt[2])); },
  callDedupeKey: r => [r.callDate, r.callStart, r.durationMin, r.pay].join('|'),
  makeLocalId: (() => { let n = 0; return () => 'x' + (++n); })(),
  maxDurationMin: 600,
};
const res = parseMochiCsv(text, deps);          // { rows, diagnostics, missing }
const rows = res.rows, diag = res.diagnostics;
const days = [...new Set(rows.map(r => r.callDate))];
console.log(rows.length, diag.length, days.length);
