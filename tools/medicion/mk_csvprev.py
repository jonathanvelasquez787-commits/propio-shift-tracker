# Crea csvprev.py a partir de csvimp2.py (agrega out['pre_ui'] = textos de la barra desde que se elige el archivo hasta que sale la vista previa). Uso: cd /tmp/m && python3 mk_csvprev.py
s = open('csvimp2.py', encoding='utf-8').read()
a = "            out['pre_gaps'] = pg.evaluate(\"window.__m.gaps.filter(x => x[0] >= %d)\" % t_choose)"
assert a in s
s = s.replace(a, a + "\n            out['pre_ui'] = [[t - round(t_choose), x] for t, x in pg.evaluate(\"window.__m.ui\") if t >= t_choose]")
open('csvprev.py', 'w', encoding='utf-8').write(s)
