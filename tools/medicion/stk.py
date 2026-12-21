# Uso: python3 stk.py PERFIL.json FUNCION_RAIZ [TOP]  -> tiempo propio e inclusivo SOLO de las muestras con FUNCION_RAIZ en la pila.
import sys, json, collections, os
prof = json.load(open(sys.argv[1])); root = sys.argv[2]; top = int(sys.argv[3]) if len(sys.argv) > 3 else 25
nodes = {n['id']: n for n in prof['nodes']}; parent = {}
for n in prof['nodes']:
    for c in n.get('children', []): parent[c] = n['id']
d = prof['timeDeltas']; selfc = collections.Counter(); incl = collections.Counter(); total = 0.0; alltot = 0.0
name = lambda nid: (lambda cf: f"{cf['functionName'] or '(anon)'} {os.path.basename(cf['url'])}:{cf['lineNumber']+1}")(nodes[nid]['callFrame'])
cache = {}
def stack(nid):
    if nid in cache: return cache[nid]
    out = []; x = nid
    while x is not None: out.append(x); x = parent.get(x)
    cache[nid] = out; return out
for i, s in enumerate(prof['samples']):
    dt = (d[i+1] if i+1 < len(d) else 0) / 1000; alltot += dt
    st = stack(s)
    if not any(nodes[x]['callFrame']['functionName'] == root for x in st): continue
    total += dt; selfc[name(s)] += dt
    for k in {name(x) for x in st}: incl[k] += dt
print(f'perfil total {alltot:.0f} ms; con {root} en la pila: {total:.0f} ms')
print('--- INCLUSIVO'); [print(f'{v:9.0f} ms {100*v/max(total,1):4.0f}%  {k}') for k, v in incl.most_common(top)]
print('--- PROPIO'); [print(f'{v:9.0f} ms {100*v/max(total,1):4.0f}%  {k}') for k, v in selfc.most_common(top)]
