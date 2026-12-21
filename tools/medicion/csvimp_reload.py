# Mide «Pegar Llamadas -> Importar CSV» con más detalle que csvimp.py (solo mide, no cambia la app).
# Extra: huecos entre cuadros de pantalla (rAF), secuencia de textos de la barra, tareas largas con su momento,
# y comprobación de lo guardado (conteos + huella de las llamadas sin campos *At).
# Uso: python3 -I csvimp2.py --public /tmp/pub_main --years 1 --perday 1 --csv /tmp/x.csv --n 0 --commit --wait 240
import sys, json, time, argparse
sys.path.insert(0, '/tmp/m')
import common
common.SEED_JS = common.SEED_JS.replace('420 + 14 * k', '420 + 8 * k').replace('m + 12', 'm + 7').replace('durationMin: 12', 'durationMin: 7')
from common import *

ap = argparse.ArgumentParser()
ap.add_argument('--public', default='/tmp/pub_main'); ap.add_argument('--years', type=float, default=1); ap.add_argument('--perday', type=int, default=1)
ap.add_argument('--csv', default='/tmp/propio_10_anios_60_por_dia.csv')
ap.add_argument('--n', type=int, default=0); ap.add_argument('--which', default='first')
ap.add_argument('--throttle', type=float, default=1); ap.add_argument('--commit', action='store_true')
ap.add_argument('--reload-at', type=float, default=0); ap.add_argument('--shot', default=''); ap.add_argument('--wait', type=int, default=230); ap.add_argument('--hash', action='store_true')
a = ap.parse_args()

src = open(a.csv, encoding='utf-8', newline='').read().split('\r\n')
head, rows = src[0], [r for r in src[1:] if r]
if a.n:
    rows = rows[:a.n] if a.which == 'first' else rows[-a.n:]
path = f'/tmp/csv2_{a.which}_{len(rows)}.csv'
open(path, 'w', encoding='utf-8', newline='').write(head + '\r\n' + '\r\n'.join(rows) + '\r\n')

INSTALL = r"""
() => {
  const L = window.__m = { gaps: [], ui: [] };
  let last = performance.now();
  const loop = () => { const now = performance.now(); const d = now - last; if (d > 250) L.gaps.push([Math.round(last), Math.round(d)]); last = now; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  let prev = '';
  const g = id => { const e = document.getElementById(id); return e ? e.textContent : ''; };
  const snap = () => {
    const s = [g('mochiCheckingPct'), g('mochiCheckingCount'), g('mochiSavingPct'), g('mochiSavingCount'), g('mochiImportBtn')].join(' | ');
    if (s !== prev) { prev = s; L.ui.push([Math.round(performance.now()), s]); }
  };
  const box = document.getElementById('mochiImportBox');
  new MutationObserver(snap).observe(box, { subtree: true, childList: true, characterData: true, attributes: true });
  return performance.now();
}
"""

STATE = r"""
async (doHash) => {
  const open = (name) => new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const RND = /^m[a-z0-9]{7}_[a-z0-9]+$/; const strip = (o) => { if (o && typeof o === 'object') { const imp = o.type === 'import'; for (const k of Object.keys(o)) { if (/At$/.test(k) || k === 'rev' || (imp && (k === 'ts' || k === 'id')) || (k === 'id' && typeof o[k] === 'string' && RND.test(o[k]))) delete o[k]; else strip(o[k]); } } return o; };
  const fnv = (h, s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; };
  const out = {};
  const dbc = await open('propio-calls-v1');
  const tx = dbc.transaction(['months', 'meta'], 'readonly');
  const recs = await req(tx.objectStore('months').getAll());
  const meta = await req(tx.objectStore('meta').get('state'));
  out.callsMonths = recs.length; out.callsMetaN = meta && meta.n;
  let n = 0, h = 2166136261 >>> 0;
  recs.sort((x, y) => (x.id < y.id ? -1 : 1));
  for (const r of recs) { const arr = JSON.parse(r.json); n += arr.length; if (doHash) { h = fnv(h, r.id); h = fnv(h, JSON.stringify(strip(arr))); } }
  out.callsTotal = n; if (doHash) out.callsHash = h.toString(16);
  dbc.close();
  const dbe = await open('propio-events-v1');
  const tx2 = dbe.transaction(['months'], 'readonly');
  const ev = await req(tx2.objectStore('months').getAll());
  ev.sort((x, y) => (x.id < y.id ? -1 : 1));
  out.eventMonths = ev.length; let evs = 0, h2 = 2166136261 >>> 0;
  for (const r of ev) { const o = JSON.parse(r.json); evs += (o.events || []).length; if (doHash) { h2 = fnv(h2, r.id); h2 = fnv(h2, JSON.stringify(strip(o))); } }
  out.events = evs; if (doHash) out.eventsHash = h2.toString(16);
  dbe.close();
  const ls = {};
  for (const k of Object.keys(localStorage)) if (k.startsWith('propio_shift_tracker_state')) { ls[k] = localStorage.getItem(k).length; if (doHash) ls[k + '#'] = fnv(2166136261 >>> 0, JSON.stringify(strip(JSON.parse(localStorage.getItem(k))))).toString(16); }
  out.stateLen = ls;
  return out;
}
"""


GAME = r"""
() => {
  const find = (o, d) => { if (!o || typeof o !== 'object' || d > 3) return null; if (o.game && o.game.ledger) return o.game; for (const k of Object.keys(o)) { const r = find(o[k], d + 1); if (r) return r; } return null; };
  const out = {};
  for (const k of Object.keys(localStorage)) if (k.startsWith('propio_shift_tracker_state')) {
    let o; try { o = JSON.parse(localStorage.getItem(k)); } catch (e) { continue; }
    const g = find(o, 0); if (!g) continue;
    const keys = Object.keys(g.ledger);
    out[k] = { ledgerN: keys.length, ledgerKeys: keys.slice(0, 40), reflections: (() => { const r = g.reinforcement && g.reinforcement.reflections; return Array.isArray(r) ? r.length : Object.keys(r || {}).length; })(), recoveries: (() => { const r = g.reinforcement && g.reinforcement.recoveries; return Array.isArray(r) ? r.length : Object.keys(r || {}).length; })(), reinfKeys: Object.keys(g.reinforcement || {}) };
  }
  out.toasts = JSON.parse(sessionStorage.getItem('__toasts') || '[]');
  return out;
}
"""
TOAST_INIT = r"""
(() => {
  const log = (t) => { try { const a = JSON.parse(sessionStorage.getItem('__toasts') || '[]'); a.push([Math.round(performance.now()), t]); sessionStorage.setItem('__toasts', JSON.stringify(a.slice(-60))); } catch (e) {} };
  const start = () => new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { const el = n.classList && n.classList.contains('game-toast') ? n : (n.querySelector && n.querySelector('.game-toast')); if (el) log(el.textContent.slice(0, 120)); } }).observe(document.documentElement, { subtree: true, childList: true });
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
})();
"""
srv = Server(a.public)
out = {'public': a.public, 'rows': len(rows), 'throttle': a.throttle, 'cpus': __import__('os').cpu_count()}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        ctx.add_init_script(TIMING_INIT); ctx.add_init_script(TOAST_INIT)
        out['seed'] = seed(ctx, srv.base, a.years, a.perday)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:200])); cons = []; pg.on('console', lambda m: cons.append(m.type + ': ' + m.text[:160]) if m.type in ('error', 'warning') else None)
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
        time.sleep(3)
        cdp = ctx.new_cdp_session(pg)
        if a.throttle != 1: cdp.send('Emulation.setCPUThrottlingRate', {'rate': a.throttle})
        pg.evaluate("document.getElementById('pasteCallsBtn').click()"); time.sleep(1)
        pg.evaluate("window.__t.longtasks.length = 0")
        t_install = pg.evaluate(INSTALL)
        # --- vista previa ---
        t_choose = pg.evaluate("performance.now()")
        t0 = time.time()
        pg.set_input_files('#mochiCsvFile', path)
        try:
            pg.wait_for_function("(() => { const p = document.getElementById('mochiPreview'); return !!p && !p.hidden; })()", timeout=a.wait * 1000, polling=200)
            out['preview_s'] = round(time.time() - t0, 2)
        except Exception as e:
            out['preview_s'] = None; out['preview_error'] = str(e)[:120]; out['waited_s'] = round(time.time() - t0, 1)
        out['t_choose'] = round(t_choose)
        if out.get('preview_s'):
            out['texts'] = pg.evaluate("['mochiCount','mochiRange','mochiTotals','mochiSkips','mochiImportBtn'].map(i => (document.getElementById(i)||{}).textContent)")
            out['pre_longtasks'] = pg.evaluate("window.__t.longtasks.filter(x => x[0] >= %d).map(x => x)" % t_choose)
            out['pre_gaps'] = pg.evaluate("window.__m.gaps.filter(x => x[0] >= %d)" % t_choose)
            if a.commit:
                time.sleep(2)
                t_click = pg.evaluate("performance.now()")
                pg.evaluate("window.__t.longtasks.length = 0; window.__m.gaps.length = 0")
                t1 = time.time(); pg.evaluate("document.getElementById('mochiImportBtn').click()")
                out['t_click'] = round(t_click)
                if a.reload_at:
                    import re
                    seen = None; tt = time.time()
                    while time.time() - tt < a.wait:
                        txt = pg.evaluate("(document.getElementById('mochiSavingCount')||{}).textContent || ''")
                        m = re.search(r'Guardando:\s*([\d,]+)\s*de\s*([\d,]+)\s*d', txt or '')
                        if m:
                            dn, dt_ = int(m.group(1).replace(',', '')), int(m.group(2).replace(',', ''))
                            if dt_ and dn >= a.reload_at * dt_:
                                seen = txt; break
                        time.sleep(0.15)
                    out['reload_when'] = seen; out['reload_after_s'] = round(time.time() - t1, 2)
                    out['game_before_reload'] = None
                    pg.goto(srv.base + '/app.html', wait_until='commit')
                    t2 = time.time(); dbg = []
                    while time.time() - t2 < 90:
                        try:
                            cls = pg.evaluate("document.body ? document.body.className : 'nobody'")
                        except Exception as e:
                            cls = 'err ' + str(e)[:60]
                        if len(dbg) < 40 and (not dbg or dbg[-1][1] != cls): dbg.append([round(time.time() - t2, 1), cls[:120]])
                        if 'app-ready' in cls: break
                        time.sleep(1.5)
                    try:
                        out['reopen_text'] = pg.evaluate("(document.body ? document.body.innerText : '').replace(/\\s+/g,' ').slice(0, 400)")
                        out['reopen_html_cls'] = pg.evaluate("document.documentElement.className")
                        out['reopen_ready_state'] = pg.evaluate("document.readyState + ' | scripts=' + document.scripts.length")
                        pg.screenshot(path='/tmp/reopen.png')
                    except Exception as e:
                        out['reopen_text_err'] = str(e)[:120]
                    out['console'] = cons[:12]
                    out['reopen_dbg'] = dbg; out['reopen_ready_s'] = round(time.time() - t2, 1)
                    time.sleep(20)
                    out['commit_s'] = None
                else:
                    try:
                        pg.wait_for_function("(() => { const p = document.getElementById('mochiPreview'); return !!p && p.hidden; })()", timeout=a.wait * 1000, polling=200)
                        out['commit_s'] = round(time.time() - t1, 2)
                    except Exception as e:
                        out['commit_s'] = None; out['commit_error'] = str(e)[:120]
                time.sleep(3)
                out['t_end'] = pg.evaluate("performance.now()")
                lt = pg.evaluate("(window.__t||{longtasks:[]}).longtasks"); gaps = pg.evaluate("(window.__m||{gaps:[]}).gaps")
                # relativo al clic
                out['commit_longtasks_n'] = len(lt)
                out['commit_longtask_max_ms'] = max([d for _, d in lt], default=0)
                out['commit_longtasks_ge1s'] = sorted([[s - round(t_click), d] for s, d in lt if d >= 1000])
                out['commit_gaps_ge500'] = sorted([[s - round(t_click), d] for s, d in gaps if d >= 500])
                out['commit_gap_max_ms'] = max([d for _, d in gaps], default=0)
                ui = pg.evaluate("(window.__m||{ui:[]}).ui")
                out['ui_seq'] = [[t - round(t_click), s] for t, s in ui if t >= t_click]
                try:
                    out['state'] = pg.evaluate(STATE, bool(a.hash)); out['game'] = pg.evaluate(GAME)
                    if a.shot: pg.screenshot(path=a.shot)
                except Exception as e:
                    out['state_error'] = str(e)[:200]
        out['errors'] = errs[:3]
        print('RESULT ' + json.dumps(out), flush=True)
except Exception as e:
    out['fatal'] = str(e)[:300]
    print('RESULT ' + json.dumps(out), flush=True)
