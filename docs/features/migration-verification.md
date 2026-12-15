# Verificación de migraciones al arrancar

> Qué hace el API con las migraciones antes de empezar a escuchar, dónde busca
> sus archivos y qué lo detiene. El pipeline del despliegue y las trampas de
> las migraciones de datos están en `db-resilience-incident-2026-06-04.md` y
> en `db-watchdog.md`.

## Al arrancar

Antes de escuchar, el API verifica la cadena de migraciones
(`apps/api/src/database/migration-verifier.ts`): compara los archivos con la tabla
`migrations` y, con `MIGRATIONS_AUTO_RUN=true`, corre las pendientes.

**Dónde busca los archivos** (`migration-chain-location.ts`):

- desde el bundle compilado, primero **junto a él** (`apps/api/dist/migrations/sqlite`)
  y luego en el directorio de trabajo;
- desde el código fuente (`pnpm --filter api migration:run`, el servidor de desarrollo),
  primero en el directorio de trabajo y luego junto al gestor.

Que el bundle mire junto a sí mismo hace que arranque igual desde cualquier carpeta.
Antes solo miraba el directorio de trabajo.

## Qué detiene el arranque

Con `MIGRATIONS_WARN_ONLY=true` —así corre producción— una verificación con errores no
detiene el arranque: «Too many pending migrations» queda como aviso.

Hay un caso que sí lo detiene, aun con warn-only: **no encontrar los archivos de
migraciones, o encontrar la carpeta vacía o ilegible, en una base que ya registra
migraciones.** Sin archivos con qué comparar, nada puede afirmarse sobre el esquema, y
arrancar sería servir código nuevo sobre un esquema viejo. El proceso sale con código 1 y
el log dice:

```
Migration files not found (looked in: <ruta 1>; <ruta 2>) while 164 migrations are already recorded in "migrations".
```

Hasta el 2026-12-14 ese caso se tomaba como «nada pendiente»: el API levantaba sin quejarse
sobre la base tal como estuviera. Lo destapó el arnés de pruebas del MCP, cuando un servidor
de prueba arrancó con 85 de 164 migraciones aplicadas. Una base sin ninguna migración
registrada sigue arrancando igual que antes.

El mismo error hace fallar a `migration:run`, así que un despliegue con la cadena incompleta
se aborta antes de reiniciar pm2.

## Si el API no arranca con «Migration files not found»

1. En el log quedan las rutas buscadas: confirmar que `apps/api/dist/migrations/sqlite`
   existe en el servidor y tiene los `.js` de la cadena.
2. En producción el proceso arranca desde `apps/api` (`apps/api/env-wrapper.sh` hace el cambio
   de carpeta), así que ambas rutas apuntan al mismo lugar.
3. Subir de nuevo el `dist` completo o relanzar el despliegue. No se toca la base: el proceso
   se detiene antes de aplicar nada.

## Pruebas

- `apps/api/src/database/__tests__/migration-chain-location.test.ts`: dónde se busca, en cada
  caso, y qué cuenta como «no encontrado».
- `apps/api/src/tests/database/missingMigrationChain.setup.test.ts`: el bundle real sin su
  cadena, sobre una base ya migrada y con warn-only, sale con código 1; con la cadena
  devuelta, arranca.
