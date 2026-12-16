# Operación y recuperación

El acceso público usa Google. Por decisión del propietario del 10/10/2026, Email permanece desactivado en Supabase y `EMAIL_AUTH_READY=false`. Registro y recuperación por correo quedan fuera del alcance de lanzamiento; SMTP no es un pendiente del producto actual. No hace falta comprar un dominio para la versión que usa Google.

## Monitor

Supabase cron llama cada cinco minutos a `/api/operations?mode=monitor`, autenticado con un secreto de Vault que coincide con `CRON_SECRET` en Vercel. Comprueba readiness de SQL y la app pública con CSP/HSTS. Un segundo cron recoge cada minuto las respuestas fallidas o ausentes y evita que un fallo antiguo borre un éxito posterior. `/api/health` devuelve 503 si el monitor lleva más de 15 minutos sin éxito o el backup externo más de 26 horas. La app consulta ese estado y muestra un aviso cuando falla. GitHub Actions conserva una segunda comprobación y sus notificaciones de fallo; su scheduler no garantiza la cadencia del monitor principal.

El propietario eligió avisos externos en Codex. Un heartbeat local activo comprueba cada quince minutos el estado público y la app, independientemente de los jobs de Supabase/Vercel. Confirma un fallo con un segundo intento después de diez segundos; informa fallos nuevos o diferentes y recuperaciones, y evita avisos repetidos. No envía datos de usuarios ni necesita SMTP. Depende de que Codex y el equipo estén disponibles; no garantiza vigilancia cuando estén apagados, ni entrega por correo/SMS. GitHub continúa como control secundario.

La comprobación reproducible es `node scripts/external-monitor.mjs /ruta/absoluta/privada/monitor-state.json`. Conserva sólo fecha, estado, versión pública y categorías de fallo. Sus pruebas incluyen fallo de readiness con HTTP 200, errores de gateway, fallo de red, reintento transitorio, deduplicación y recuperación.

## Backup externo

Vercel cron ejecuta `/api/operations` cada día a las 05:27 UTC (23:27 del día anterior en Tegucigalpa). Exporta usuarios, identidades, perfiles, datos, llamadas y un manifiesto de esquema. No exporta los snapshots internos (`daily_backups` viaja vacío en el paquete): cada uno es una copia completa de la cuenta e incluirlos guardaba cada llamada unas 31 veces. La historia de este respaldo son los archivos de cada noche, así que llega 31 días atrás. La base entrega esas tablas por tandas acotadas por tamaño (`export_recovery_page`, `export_recovery_schema`) y el servidor arma el paquete (`lib/recovery-export.js`, mismo formato `pst-backup-v1`): una sola consulta con todo superó el límite de tiempo de la API cuando crecieron las copias diarias. Se leen primero las tablas hijas y al final `auth.users`; si una cuenta se borra durante la corrida, sus filas se omiten. Cada tanda se repite una vez si falla y el motivo del fallo nombra la tanda. Las tandas se miden por el JSON que devuelven. Antes y después de leerlas se toma una huella de las tablas (`export_recovery_stamp`): si alguien guardó en medio se lee todo otra vez, hasta tres veces, y después el respaldo falla (`EXPORT_DATA_CHANGING`) en lugar de guardar una copia mezclada. La exportación dispone de 40 s en total para que el fallo quede registrado dentro de los 60 s de la función. Comprime y cifra con AES-256-GCM y una clave de datos nueva; RSA-OAEP-SHA256 protege esa clave con `BACKUP_PUBLIC_KEY`. Vercel y Supabase nunca reciben la clave privada de descifrado.

Si `/api/operations` falla, el registro de Vercel dice `operations: backup failed (paso: Error detalle)` y la respuesta 503 trae el mismo `reason`. El paso es config, list, export, encrypt, save, cleanup o record (monitor: readiness, app o record); de la base solo se guarda el código (por ejemplo `code_57014`) y las credenciales y direcciones se ocultan. Los registros de Vercel duran una hora en el plan gratuito: para ver el motivo hay que mirarlos pronto o volver a ejecutar la tarea.

Las copias inmutables `recovery/YYYY-MM-DD.json` están en el Blob privado `propio-recovery`, conectado sólo a producción mediante OIDC. Retención: 31 días. Cada envoltura está limitada a 8 MiB y el job falla visiblemente al excederlo; el límite no es una promesa de capacidad ilimitada. RPO objetivo de esta copia: 24 horas; los snapshots internos se ejecutan diez minutos antes. Aumentar la capacidad necesita una decisión de almacenamiento, no quitar las guardas.

Guardar `propio-recovery-private-key.pem` en dos ubicaciones privadas fuera de este equipo. No subirlo al repositorio, Vercel, Supabase ni al chat. Perder todas las copias de esa clave vuelve irrecuperables estos archivos. El cifrado usa Node estándar y no depende de un usuario o perfil Windows.

## Ensayo y restauración

`node --test tests/production-postgres.test.mjs` construye dos bases Postgres PGlite, ejecuta las migraciones reales, verifica RLS y conflictos, escribe 10.000 llamadas, restaura un snapshot y reconstruye seis tablas desde un bundle en la base vacía. Auth y las interfaces de cron/net son fixtures; esto no representa una restauración completa de un proyecto Supabase alojado ni un ensayo de OAuth en dos dispositivos físicos.

Para verificar un backup real sin escribir datos descifrados al disco:

```sh
node scripts/recover-portable-backup.mjs backup.encrypted.json propio-recovery-private-key.pem
```

Para recuperación operativa: elegir un proyecto Supabase vacío, aplicar las migraciones del repositorio, configurar Google y sus redirects y las variables de Vercel para ese destino. Obtener su conexión SQL con TLS desde el dashboard y definir `RECOVERY_DATABASE_URL` en un entorno privado. Ejecutar:

```sh
node scripts/restore-portable-backup.mjs backup.encrypted.json propio-recovery-private-key.pem --empty-recovery-target
```

El script rechaza el identificador del proyecto de producción actual y cualquier destino con usuarios o datos. Usa una transacción; valida los conteos y revierte todo si falla. Se mantienen las identidades, payloads y ajustes; las cuotas se derivan mediante los triggers. Si el paquete no trae snapshots internos, la restauración crea el primero con `create_daily_backup()` en la misma transacción; un paquete anterior que sí los trae los restaura tal cual. No restaura sesiones activas, secretos de proveedores, archivos de servicios externos o métricas. El operador debe verificar login Google, RLS, horario y ganancias en ese destino antes de promoverlo. El RTO del servicio completo sigue sin medirse; los ensayos siguientes acreditan la recuperación de esquema, datos y acceso de la aplicación alojada.

Para reconstruir también el despliegue, `scripts/prepare-recovery-deployment.mjs` recibe el ref de destino, su clave publicable, una carpeta absoluta nueva fuera del repositorio y el origen HTTPS de la app de ensayo. Copia bytes del commit declarado de Git, rechaza archivos de secretos y enlaces simbólicos, cambia la configuración pública/CSP al destino y elimina los cron de Vercel. Las migraciones copiadas se adaptan exclusivamente para el ensayo: no programan ningún job de base y la función de monitor apunta al origen del ensayo. Una sintaxis de programación nueva o no reconocida hace fallar la preparación. Los jobs ya existentes en la base deben comprobarse y retirarse por separado; el manifiesto no afirma haberlos inspeccionado. Verifica que Email y acceso anónimo estén desactivados. No copia claves administrativas, secretos OAuth ni la clave privada del backup. Configure Google, redirects y secretos de servidor exclusivamente para ese proyecto antes de validar el servicio completo. Para recuperar producción real se usa el historial original, no las migraciones adaptadas del ensayo.

El historial `0001`–`0004` se registró como baseline tras comparar funciones y columnas de producción; no se reaplicaron esas migraciones a datos reales. Las cuatro migraciones posteriores usan las mismas versiones que Supabase. Cambios nuevos siempre van en un archivo nuevo.

## Ensayo alojado completado: 10 de octubre de 2026

Destino vacío: `propio-recovery-drill` (`qcvdexkkrwfkbxkmnohl`), PostgreSQL 17.11, en la misma organización Free con límite de gasto activado. Se reconstruyeron las ocho migraciones y se restauró el backup cifrado real del 10/10 a las 19:15:23 UTC mediante una única transacción SQL usando las consultas de la librería de restauración. La clave privada permaneció local.

Resultado: una cuenta, una identidad, un perfil, una fila de datos, cero llamadas normalizadas y 13 snapshots. Las 14 llamadas del blob heredado se conservaron. Se compararon las columnas no generadas y los payloads; las revisiones `updated_at` de la aplicación se regeneran durante el restore. El propietario pudo leer sus datos bajo RLS y otra identidad no pudo leerlos. La API anónima rechazó perfiles, datos y exportación privada con HTTP 401.

Duración observada: 6 min 26 s para reconstruir, importar y comprobar mediante el conector, incluidos los reintentos del script de ensayo; la transacción final y su ida/vuelta duraron 1,67 s. Estos tiempos excluyen aprovisionar el proyecto, configurar OAuth, cambiar Vercel y validar login; no son el RTO de todo el servicio.

Los cron del ensayo se retiraron con `cron.unschedule(jobid)`, para evitar trabajos automáticos o solicitudes al monitor de producción. En Supabase alojado, modificar directamente `cron.job` requiere permisos que el rol de operación no tiene. Al recrear un destino de ensayo, retirar sus jobs dentro de la migración que los crea. Para una recuperación operativa, configurar los secretos y destinos antes de programarlos de nuevo. El ensayo no modificó datos de producción.

### Comprobación completa de la app recuperada: 11/10/2026 UTC (10/10 local)

Se configuraron Google y sus redirects para `https://propio-recovery-drill.vercel.app`, manteniendo Email y acceso anónimo desactivados. El login real con la cuenta existente funcionó. El backup cifrado del 11/10, creado a las 00:52:34 UTC después de la sincronización autorizada, restauró 29 llamadas normalizadas, una cuenta, una identidad, un perfil, una fila de datos y 13 snapshots. Las 14 llamadas heredadas también se conservaron. Se verificaron todas las columnas restauradas y coincidieron los hashes de llamadas, ajustes y estado con producción en ese momento.

La interfaz recuperada mostró el guardado en la nube, llamadas, horario y ganancias. En el ensayo sólo se habilitaron los jobs internos de snapshot y limpieza de errores, cuya ejecución real fue exitosa; no se habilitaron solicitudes automáticas a producción, cron de Vercel ni acceso al Blob de producción. La app de ensayo usa exclusivamente su propia base y sus credenciales de servidor. Esto acredita la recuperación funcional; no mide el tiempo de reconstrucción desde cero de toda la infraestructura ni prueba dos identidades Google reales.
