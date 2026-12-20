// Microprueba main vs rama de la suma del bonus de higher rate (74,880 llamadas, 3 y 20 ventanas, UNA suma por TAREA).
// Uso: git worktree add -q --detach /tmp/wt origin/main; cp RAMA/js/locales.generated.js /tmp/wt/js/; ln -sfn RAMA/node_modules /tmp/wt/node_modules
//      node bench_higher_rate.mjs /tmp/wt ; node bench_higher_rate.mjs RAMA     (RAMA = clon con npm run build ya corrido)
const root = process.argv[2];
const ctx = await import(root + '/js/app-context.js');
const { setLanguage } = await import(root + '/js/i18n.js');
const hr = await import(root + '/js/higher-rate.js');
setLanguage('es');
globalThis.document = { getElementById: () => null };
const TIERS = { bronze: { bonusPerMin: .01 }, silver: { bonusPerMin: .02 }, gold: { bonusPerMin: .03 } };
hr.configureHigherRateContext({ HIGHER_RATE_EARLY_GRACE_MIN: 5, HIGHER_RATE_TIERS: TIERS, timeLabel: x => x,
  formatHHMM: x => (typeof x === 'string' && /^\d{1,2}:\d{2}$/.test(x) ? x : '07:00'), toMinutes: x => Number(x.slice(0, 2)) * 60 + Number(x.slice(3)),
  toDateFromInputs: (d, t) => new Date(`${d}T${t}:00`) });
const mk = (nw) => {
  const windows = Array.from({ length: nw }, (_, i) => ({ id: 'w' + i, date: new Date(Date.UTC(2020, 0, 1 + i * 37)).toISOString().slice(0, 10), start: '08:00', end: '10:00', tier: ['bronze', 'silver', 'gold'][i % 3] }));
  const calls = []; let d = Date.UTC(2020, 0, 1);
  for (let k = 0; k < 74880; k++) { const day = Math.floor(k / 24); const iso = new Date(d + day * 86400000 + (7 + (k % 24) * 0.5) * 3600000).toISOString(); calls.push({ id: 'c' + k, startISO: iso, durationMin: 8, callDate: iso.slice(0, 10), pay: '$1.20' }); }
  return { windows, calls };
};
const task = () => new Promise(r => setTimeout(r, 0));
for (const nw of [3, 20]) {
  const { windows, calls } = mk(nw);
  ctx.setAppSettings({ higherRateWindows: windows }); ctx.setAppCalls(calls);
  const times = []; let total = 0;
  for (let i = 0; i < 7; i++) { await task(); const t = performance.now(); total = hr.higherRateBonusForCalls(calls); times.push(performance.now() - t); }
  times.shift(); times.sort((a, b) => a - b);
  console.log(`${nw} ventanas | mediana ${times[2].toFixed(0)} ms (min ${times[0].toFixed(0)}, max ${times[4].toFixed(0)}) | total ${total.toFixed(6)}`);
}
