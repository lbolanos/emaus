# Research: servidor MCP

> Estado del código verificado contra `433e214a` (master, 2026-12-08). Las anclas son
> `archivo` + función; sin números de línea. Lo externo (§5) viene de búsquedas web del
> 2026-12-08 y **no** de leer las páginas completas: va marcado como «por verificar en M0».

## 1. Cómo autentica y autoriza el API hoy

- **Sesión por cookie, no JWT.** `apps/api/src/index.ts` monta `express-session` con store
  TypeORM, `passport.initialize()` y `passport.session()`. Cookie `httpOnly`, `secure` en prod,
  **`sameSite: 'strict'`**, rolling, con techo absoluto en
  `middleware/sessionExpiry.ts` (`enforceAbsoluteSessionExpiry`).
  El `CLAUDE.md` raíz dice «JWT-based with refresh tokens»; el código no lo hace. No existe
  hoy ningún mecanismo de token de API para usuarios (búsqueda de `bearer`, `apiToken`,
  `personalAccessToken` en `apps/api/src`: solo aparece en integraciones salientes).
- **`isAuthenticated`** (`middleware/isAuthenticated.ts`) es `req.isAuthenticated()` de
  passport. Varias rutas lo aplican con `router.use(isAuthenticated)`; `shirtTypeRoutes` lo
  hace sin prefijo y afecta a todo lo montado después en `routes/index.ts`.
- **RBAC** en `middleware/authorization.ts`:
  - `AuthorizationService.getUserPermissions(userId)` → `{ permissions, roles, retreats }`,
    cacheado en `performanceOptimizationService`.
  - `getUserPermissionsForRetreat(userId, retreatId)` → lo mismo acotado a un retiro, con
    `retreatSpecificRole`. Es la fuente natural para `whoami` (R9).
  - `hasRetreatAccess` (superadmin pasa siempre; exige `user_retreats.status = 'active'`).
  - Guards de ruta: `requirePermission`, `requireCriticalPermission`, `requireRetreatAccess`
    (params/body/query), `requireRetreatRole`, `requireRetreatCreator`,
    `requireRetreatAccessOrCreator`; y dentro de controllers `ensureRetreatAccess` y
    `filterByRetreatAccess`.
- **Los permisos viven en la base**, no solo en `packages/types/src/permissions.ts`: el
  catálogo TS (`RESOURCES`) lista 13 recursos, la tabla `permissions` de dev tiene 24
  (`schedule`, `santisimo`, `preRetreatTask`, `shirtType`, `retreatPreparation`, `telemetry`,
  `system`, …). Para el MCP la fuente de verdad es la base vía `AuthorizationService`.
- **Roles** (`permissions.ts`): globales `superadmin`, `region_admin`, `regular`; de retiro
  `admin`, `treasurer`, `logistics`, `communications`, `regular_server`. Nota: el `CLAUDE.md`
  raíz habla de «Coordinator/Viewer», que no existen en el código.
- **Campos sensibles**: `SENSITIVE_HEALTH_FIELDS` (`permissions.ts`) — el API los quita de las
  respuestas y rechaza su escritura sin `participant:health`. Lo aplican controllers y
  services de participantes, mesas, camas y bandeja de WhatsApp.
- **CSRF** (`middleware/csrfAlternative.ts`, `routeCsrf.ts`): token guardado en la sesión,
  validado en métodos no seguros; lista de exclusiones por prefijo en `routes/index.ts`.
  Depende de `req.session`: una request sin cookie no tiene token que comparar.
- **Auditoría**: `requestContextMiddleware` puebla `auditContext` (AsyncLocalStorage) con
  `userId`, `ip`, `userAgent` y datos de idempotencia; `domainAuditService` lo lee. La entidad
  `DomainAuditLog` tiene `metadata` (texto) pero ningún campo de canal u origen.
- **Rate limit**: `apiLimiter` en `/api`, 300/min **por IP** (`middleware/rateLimiting.ts`).
  `app.set('trust proxy', 1)`.

## 2. Jessy: el precedente dentro del repo

`services/aiChatService.ts` (`createChatStream`) define 28 tools en línea con el AI SDK
(`streamText`), para retiros (participantes, pagos, mesas, camas, inventario,
responsabilidades, palancas, cumpleaños) y comunidades. Rasgos que importan aquí:

- Las tools llaman a services y repositorios directamente, y llevan **su propia** verificación
  de acceso (`verifyRetreatAccess`, `verifyCommunityAdminAccess`), paralela a los guards de
  las rutas REST. Son dos implementaciones de la misma regla que hay que mantener iguales a
  mano: es justo lo que D2 evita.
- Los esquemas son `jsonSchema` literales, no zod; las descripciones están en español.
- Tests en `tests/services/aiChat*.simple.test.ts` (3 archivos).
- Los nombres y descripciones de esas tools son buen punto de partida para el catálogo MCP.

## 3. Dónde vive la lógica

Controllers grandes (`participantController` ~1200 líneas, `retreatController` ~790,
`paymentController` ~540): validación de entrada, chequeos de acceso por recurso, filtrado de
campos sensibles y composición de respuesta están ahí, no solo en services. Los eventos
realtime (`realtime.ts`) se emiten desde 3 controllers y 7 services. Consecuencia: un cliente
que llame a los services salteándose el controller pierde parte del comportamiento. Por eso el
loopback HTTP (D2) y no la llamada directa.

## 4. Superficie REST que respalda el catálogo

Guards **a nivel de ruta** (un guard ausente aquí no significa que no exista: varios
controllers validan acceso al retiro por dentro con `ensureRetreatAccess`).

| Área | Archivo de rutas | Lectura | Escritura |
| --- | --- | --- | --- |
| Retiro | `retreatRoutes` | `retreat:read` | `retreat:update` |
| Participantes | `participantRoutes` | `participant:list` / `:read` | `participant:update` (+ acceso al retiro en check-in, confirmación, teléfonos) |
| Historial / bolsa / playera | `retreatParticipant.routes` | `participant:read` | `participant:update` |
| Mesas | `tableMesaRoutes` | `table:list` / `:read` | `table:update` (líderes, caminantes, rebalanceo) |
| Camas | `retreatBedRoutes` | `house:read` | `house:update` (asignar, auto-asignar) |
| Pagos | `paymentRoutes` | `payment:read` / `:list` | `payment:create` / `:update` |
| Deudas | `participantDebtRoutes` | `payment:read` | `payment:create` / `:update` |
| Responsabilidades | `retreatResponsabilityRoutes` | `responsability:read` / `:list` | `responsability:assign` / `:unassign` / `:update` |
| Minuto a Minuto | `retreatScheduleRoutes` | `schedule:read` | `schedule:manage` |
| Tareas pre-retiro | `retreatPreRetreatTaskRoutes` | `preRetreatTask:read` | `preRetreatTask:manage` |
| Equipos de servicio | `serviceTeamRoutes` | acceso al retiro | `retreat:update` |
| Playeras | `shirtTypeRoutes` | `shirtType:read`, `participant:read` | `shirtType:manage` |
| Inventario | `inventoryRoutes` | `retreatInventory:read` | `retreatInventory:update` / `:create` |
| Casas | `houseRoutes` | `house:read` / `:list` | (fuera de v1) |

El mapeo tool → endpoint exacto se fija en M2/M3 leyendo cada controller; la tabla de arriba
dice qué permiso gobierna cada área, no la firma de cada llamada.

## 5. Requisitos externos (por verificar en M0)

- **Claude como cliente.** Un conector remoto personalizado necesita OAuth con una de tres
  vías de registro: Client ID Metadata Documents (preferida), registro dinámico RFC 7591, o
  cliente pre-registrado pegado a mano. Callback de claude.ai:
  `https://claude.ai/api/mcp/auth_callback`. Claude Code admite además cabeceras estáticas.
  Fuente: <https://claude.com/docs/connectors/building/authentication>.
- **Especificación MCP de autorización.** Metadatos de recurso protegido (RFC 9728)
  obligatorios; `WWW-Authenticate` en el 401; parámetro `resource` (RFC 8707). Hay una
  revisión `2026-07-28` que, según los resúmenes, marca el registro dinámico como obsoleto en
  favor de los Client ID Metadata Documents. Hay que leerla entera antes de fijar endpoints.
  Fuente: <https://modelcontextprotocol.io/specification/latest/basic/authorization>.
- **SDK de TypeScript.** `@modelcontextprotocol/sdk` 1.x es línea de mantenimiento (vista
  1.32.x); existe una v2 repartida en paquetes (`@modelcontextprotocol/server`, `/express`,
  …). Decidir línea en M0. El 1.x pide `zod` como peer; el repo declara `^3.22.4` y el
  lockfile del checkout principal resuelve `3.25.76` (y `4.3.6` por otra dependencia).
  No está comprobado que el SDK elegido traiga helpers de servidor de autorización usables
  con almacenamiento propio; si no, los endpoints OAuth se escriben a mano (son cinco).

## 6. Datos para los criterios de aceptación

Consulta sobre una copia de solo lectura de la base de desarrollo (2026-12-08):

- `user_retreats` activos por rol: `admin` 28 filas / 18 usuarios, `communications` 9 / 8,
  `regular_server` 3 / 3, `logistics` 1 / 1. `treasurer`: solo 1 pendiente → sembrar.
- 2 usuarios con más de un rol de retiro activo (historia 4).
- Permisos por rol: `admin` 82, `logistics` 49, `communications` 30, `treasurer` 21,
  `regular_server` 9 (`participant:read`, `participant:list`, `table:read`, …; sin
  `table:update` ni `payment:*`), `superadmin` 88.
- 10 retiros, 51 usuarios.

## 7. Trampas del entorno que tocan este diseño

- **Cookie `SameSite=Strict` y el redirect de OAuth.** La navegación desde claude.ai hacia
  `/api/oauth/authorize` es cross-site: el navegador **no** manda la cookie de sesión, ni en
  los redirects encadenados. El endpoint de autorización no puede decidir si hay sesión. La
  pantalla de consentimiento tiene que ser una vista del SPA que, ya cargada en `emaus.cc`,
  llame al API por XHR (same-site, ahí sí viaja la cookie y aplica CSRF). Ver `plan.md` §3.
- **`/.well-known/` en nginx.** `nginx.conf` solo proxia `/api` al API; `location /` sirve el
  SPA, así que `/.well-known/oauth-*` hoy devolvería `index.html`. Hace falta un `location`
  nuevo. `nginx.conf` se aplica con los scripts de `deploy/aws/`, no con el deploy automático
  del push: es un paso manual en el servidor.
- **Bundle ESM de prod**: dependencia nueva → `rollupOptions.external` en
  `apps/api/vite.config.ts`; nada de `__dirname`/`require`/`import.meta` (CLAUDE.md).
- **Orden de routers**: lo nuevo se monta antes de `shirtTypeRoutes` en `routes/index.ts`.
- **Migraciones**: una sola, SQL plano, sin `@repo/types`.
- **Rate limit por IP**: el loopback sale de `127.0.0.1`; sin tratarlo, todos los usuarios de
  MCP compartirían un único cupo de 300/min.
- **Worktree**: sin `node_modules`; para levantar dev, skill `worktree-testing`.
- **Cloudflare**: `emaus.cc` está en DNS-only desde 2026-09-14, así que no hay proxy que
  bufferice o corte respuestas en streaming; el único intermediario es nginx.

## 9. Cómo envía WhatsApp la web (base de A3)

El servidor no manda WhatsApp: es un envío asistido, todo en el cliente.

- `apps/web/src/components/MessageDialog.vue` resuelve las variables con `replaceAllVariables`
  y avisa de las vacías con `findEmptyVariables` (ambas en `packages/utils/src/index.ts`),
  convierte el HTML a texto de WhatsApp con `convertHtmlToWhatsApp`
  (`apps/web/src/utils/message.ts`, **solo web**), arma el enlace con `buildWhatsAppSendLink`
  (`apps/web/src/utils/phone.ts`, **solo web**) y lo abre con `window.open`.
- `buildWhatsAppSendLink` produce `https://api.whatsapp.com/send?phone=<lada+dígitos>&text=…`.
  La lada sale del país de la ficha (`resolveCountryToIso` y las tablas de `@repo/types`),
  con México por defecto; sin dígitos devuelve `null`.
- El registro en el historial es una llamada aparte: `POST /participant-communications`
  (`participant:update`), con contacto, contenido, plantilla y audiencia.
- Varias variables no salen de la ficha: la fecha de la próxima reunión, el resumen de
  playeras, el enlace de guardia y las tareas del servidor se piden con llamadas extra antes
  de resolver. El MCP sería el **cuarto** camino de resolución (hoy hay tres: secuencias,
  manual y vista previa); R22 existe para que una variable que este camino no cubra falle
  en vez de salir literal.
- Las plantillas guardan HTML (correo) o texto plano (WhatsApp) en el mismo campo `message`;
  hay que discriminar antes de convertir.
- Otros cinco puntos de la web usan el mismo enlace (`WhatsAppSendQueue`,
  `ParticipantBalances`, `PaymentReceiptClaimsPanel`, `LettersShareDialog`,
  `MessageSequencesView`): mover la función a un paquete compartido los toca a todos.

## 8. Lo que no se pudo comprobar

- Que `req.isAuthenticated()` de passport devuelva `true` con solo asignar `req.user` desde
  otro middleware (base de D4). Se confirma con un test en M1 antes de construir encima.
- El comportamiento exacto de claude.ai cuando el servidor anuncia a la vez CIMD y registro
  dinámico, y qué revisión de la spec negocia hoy.
- Si el cuerpo de respuesta en streaming (SSE) atraviesa bien el `location /api` actual de
  nginx. El modo sin estado con respuestas JSON lo evita; se prueba en M6.
