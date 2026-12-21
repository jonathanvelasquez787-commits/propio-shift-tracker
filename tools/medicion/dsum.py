# Uso: python3 dsum.py RESULTADO.json -> resume la fase «Guardando: N de M días» de una corrida de csvimp2.py/csvprof.py
import sys, json, re
o = json.load(open(sys.argv[1]))
print({k: o.get(k) for k in ('public','rows','cpus','preview_s','commit_s','commit_longtask_max_ms','commit_longtasks_ge1s','commit_gap_max_ms','errors','fatal','commit_error')})
ui = o.get('ui_seq', []); d = [(t, int(re.search(r'Guardando: ([\d,]+) de ([\d,]+) días', s).group(1).replace(',', ''))) for t, s in ui if 'días' in s and 'Guardando:' in s]
if d:
    t0, t1 = d[0][0], d[-1][0]; print(f'fase días: primer aviso t={t0} ms (N={d[0][1]}), último aviso t={t1} ms (N={d[-1][1]}); avisos={len(d)}; clic→fin={ui[-1][0]} ms')
    steps = [(b[0] - a[0], b[1] - a[1]) for a, b in zip(d, d[1:])]
    if steps: print('ms por trozo (min/mediana/max):', min(s[0] for s in steps), sorted(s[0] for s in steps)[len(steps)//2], max(s[0] for s in steps), '| días por trozo (mediana):', sorted(s[1] for s in steps)[len(steps)//2])
print('estado guardado:', json.dumps(o.get('state'))[:400])
