import json, subprocess, sys, time, socket, base64, os
from playwright.sync_api import sync_playwright

SEED_JS = r"""
async (cfg) => {
  const t0 = performance.now();
  const YEARS = cfg.years, PER_DAY = cfg.perDay;
  const DAYS = Math.round(312 * YEARS);
  const OFF = 6 * 3600 * 1000; // Honduras UTC-6
  const pad = n => String(n).padStart(2, '0');
  let dLocal = Math.floor((Date.now() - OFF) / 86400000) * 86400000 - 86400000; // ayer, medianoche local
  const days = [];
  while (days.length < DAYS) {
    if (new Date(dLocal).getUTCDay() !== 0) days.push(dLocal);
    dLocal -= 86400000;
  }
  days.reverse(); // ascendente: la mas vieja primero
  const dayKey = d => { const x = new Date(d); return pad(x.getUTCMonth()+1) + '/' + pad(x.getUTCDate()) + '/' + x.getUTCFullYear(); };
  const hm = m => { const h24 = Math.floor(m/60), mi = m % 60; return ((h24 % 12) || 12) + ':' + pad(mi) + ' ' + (h24 >= 12 ? 'PM' : 'AM'); };
  const utc = (d, m) => d + m * 60000 + OFF;
  const iso = ms => new Date(ms).toISOString();

  const open = (name, stores) => new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => { for (const s of stores) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const done = tx => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

  // (1) llamadas
  const db1 = await open('propio-calls-v1', ['calls', 'meta']);
  const tx1 = db1.transaction(['calls', 'meta'], 'readwrite');
  const cs = tx1.objectStore('calls');
  let o = 0;
  for (let i = 0; i < days.length; i++) {
    const d = days[i], key = dayKey(d);
    for (let k = 0; k < PER_DAY; k++) {
      const m = 420 + 14 * k;
      const call = { id: 'c' + i + '_' + k, customerId: '', startISO: iso(utc(d, m)), endISO: iso(utc(d, m + 12)),
        callDate: key, callStart: hm(m), durationMin: 12, pay: '0.60', billable: 'Yes', dropped: 'No',
        countsAsProductive: true, source: 'import', importOrigin: 'mochi', importedAt: null };
      cs.put({ id: call.id, o: o++, json: JSON.stringify(call) });
    }
  }
  tx1.objectStore('meta').put({ id: 'state', rev: 'seed', n: o });
  await done(tx1); db1.close();

  // (2) turnos y pausas por mes
  const months = {};
  const bucket = ms => { const k = iso(ms).slice(0, 7); return months[k] || (months[k] = { month: k, events: [], pauseHistory: [] }); };
  let ev = 0;
  for (let i = 0; i < days.length; i++) {
    const d = days[i], key = dayKey(d);
    const mk = (m, type, title, meta) => { const ms = utc(d, m); const e = { id: 'e' + (ev++), ts: iso(ms), type, title, detail: '', meta, shiftDayKey: key }; bucket(ms).events.push(e); return e; };
    mk(420, 'shift', 'Turno iniciado', 'extension');
    for (const [a, b, type, name] of [[570, 585, 'break', 'Break'], [750, 780, 'lunch', 'Lunch'], [870, 885, 'break', 'Break']]) {
      const s = mk(a, type, name + ' iniciado', 'manual');
      mk(b, type, name + ' terminado', 'manual');
      bucket(utc(d, a)).pauseHistory.push({ id: 'p' + s.id, type, startedAt: iso(utc(d, a)), endedAt: iso(utc(d, b)), shiftDayKey: key, startEventId: s.id });
    }
    mk(420 + 540, 'shift', 'Turno terminado', 'extension');
  }
  const ids = Object.keys(months).sort();
  const db2 = await open('propio-events-v1', ['months', 'meta']);
  const tx2 = db2.transaction(['months', 'meta'], 'readwrite');
  for (const id of ids) {
    const mo = months[id];
    mo.events.sort((a, b) => (a.ts < b.ts ? 1 : -1));            // nuevo -> viejo
    mo.pauseHistory.sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1)); // viejo -> nuevo
    tx2.objectStore('months').put({ id, json: JSON.stringify({ month: id, events: mo.events, pauseHistory: mo.pauseHistory }) });
  }
  tx2.objectStore('meta').put({ id: 'state', rev: 'seed', n: ids.length });
  await done(tx2); db2.close();

  // (3) localStorage
  const b64 = s => btoa(unescape(encodeURIComponent(s))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const jwt = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })) + '.' + b64(JSON.stringify({ sub: 'u1', aud: 'authenticated', role: 'authenticated', exp: 4102444800, email: 'seed@example.com' })) + '.sig';
  localStorage.setItem('sb-ccqlvcrsoluxoymuhxnl-auth-token', JSON.stringify({ access_token: jwt, refresh_token: 'r', expires_at: 4102444800, token_type: 'bearer', user: { id: 'u1', aud: 'authenticated', email: 'seed@example.com' } }));
  localStorage.setItem('propio_shift_tracker_calls_es_v4', JSON.stringify({ idb: 1, rev: 'seed', n: o }));
  localStorage.setItem('propio_shift_tracker_state_es_v4', JSON.stringify({ shiftStartedAt: null, shiftEndedAt: null, dayNotes: {}, eventStore: { idb: 1, rev: 'seed', n: ids.length } }));
  localStorage.setItem('propio_shift_tracker_settings_es_v1', JSON.stringify({ onboarded: true, language: 'es', theme: 'light', palette: 'original' }));
  return { calls: o, days: days.length, events: ev, months: ids.length, ms: Math.round(performance.now() - t0) };
}
"""

def free_port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p

class Server:
    def __init__(self, directory):
        self.port = free_port()
        self.p = subprocess.Popen([sys.executable, '-m', 'http.server', str(self.port), '--bind', '127.0.0.1', '--directory', directory],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.8)
        self.base = f'http://127.0.0.1:{self.port}'
    def close(self):
        self.p.terminate()
        try: self.p.wait(5)
        except Exception: self.p.kill()

def fake_cloud(route):
    h = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
    if route.request.method == 'OPTIONS':
        route.fulfill(status=204, headers=h)
    else:
        route.fulfill(status=200, headers={**h, 'content-type': 'application/json'}, body='[]')

def new_context(browser):
    ctx = browser.new_context(viewport={'width': 665, 'height': 821}, timezone_id='America/Tegucigalpa', locale='es-HN')
    ctx.route('**/*.supabase.co/**', fake_cloud)
    return ctx

def seed(ctx, base, years=10, per_day=24):
    pg = ctx.new_page()
    pg.goto(base + '/zz-seed')
    r = pg.evaluate(SEED_JS, {'years': years, 'perDay': per_day})
    pg.close()
    return r

TIMING_INIT = r"""
(() => {
  if (!location.pathname.endsWith('app.html')) return;
  const T = window.__t = { longtasks: [], ready: null, profStart: null };
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) T.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  const chk = () => { if (document.body && document.body.classList.contains('app-ready')) { if (T.ready === null) T.ready = performance.now(); return true; } return false; };
  const mo = new MutationObserver(() => { if (chk()) mo.disconnect(); });
  mo.observe(document, { attributes: true, subtree: true, attributeFilter: ['class'], childList: true });
  /*PROFILE*/
})();
"""
