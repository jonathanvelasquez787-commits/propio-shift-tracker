"""2c: medir las 4 animaciones infinitas con sombra/filtro. SOLO MIDE. No toca el repo.
Reposo de N s por ventana con CDP Performance.getMetrics, alternando animación ENCENDIDA / APAGADA
(inyectando <style>animation:none!important) en el MISMO estado de la página (A/B/A/B).
Uso (cada corrida en SU llamada de bash, timeout < 300 s; goal+adh tardan ~180 s):
  python3 -I anim.py --theme dark --states idle,call,goal
  python3 -I anim.py --theme lavender --states goal,adh
  python3 -I anim.py --theme dark --states all --throttle 4      # PC lenta x4
Estados: idle | call | goal | adh | all.  Cada estado usa una sesion LIMPIA (nada de turno/llamada heredado).
"""
import sys, json, time, argparse, datetime
sys.path.insert(0, '/tmp/m')
from common import *

ap = argparse.ArgumentParser()
ap.add_argument('--public', default='/tmp/pub_main')
ap.add_argument('--theme', default='dark')          # dark | light | lavender
ap.add_argument('--states', default='idle,call,goal,adh')
ap.add_argument('--win', type=float, default=7.0)
ap.add_argument('--warm', type=float, default=1.5)
ap.add_argument('--years', type=float, default=1)
ap.add_argument('--perday', type=int, default=24)
ap.add_argument('--adh-time', default='2026-12-21T09:20:00-06:00')
ap.add_argument('--out', default='/tmp/res/anim.jsonl')
ap.add_argument('--throttle', type=float, default=0)
args = ap.parse_args()

THEMES = {'dark': ('dark', 'original'), 'light': ('light', 'original'), 'lavender': ('light', 'lavender')}
KEYS = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'RecalcStyleCount', 'ThreadTime', 'ProcessTime']

CSS_OFF = {
    'call': {'off': '.calls-status-dot{animation:none!important}'},
    'adh': {'off': '.slot-status.live-exception{animation:none!important}'},
    'all': {'off_all4': '.calls-status-dot,.slot-status.live-exception,#earningsValue.is-goal-bump,#cycleEarningsValue.is-goal-bump,.goal-sparks i,.gh-ring .goal-wave{animation:none!important}'},
    'goal': {
        'off_bump': '#earningsValue.is-goal-bump,#cycleEarningsValue.is-goal-bump{animation:none!important}',
        'off_sparks_waves': '.goal-sparks i,.gh-ring .goal-wave{animation:none!important}',
        'off_all': '#earningsValue.is-goal-bump,#cycleEarningsValue.is-goal-bump,.goal-sparks i,.gh-ring .goal-wave{animation:none!important}',
    },
}
SEQ = {
    'idle': ['on', 'on'],
    'call': ['on', 'off'] * 2,
    'adh': ['on', 'off'] * 3,
    'all': ['on', 'off_all4'] * 2,
    'goal': ['on', 'off_bump', 'off_sparks_waves', 'off_all'] * 3,
}

def metrics(cdp):
    return {m['name']: m['value'] for m in cdp.send('Performance.getMetrics')['metrics']}

ANIMS_JS = """() => { const o = {}; for (const a of document.getAnimations()) {
  const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : {};
  if (t.iterations === Infinity) { const n = (a.animationName || a.transitionProperty || '?') + ':' + a.playState; o[n] = (o[n] || 0) + 1; } } return o; }"""

def set_settings(ctx, base, theme_key, sparkles):
    theme, palette = THEMES[theme_key]
    s = {'onboarded': True, 'language': 'es', 'theme': theme, 'palette': palette}
    if sparkles: s['reinforcement'] = {'sparklesAllDay': True}
    pg = ctx.new_page(); pg.goto(base + '/zz-seed')
    pg.evaluate("s => localStorage.setItem('propio_shift_tracker_settings_es_v1', JSON.stringify(s))", s)
    pg.close()

def open_app(ctx, base, fixed=None, settle=3.0):
    pg = ctx.new_page()
    if fixed: pg.clock.install(time=datetime.datetime.fromisoformat(fixed))
    pg.goto(base + '/app.html', wait_until='commit')
    pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
    time.sleep(settle)
    return pg

def go(pg, page_id):
    pg.evaluate("id => document.querySelector('.sidebar-link[data-page=\"'+id+'\"]').click()", page_id); time.sleep(0.8)

def set_css(pg, css):
    pg.evaluate("""css => { let s = document.getElementById('__anim_off'); if (!s) { s = document.createElement('style'); s.id = '__anim_off'; document.head.appendChild(s); } s.textContent = css; }""", css)

def window(pg, cdp, secs):
    a = metrics(cdp); time.sleep(secs); b = metrics(cdp)
    dt = b['Timestamp'] - a['Timestamp']; d = {k: b[k] - a[k] for k in KEYS}
    return {'wall_s': round(dt, 2), 'task_pct': round(d['TaskDuration'] / dt * 100, 2), 'script_pct': round(d['ScriptDuration'] / dt * 100, 2),
            'layout_pct': round(d['LayoutDuration'] / dt * 100, 2), 'style_pct': round(d['RecalcStyleDuration'] / dt * 100, 2),
            'style_per_s': round(d['RecalcStyleCount'] / dt, 1), 'thread_pct': round(d['ThreadTime'] / dt * 100, 2), 'proc_pct': round(d['ProcessTime'] / dt * 100, 2)}

def info(pg):
    return pg.evaluate("""() => { const r = e => { if (!e) return null; const b = e.getBoundingClientRect(); return {x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), inView: b.bottom > 0 && b.top < innerHeight && b.width > 0 && b.height > 0}; };
      return { cls: document.documentElement.className, palette: document.documentElement.dataset.palette || null, page: (document.querySelector('.sidebar-link.active') || {dataset: {}}).dataset.page || null,
        badgeDisplay: (document.getElementById('adherenceLiveBadge') ? getComputedStyle(document.getElementById('adherenceLiveBadge')).display : null),
        callsCard: (document.getElementById('callsStatusCard') || {className: null}).className,
        earnings: r(document.getElementById('earningsValue')), cycle: r(document.getElementById('cycleEarningsValue')), dot: r(document.querySelector('.calls-status-dot')),
        badge: r(document.getElementById('adherenceLiveBadge')), vw: innerWidth, vh: innerHeight, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches }; }""")

def start_shift_via_call(pg):
    pg.evaluate("document.getElementById('callControlBtn').click()"); time.sleep(0.8)
    pg.evaluate("document.getElementById('callControlBtn').click()"); time.sleep(0.8)

srv = Server(args.public)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        for st in args.states.split(','):
            ctx = new_context(b)                                   # sesion LIMPIA por estado (nada de turno/llamada heredado)
            seed(ctx, srv.base, args.years, args.perday)
            set_settings(ctx, srv.base, args.theme, st in ('goal', 'all'))
            w = open_app(ctx, srv.base, settle=5.0); w.close()      # 1.a apertura: migra; no se mide
            pg = open_app(ctx, srv.base, fixed=(args.adh_time if st in ('adh', 'all') else None))
            cdp = ctx.new_cdp_session(pg); cdp.send('Performance.enable')
            if args.throttle: cdp.send('Emulation.setCPUThrottlingRate', {'rate': args.throttle})
            if st == 'call':
                pg.evaluate("document.getElementById('callControlBtn').click()"); time.sleep(1.5)
            elif st == 'adh':
                start_shift_via_call(pg); time.sleep(2.0)      # el aviso vive en Inicio (Bloques del dia), no en Reportes
            elif st == 'all':
                pg.evaluate("document.getElementById('callControlBtn').click()"); time.sleep(2.0)   # llamada VIVA + turno fuera de plan + brillos
            else:
                time.sleep(1.0)
            head = {'theme': args.theme, 'state': st, 'info': info(pg), 'anims': pg.evaluate(ANIMS_JS)}
            print(json.dumps(head), flush=True)
            for i, v in enumerate(SEQ[st]):
                set_css(pg, CSS_OFF.get(st, {}).get(v, '')); time.sleep(args.warm)
                r = window(pg, cdp, args.win); r.update({'theme': args.theme, 'state': st, 'variant': v, 'rep': i, 'throttle': args.throttle})
                print(json.dumps(r), flush=True)
                with open(args.out, 'a') as f: f.write(json.dumps(r) + '\n')
            pg.close(); ctx.close()
        b.close()
finally:
    srv.close()
