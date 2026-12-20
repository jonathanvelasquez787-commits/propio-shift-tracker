import sys, json
for l in sys.stdin:
    if l.startswith('{'):
        d = json.loads(l)
        print('entrar', {k: d['entrar_reportes'][k] for k in ('n','max','sum')})
        for t in d['tabs']: print(' ', t['tab'], t['n'], t['max'], t['sum'], t['lt'][:4])
        print('MEDIANA max', d['tabs_max_ms_mediana'], '| peor', d['tabs_max_ms_peor'], '| mediana suma', d['tabs_sum_ms_mediana'])
        print('visitas', [{k: v[k] for k in ('n','max','sum')} for v in d['visitas']], '| errores', d['errors'])
    else: print(l[:200].rstrip())
