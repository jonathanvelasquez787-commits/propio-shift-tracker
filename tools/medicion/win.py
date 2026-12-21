import json,os,collections,sys
res,pf=sys.argv[1],sys.argv[2]
t=open(res).read()
r=json.loads(t[t.find('RESULT ')+7:].split('\n')[0])
print('commit_s',r['commit_s'],'preview',r['preview_s'])
print('ge1s',r['commit_longtasks_ge1s'])
print('gaps>=500',r['commit_gaps_ge500'])
prof=json.load(open(pf))
nodes={n['id']:n for n in prof['nodes']}; parent={}
for n in prof['nodes']:
    for c in n.get('children',[]): parent[c]=n['id']
d=prof['timeDeltas']; S=prof['samples']
ts=[];acc=0
for x in d: acc+=x; ts.append(acc/1000)
name=lambda nid:(lambda cf:f"{cf['functionName'] or '(anon)'} {os.path.basename(cf['url']).split('?')[0]}:{cf['lineNumber']+1}")(nodes[nid]['callFrame'])
cache={}
def stack(nid):
    if nid in cache: return cache[nid]
    o=[];x=nid
    while x is not None:o.append(x);x=parent.get(x)
    cache[nid]=o; return o
print('perfil dura',round(ts[-1]/1000,1),'s')
def win(a,b,top=16,stop=()):
    inc=collections.Counter();slf=collections.Counter();tot=0
    for i,s in enumerate(S):
        if not(a<=ts[i]<b): continue
        dt=(d[i+1] if i+1<len(d) else 0)/1000; tot+=dt; slf[name(s)]+=dt
        for k in {name(x) for x in stack(s)}: inc[k]+=dt
    print(f'--- ventana {a:.0f}-{b:.0f} ms ({tot:.0f} ms de muestras)')
    for k,v in inc.most_common(top): print(f'  incl {v:7.0f} {k}')
    for k,v in slf.most_common(6): print(f'  self {v:7.0f} {k}')
for a,dur in r['commit_longtasks_ge1s']:
    win(a-50,a+dur+50)
