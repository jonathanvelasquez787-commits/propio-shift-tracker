# Verifica los dos zips de la extensión y dice qué cambió contra el zip anterior (el de main, copiado ANTES de sobrescribir).
# Uso: python3 -I zips_ver.py ZIP_PREFIJO ZIP_RAIZ [ZIP_VIEJO_CON_PREFIJO]
import sys, zipfile, hashlib
def cargar(ruta, quitar=''):
    z = zipfile.ZipFile(ruta)
    d = {}
    for n in z.namelist():
        d[n[len(quitar):] if quitar and n.startswith(quitar) else n] = hashlib.sha256(z.read(n)).hexdigest()
    return d, z.testzip()
pre, t1 = cargar(sys.argv[1], 'propio-bridge/')
raiz, t2 = cargar(sys.argv[2])
print('integridad:', t1, t2, '| raíz == prefijo:', pre == raiz, '|', len(pre), 'archivos')
if len(sys.argv) > 3:
    viejo, _ = cargar(sys.argv[3], 'propio-bridge/')
    print('cambiaron:', sorted(k for k in pre if viejo.get(k) != pre[k]), '| solo en uno:', sorted(set(pre) ^ set(viejo)))
