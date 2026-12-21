# Scripts de medición (solo herramientas)

Estos scripts sirven para MEDIR la app (rapidez al abrir, pestañas, caché, animaciones, importar/exportar, guardado) comparando `main` contra una rama. **No son pruebas**: ningún archivo termina en `.test.mjs`, así que no los corre `node --test`, ni el CI, ni `check-production-criteria`, ni el build. No cambian la app ni se publican.

## Qué necesitas
- Python 3 con Playwright (`pip install playwright` y Chromium; los scripts abren `channel='chromium'`).
- Node 20 o más nuevo para los dos `.mjs`.
- UNA sola CPU y nada más corriendo: las cifras dependen de la máquina.

## Rutas fijas (así fueron escritos; no se cambiaron para no cambiar lo que miden)
Casi todos los `.py` hacen `sys.path.insert(0, '/tmp/m')` y `from common import *`, así que **las herramientas deben estar en `/tmp/m`**:

```bash
mkdir -p /tmp/m && cp -r tools/medicion/. /tmp/m/
```

Otras rutas que usan: `/tmp/pub_main` (build de `main`), `/tmp/pub_new` (build de la rama), `/tmp/repo` (clon con `npm install` y `npm run build`), `/tmp/wt` y `/tmp/wt_main` (worktrees), `/tmp/res/` (resultados de `anim.py`), `/tmp/export10y.json`, `/tmp/exp5.json`, y `/mnt/user-data/outputs/` en `gen_csv.py` (cambia la ruta de salida dentro del script). Cada build público se hace con `npm run build` y se copia: `cp -r public /tmp/pub_main`.

## Reglas para medir
- No compares cifras de una sesión con las de otra: corre `main` y la rama en la MISMA sesión, con el mismo script, alternando (3-4 corridas como mínimo). Una diferencia dentro del ruido se dice «mismo rango», no «mejoró».
- Cada corrida larga en SU llamada, con `timeout` menor a 300 s; los procesos en segundo plano mueren.
- Los datos sembrados son inventados (`common.py`, `gen_csv.py`). No pongas aquí datos reales, correos, nombres ni tokens.

## Índice
**Base**
- `common.py`: servidor local de archivos (`Server`), contexto de Chromium con la nube falsa (`new_context`, `fake_cloud`) y siembra de llamadas inventadas (`seed(ctx, base, años, por_día)`).

**Abrir la app y perfiles de CPU**
- `measure.py PUBLIC CORRIDAS AÑOS POR_DÍA [THROTTLE]`: tiempo hasta «app-ready» y hasta «usable».
- `open4.py PUBLIC N`: N aperturas seguidas en el mismo contexto (10 años, 24/día); la 1.ª se reporta aparte. `open5.py`: lo mismo con 5 años a 60/día.
- `reload3.py PUBLIC AÑOS POR_DÍA SEGUNDOS`: recarga con `goto /app.html` y comprueba que abre.
- `prof.py PUBLIC AÑOS POR_DÍA SALIDA.json [THROTTLE]`: perfil de CPU (CDP) de la apertura. `prof2.py`: perfila la 2.ª apertura, después de una que migra.
- `analyze.py PERFIL.json [filtro]`: fases A (hasta app-ready), B (hasta usable) y C. `an2.py PERFIL.json [TOP]`: tiempo propio por función.

**IndexedDB y guardado**
- `idb.py PUBLIC`: lecturas de `propio-calls-v1` y `propio-events-v1` (getAll, ordenar, JSON.parse).
- `chunk.py PUBLIC`: guardar por mes como texto contra guardar como objetos.
- `save.py PUBLIC`: costo de guardar 1 llamada (hoy) contra reescribir el mes completo.

**Exportar, importar, CSV**
- `expimp.py`: exporta con `#exportBtn` (10 años, 24/día) a `/tmp/export10y.json`. `expimp2.py AÑOS RUTA.json`: igual a 60/día.
- `imp.py`: importa `/tmp/export10y.json` con `#importJsonFile`, confirma y lee IndexedDB antes y después. `imp6.py`: importa `/tmp/exp5.json` y luego abre perfilando.
- `gen_csv.py`: genera dos CSV de prueba (5 y 10 años, 60/día).
- `csvimp.py --public /tmp/pub_main --years 5 --perday 60 --n 2000 --which first [--commit] [--throttle 4] [--profile OUT.json]`: mide «Pegar Llamadas → Importar CSV».
- `medir_csv.sh`: receta con los bloques de la medición del CSV rápido; cada bloque va en su propia llamada.

**Pestañas, caché y textos (Reportes, Inicio)**
- `tabs.py PUBLIC AÑOS POR_DÍA [THROTTLE] [CICLOS]` y `show_tabs.py` (`python3 -I tabs.py … | python3 show_tabs.py`): tareas largas (≥50 ms) tras cada cambio de pestaña de Reportes.
- `blocks.py PUBLIC`: pastilla Bloques/Llamadas de Inicio.
- `texts2.py PUBLIC SALIDA.json`: textos de las pantallas con reloj y azar fijos; corre main y la rama y compara los dos JSON con `difflib`.
- `sync_check.py PUBLIC`: ¿hay `fetch` a `/rpc/` y tareas largas tras un clic? `prof_tab.py PUBLIC`: perfil de CPU de lo que corre tras el clic (usa un build sin Terser para leer los nombres).

**Animaciones**
- `anim.py --theme dark --states idle,call,goal`: reposo con CDP `Performance.getMetrics`, animación encendida/apagada (A/B/A/B). Escribe en `/tmp/res/anim.jsonl`. `anim_show.py` (lee la salida por stdin) y `anim_sum.py` (resume `/tmp/res/anim.jsonl`).
- `dbg_call.py`: estilos calculados de la tarjeta de estado de llamadas.

**Node**
- `bench_higher_rate.mjs RAIZ`: suma del bonus de higher rate, una suma por tarea; uso en su primera línea de comentarios.
- `pausas_worker.mjs`: ¿el plan del worker (todo cerrado) se entera de una pausa ya tomada? Importa `/tmp/repo/extension/propio-bridge/worker-plan.js`.

**Ayudas de PR (necesitan un token en `/tmp/.tk`, que NO se sube nunca)**
- `estado_pr.py N`: una línea con el estado del PR (head, mezclado, checks, comentario de Codex).
- `hilos_codex.py N [PRRT_… "texto"]`: lista, responde y resuelve los hilos de revisión.

## Scripts agregados el 20-dic-2026 (v22; antes vivían como bloques en un archivo de texto del contexto)
Valen las mismas reglas de arriba: copiar todo a `/tmp/m`, correr con `python3 -I` y no cambiar las rutas fijas. Ojo: varias cabeceras de comentarios son copia de su script de origen (`e5_*`, `e6_tick.py`, `cmp.py`, `reloj_idle.py`); vale lo que dice este índice y los argumentos del propio script.

**Zips de la extensión y capturas**
- `mkzip.py CARPETA SALIDA.zip PREFIJO`: arma un zip de la extensión (prefijo `propio-bridge/` para el del repo; vacío = manifest en la raíz). `zips_ver.py ZIP_PREFIJO ZIP_RAIZ [ZIP_VIEJO_CON_PREFIJO]`: integridad y qué archivos cambiaron contra el zip anterior.
- `shot.py`: capturas de la landing con un servidor en `public/` (puerto 8765).
- `chk_csv.mjs`: arnés simplificado de `parseMochiCsv`; necesita un clon de `main` en `/tmp/repo_ro` y un CSV real de Mochi que NO está en el repo.

**Ajustes guardados y cambio de sección**
- `e_medir.py PUBLIC AÑOS POR_DIA [CICLOS]` y `e_show.py` (lee su salida por stdin): qué pasa tras guardar un ajuste visual (cambiar de pestaña de Reportes guarda `settings.reportsTab`): tareas largas de 50 ms o más y cada rpc a la nube falsa, que sí contesta `push_user_data_v2`.
- `e5_medir.py`, `e5_menu.py`, `e5_prof.py`, `e5_anal.py`: lentitud al cambiar de sección. `e5_prof.py` deja un perfil (variable `PROF=reports|finance|calendar`); `e5_anal.py PERFIL.json [MS] [FUNCION_RAIZ]` reparte su costo entre las funciones hijas.

**Reloj de cada segundo**
- `reloj.py PUBLIC AÑOS POR_DIA [--pages …] [--win 15] [--shift] [--prof reports] [--cpu 4] [--clock ISO] [--out f.json]`: mide el reloj de 1 s. `reloj_idle.py`: igual, con aviso de inactividad a 1 min. `reloj_anal.py PERFIL.json [TOP]`: tiempo propio e inclusivo por función. `cmp.py`: compara `/tmp/pub_main` contra `/tmp/pub_rama`.
- `e6_tick.py` (variables `WIN` y `OUTP`) y `tickan.py`: perfil del tic. `e6_eq.py PUBLIC SALIDA.json`: guarda los textos de Reportes e Inicio tras 2 s de reloj para compararlos antes y después (la hora siempre difiere).

**Importar CSV de muchos años**
- `gen_csv_n.py AÑOS RUTA [--hoy]`: CSV inventado estilo Mochi (60 llamadas por día, sin domingos). `gen_c10.py`: `/tmp/m/c10.csv` de 10 años (187,200 filas).
- `csvimp2.py`: mide «Pegar Llamadas → Importar CSV» con más detalle que `csvimp.py` (huecos entre cuadros, textos de la barra, tareas largas, comprobación de lo guardado). Variantes: `csvimp_reload.py` (`--reload-at`: recarga a mitad del tramo), `csvpprof.py`, `csvprof2.py`, `csvmed2.py`, `csvopen2.py` (`--prof`: perfil de CPU durante «Importar»), `csvpmet.py` y `csvcmet.py`.
- `mk_csvprof.py` y `mk_csvprev.py`: crean `csvprof.py` y `csvprev.py` a partir de `csvimp2.py` (perfil; textos de la barra hasta la vista previa).
- `exp_imp50.py PUBLIC AÑOS`: exporta con `#exportBtn` y reimporta con `#importJsonFile` a N años y 50 por día (en su cabecera original decía «temporal»).
- Para leer resultados: `dsum.py RESULTADO.json` (fase «Guardando: N de M días»), `stk.py PERFIL.json FUNCION_RAIZ [TOP]`, `win.py RESULTADO PERFIL` y `show.py` (lee líneas `RESULT` por stdin).
- `t_parse.mjs`: compara el parseo de `main` contra la rama; necesita `/tmp/m/c10.csv`, `/tmp/m/mochi-csv-main.mjs` y `/tmp/repo`.

## Finanzas (21-dic-2026)
Reescritos: los originales del chat de #654 nunca llegaron al repo, así que sus cifras no se comparan con las de estos. Copiar todo a `/tmp/m` (`cmp_fin.py` importa la siembra de `fin.py`).

- `fin.py PUBLIC [AÑOS=5] [POR_DIA=50] [--windows 20] [--cpu 1] [--out f.json]`: clic → pintado y tareas largas al entrar a Finanzas (1.ª, 2.ª y 3.ª vez), abrir «Ya lo gasté», guardar y deshacer un gasto, aplicar una reserva y «mes anterior» en Reportes. El trabajo diferido (p. ej. preparar la subida al guardar) no entra en `frame_ms`: se ve en `largas`. Cada acción se comprueba (`ok`); sale con 1 si alguna no hizo efecto o hubo error de página.
- `cmp_fin.py PUBLIC_ANTES PUBLIC_DESPUES [AÑOS=2] [POR_DIA=24] [--out dif.json]`: compara los textos de Inicio (hoy, 8 días atrás y la lista de llamadas), Finanzas, Reportes, Calendario y Pagos con reloj y azar fijos, ventanas Higher Rate y huecos clasificados a mano. Sale con 0 solo si nada difiere. Primero corre `main` contra `main`: debe dar 0.
