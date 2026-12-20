import json, sys, collections
rows = [json.loads(l) for l in open('/tmp/res/anim.jsonl')]
g = collections.OrderedDict()
for r in rows:
    g.setdefault((r['theme'], r['state'], r.get('throttle', 0), r['variant']), []).append(r)
print('tema      estado var  throttle  variante           n  tareas%   proceso%  estilo/s   (media; min-max de tareas)')
for (th, st, tr, v), L in g.items():
    t = [x['task_pct'] for x in L]; pr = [x['proc_pct'] for x in L]; ss = [x['style_per_s'] for x in L]; hh = [x['thread_pct'] for x in L]
    print('%-9s %-6s x%-3s %-18s %d  %6.1f   %6.1f    %6.1f    (%.1f-%.1f)' % (th, st, int(tr) if tr else 1, v, len(L), sum(t)/len(t), sum(pr)/len(pr), sum(ss)/len(ss), min(t), max(t)))
