import json,collections,sys
p=json.load(open(sys.argv[1]))
nodes={n['id']:n for n in p['nodes']}; parent={}
for n in p['nodes']:
    for c in n.get('children',[]): parent[c]=n['id']
dl=p['timeDeltas']; S=p['samples']
fn=lambda i: nodes[i]['callFrame']['functionName'] or '(anon)'
def stack(i):
    o=[]
    while i is not None: o.append(fn(i)); i=parent.get(i)
    return o
tot=collections.Counter(); busy=0
for i,s in enumerate(S):
    dt=(dl[i+1] if i+1<len(dl) else 0)/1000; names=stack(s)
    if names[0] in ('(idle)','(program)'): continue
    busy+=dt
    for nm in set(names): tot[nm]+=dt
W=float(sys.argv[2]) if len(sys.argv)>2 else 10; print('ocupado: %.0f ms en %.0f s = %.1f ms/s'%(busy,W,busy/W))
print(' '.join('%s=%.0f'%(k,tot[k]) for k in ['withReportCallReadIndex','renderHeader','callsInCycleBounds','dayShiftBounds','checkShiftAlarm','checkBreakStartAlarm','updateChipsScrollHint','renderEarningsDetails','renderSchedule','(garbage collector)']))
