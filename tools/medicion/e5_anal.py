# Uso: python3 -I e5_anal.py /tmp/prof_reports.json [MS_VENTANA=330] [FUNCION_RAIZ=renderReportsDashboard$1]
# (28.º) Analiza el perfil que deja e5_prof.py (PROF=reports|finance|calendar ...): toma la 1.ª muestra no ociosa y reparte el costo
# bajo FUNCION_RAIZ entre sus hijas directas (anotando si pasan por dayAdherence/weekSummaryForOffset/importedCallStats/dayGapTotals).
import json, os, sys, collections
prof = json.load(open(sys.argv[1])); win = float(sys.argv[2]) if len(sys.argv) > 2 else 330
root = sys.argv[3] if len(sys.argv) > 3 else 'renderReportsDashboard$1'
nodes = {n['id']: n for n in prof['nodes']}; parent = {}
for n in prof['nodes']:
    for c in n.get('children', []): parent[c] = n['id']
dl = prof['timeDeltas']; S = prof['samples']; ts = []; acc = 0
for x in dl: acc += x; ts.append(acc / 1000)
fn = lambda i: nodes[i]['callFrame']['functionName'] or '(anon)'
def stack(i):
    o = []
    while i is not None: o.append(i); i = parent.get(i)
    return o
idle = lambda s: fn(s) in ('(idle)', '(program)')
first = next(i for i, s in enumerate(S) if not idle(s)); a = ts[first]
tot = collections.Counter(); alltot = 0
for i, s in enumerate(S):
    if not (a <= ts[i] < a + win): continue
    dt = (dl[i + 1] if i + 1 < len(dl) else 0) / 1000; names = [fn(x) for x in stack(s)]
    if root not in names: continue
    alltot += dt; k = names.index(root); tag = names[k - 1] if k > 0 else 'self'
    for t in ['dayAdherenceCompute', 'dayAdherence', 'weekSummaryForOffset', 'importedCallStats', 'dayGapTotals']:
        if t in names: tag += ' >' + t; break
    tot[tag] += dt
print('total bajo', root, round(alltot), 'ms')
for k, v in tot.most_common(15): print(round(v), k)
