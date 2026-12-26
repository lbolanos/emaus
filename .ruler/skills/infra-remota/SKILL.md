---
name: infra-remota
description: "Acceso a la infraestructura de producción de Emaús: SSH al servidor Lightsail (desde 2026-09-14 la zona DNS está en modo DNS-only/nube gris: el dominio resuelve directo al origen y el 22 responde por dominio; usar la IP directa igualmente por robustez), perfil de AWS CLI y bucket emaus-media, y el script de backup diario de la base. Usar cuando haya que entrar al servidor, listar o descargar backups de S3, revisar rutas de deploy, o ejecutar un backup manual."
globs: "scripts/db-watchdog.sh,backup-db.sh,Makefile"
---

# Infraestructura y acceso remoto — Emaús

## SSH al servidor de producción

`emaus.cc` está en **DNS-only (nube gris) desde 2026-09-14** — el dominio resuelve directo al
origen y el puerto 22 responde por dominio. **Usar la IP directa igualmente**: si algún día se
reactiva el proxy de Cloudflare (nube naranja), el 22 vuelve a no responder por dominio y todo
script/ comando histórico con la IP sigue funcionando. El contexto completo del cambio (origin
pull errático de CF) → skill **`prod-performance-triage`**.

```bash
ssh -i ~/.ssh/lightsail-emaus.pem ubuntu@18.116.102.104
```

| Dato | Valor |
|---|---|
| Llave | `~/.ssh/lightsail-emaus.pem` |
| Usuario | `ubuntu` |
| IP | `18.116.102.104` |
| DB en prod | `/var/www/emaus/apps/api/database.sqlite` |
| Backups locales | `/var/backups/emaus/` |
| Log de backup | `/var/log/emaus-backup.log` |
| Deploy web | `/var/www/emaus/apps/web/dist`, **symlink** a `releases/<sha>-<run>-<intento>` (se guardan 5). Nunca escribir dentro; rollback en README § Rollback |
| Logs del sitio | `/var/log/nginx/emaus-access.log` y `emaus-error.log` (**no** `access.log`) |
| Logs del API | `~/.pm2/logs/emaus-api-error.log` (rota diario, `…__<fecha>.log`) |
| Zona horaria | `Etc/UTC` — y pm2 **no** define `TZ`, así que Node hereda UTC |
| Puerto del API | `127.0.0.1:3001` (`API_BIND_HOST` en `ecosystem.config.js`): solo responde dentro del servidor |
| Permisos | la base en 600, `/var/backups/emaus` y `/var/log/emaus` en 700, todo de `ubuntu`. nginx (`www-data`) no los lee, y no lo necesita: si algo pide abrirlos, el problema es otro |
| SSH | solo `ubuntu`, con llave; `root` no entra (`/etc/ssh/sshd_config.d/10-emaus-hardening.conf`) |

> La zona del servidor es UTC, no CDMX. Todo cálculo de calendario en el API
> (día de la semana, día del mes, "hoy") tiene que resolverse contra la zona del
> retiro o de la community, nunca contra el reloj del proceso: es la Regla N°5
> del skill `timezone-handling`, y el origen del bug de 2026-09-07 en que una
> serie semanal de los miércoles se materializaba los martes. Verificable con
> `ssh … "timedatectl"`.

> ⚠️ El `vhost` de emaus escribe en **`emaus-access.log`**, no en el `access.log` genérico (que
> solo recoge lo que no cae en el server de emaus). Buscar una petición en `access.log` devuelve
> vacío y se lee como "esa petición nunca llegó", que es una conclusión distinta y peligrosa:
> pasó el 2026-09-08 investigando un registro perdido. Empezá siempre con `ls /var/log/nginx/`.
>
> Los errores del cliente reportados desde pantallas públicas salen en el log del API con el
> prefijo `[CLIENT ERROR]` (los manda `POST /api/telemetry/public/client-error`):
> `grep '\[CLIENT ERROR\]' ~/.pm2/logs/emaus-api-error.log | tail`.

## nginx en producción

**El deploy automático NO toca nginx.** `deploy-production.yml` sube `dist` del API y del web,
sincroniza `src` del API (para `migration:run`), manifests, `ecosystem.config.js` y
`runtime-config.js`, corre migraciones y reinicia pm2 — nada más. Cualquier cambio de `nginx.conf`
se aplica a mano por SSH.

Tres cosas que muerden (verificadas 2026-08-17):

- **`sites-enabled/emaus` no es un symlink**: es un archivo regular y **distinto** del de
  `sites-available/emaus` (md5 y tamaño diferentes; el de available quedó viejo). nginx sirve el de
  **sites-enabled** — editar el otro no tiene ningún efecto.
- **`nginx.conf` del repo es una plantilla**, con `$DOMAIN_NAME` sin resolver, y diverge de lo que
  corre (prod tiene además `location = /runtime-config.js`). **Nunca copiarlo encima**: bajar el de
  producción, insertarle el cambio y subir eso.
- **El backup no va en `sites-enabled/`**: nginx incluye `sites-enabled/*`, así que un
  `emaus.bak.<fecha>` ahí dentro se carga como server duplicado y aparecen warnings de
  `conflicting server name`. Guardarlo en `/etc/nginx/backups/`. Volvió a pasar el 2026-12-15
  con un guion que no leyó esta sección: gana el archivo que va primero en orden alfabético, así
  que prod siguió sirviendo bien y solo lo delataron los warnings de `nginx -t`.
- **En un guion remoto, el heredoc le gana a la tubería**: dentro de `ssh $HOST 'bash -s' <<'REMOTE'`,
  un `sudo cat archivo | python3 - <<'PY'` le da a Python el heredoc (su código) como stdin y la
  tubería se pierde: lee vacío y no da error. Pasar el contenido por archivo
  (`sudo cat archivo > "$tmp"; python3 - "$tmp" <<'PY'`) y probar el cuerpo del heredoc en local
  contra una copia antes de mandarlo.

```bash
KEY=~/.ssh/lightsail-emaus.pem; HOST=ubuntu@18.116.102.104
scp -i $KEY $HOST:/etc/nginx/sites-enabled/emaus /tmp/emaus-prod.conf   # 1. bajar el que corre
# 2. editar /tmp/emaus-prod.conf en local
scp -i $KEY /tmp/emaus-prod.conf $HOST:/tmp/nuevo.conf
ssh -i $KEY $HOST "sudo mkdir -p /etc/nginx/backups \
  && sudo cp /etc/nginx/sites-enabled/emaus /etc/nginx/backups/emaus.bak.\$(date +%Y%m%d_%H%M%S) \
  && sudo cp /tmp/nuevo.conf /etc/nginx/sites-enabled/emaus \
  && sudo nginx -t && sudo systemctl reload nginx"
```

`nginx -t` valida antes de recargar: si falla, nginx sigue sirviendo la configuración anterior.
El warning de `ssl_stapling ... no OCSP responder URL` es preexistente (certificado de Let's
Encrypt) y no indica problema.

## Cambiar la versión de Node

Con `deploy/lightsail/upgrade-node.sh`, nunca con `apt upgrade` a secas: `better-sqlite3` está
compilado para una sola versión mayor de Node, `pnpm install` no lo nota y el API no arranca. El
guion baja el binario ya compilado, porque compilarlo agota la memoria del servidor.

```bash
KEY=~/.ssh/lightsail-emaus.pem; HOST=ubuntu@18.116.102.104
scp -i $KEY deploy/lightsail/upgrade-node.sh $HOST:~/upgrade-node.sh
ssh -i $KEY $HOST "bash ~/upgrade-node.sh prepare 24.24.0"   # no cambia nada; prueba los módulos
ssh -i $KEY $HOST "bash ~/upgrade-node.sh switch"            # reinicia el API; si no responde, vuelve solo
ssh -i $KEY $HOST "bash ~/upgrade-node.sh rollback"          # vuelta atrás a mano
```

- Antes, la misma versión mayor en `node-version` de los tres workflows y el CI en verde.
- Las actualizaciones automáticas del servidor no incluyen el repositorio de Node: los parches de
  la misma versión mayor también se ponen a mano, con el mismo guion.
- Soporte de cada versión: `https://github.com/nodejs/Release` (Node 24, hasta abril de 2028).
- Ensayado el 2026-12-25 en una máquina local con Ubuntu 22.04 x64 y systemd, sin datos: cambio,
  despliegue posterior, reinicio, vuelta atrás y un cambio que falla.

## AWS CLI

Perfil `emaus` → cuenta `585853725478`:

```bash
aws sts get-caller-identity --profile emaus
aws s3 ls s3://emaus-media/backups/database/ --human-readable --profile emaus | tail -10
```

Bucket `emaus-media`, prefijos: `backups/database/` (cifrados con `age` desde el 2026-12-24), `avatars/`,
`retreat-memories/`, `public-assets/`, `documents/`.

## Backups de base de datos

Script `/var/www/emaus/backup-db.sh`, cron diario a las **3:00 AM** hora del servidor (UTC). Sube la
copia cifrada; para leer una, `scripts/db-backup-restore.sh` (skill `db-production-resilience` §6).

```bash
# Backup manual
ssh -i ~/.ssh/lightsail-emaus.pem ubuntu@18.116.102.104 "bash /var/www/emaus/backup-db.sh"
```

La DB de prod corre en **WAL**; un watchdog (`scripts/db-watchdog.sh`, cron cada minuto) detecta
locks de escritura colgados y reinicia el API.

> ⚠️ Para descargar la DB usa **`make db-pull`** (snapshot `.backup` consistente). **Nunca**
> `scp` ni `cp` del `.sqlite` vivo — corrompe la copia.

Para operar la DB de prod más allá de esto (DB corrupta, `database is locked`, lock colgado,
watchdog, migración que no corre en prod) → skill **`db-production-resilience`**.
