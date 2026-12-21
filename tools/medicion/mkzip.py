# Arma UN zip de la extensión (ordenado, fechas locales, permisos 0644).
# Uso (después de: node scripts/build-extension.mjs /tmp/ext/propio-bridge):
#   python3 -I mkzip.py /tmp/ext/propio-bridge extension-lista/propio-bridge.zip "propio-bridge/"
#   python3 -I mkzip.py /tmp/ext/propio-bridge /mnt/user-data/outputs/propio-bridge_4_2_0.zip ""
# El tercer argumento es el prefijo dentro del zip: «propio-bridge/» para el del repo; vacío (manifest en la RAÍZ) para el de Jonathan.
import os, sys, zipfile, time
src, out, prefix = sys.argv[1], sys.argv[2], sys.argv[3]
names = []
for root, _, files in os.walk(src):
    for f in files:
        p = os.path.join(root, f)
        names.append(os.path.relpath(p, src).replace(os.sep, '/'))
names.sort()
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for n in names:
        p = os.path.join(src, n)
        zi = zipfile.ZipInfo(prefix + n, date_time=time.localtime(os.path.getmtime(p))[:6])
        zi.compress_type = zipfile.ZIP_DEFLATED
        zi.external_attr = 0o644 << 16
        z.writestr(zi, open(p, 'rb').read())
print(out, len(names), os.path.getsize(out))
