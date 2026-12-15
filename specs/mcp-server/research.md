# Research: servidor MCP

> Estado del código verificado contra `433e214a` (master, 2026-12-08). Las anclas son
> `archivo` + función; sin números de línea. Lo externo (§5) se verificó leyendo las páginas
> completas y con un prototipo (§10).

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

## 5. Requisitos externos (verificados el 2026-12-08)

Leídas completas las páginas de la revisión `2026-07-28` de la especificación MCP
(autorización, descubrimiento del servidor de autorización, registro de clientes, transportes,
versionado) y la guía de autenticación de conectores de Claude. Los paquetes del SDK se
instalaron en una carpeta desechable y se ejecutó un prototipo (§10).

**Protocolo**

- La revisión vigente es `2026-07-28` y **no tiene sesión**: cada request lleva su versión y
  sus capacidades en `_meta` y en cabeceras (`MCP-Protocol-Version`, `Mcp-Method`). Las
  revisiones hasta `2025-11-25` usan el saludo `initialize`. Un servidor puede atender las dos
  eras a la vez («dual-era»); un cliente antiguo no puede hablar con un servidor solo moderno.
- La autorización es opcional en el protocolo; si se usa, el servidor MCP debe publicar los
  metadatos de recurso protegido (RFC 9728) con `authorization_servers`, y responder 401 con
  `WWW-Authenticate: Bearer resource_metadata="…", scope="…"`. Scope insuficiente → 403 con
  `error="insufficient_scope"`.
- Metadatos del servidor de autorización (RFC 8414) en
  `/.well-known/oauth-authorization-server` cuando el emisor no tiene ruta. El campo `issuer`
  debe ser idéntico a la URL con la que se construyó la consulta.
- Registro de clientes: Client ID Metadata Documents es lo recomendado; el registro dinámico
  quedó **obsoleto** en esta revisión (se conserva solo por compatibilidad).
- `resource` (RFC 8707) obligatorio en la petición de autorización y en la de token; el
  servidor MCP debe validar que el token se emitió para él. El token nunca va en la URL.
- El servidor de autorización debería incluir `iss` en la respuesta de autorización y
  anunciarlo con `authorization_response_iss_parameter_supported: true`.

**Claude como cliente** (aplica a claude.ai, Desktop, móvil, Claude Code y Cowork)

- Tres formas de autenticarse ante un servidor remoto: OAuth, **credencial estática en una
  cabecera** (la escribe una vez quien añade el conector; disponible en conectores
  personalizados de todos los planes) o sin autenticación.
- Advertencia de la propia guía sobre la credencial estática: en planes Team y Enterprise la
  añade un Owner y **todos los miembros de la organización envían la misma clave**. No
  identifica a la persona en ese caso.
- OAuth: Claude usa Client ID Metadata Documents solo si los metadatos del servidor de
  autorización anuncian `client_id_metadata_document_supported: true` **y** `"none"` en
  `token_endpoint_auth_methods_supported`; si no, cae a registro dinámico.
- PKCE `S256` en toda petición; hay que anunciar `code_challenge_methods_supported: ["S256"]`.
- Callbacks: las apps alojadas usan exactamente `https://claude.ai/api/mcp/auth_callback`;
  Claude Code usa `http://localhost:<puerto>/callback` y `http://127.0.0.1:<puerto>/callback`
  con puerto variable, así que la comparación ignora el puerto en esos dos hosts.
- Scopes: Claude pide los del parámetro `scope` del 401; añade `offline_access` si el servidor
  de autorización lo lista en `scopes_supported`, para obtener refresh token.
- `resource` del documento de metadatos debe ser **idéntico** a la URL que el usuario escribe
  en Claude, ruta incluida. Claude solo usa la primera entrada de `authorization_servers`.
- El endpoint de token recibe `application/x-www-form-urlencoded` (el API hoy solo monta
  `express.json`). Refresh inválido → error `invalid_grant`. Refresh rotativo para clientes
  públicos.
- Tiempos: 10 s para descubrimiento, registro y token; 30 s para refresh.
- El tráfico de las apps alojadas sale de `160.79.104.0/21`; Claude Code sale de la máquina
  del usuario, así que no se puede restringir por IP.

**SDK de TypeScript**

- `@modelcontextprotocol/sdk` 1.32.2 es la línea de mantenimiento: implementa hasta
  `2025-11-25` y **no** tendrá `2026-07-28`. Depende de Express 5.
- La línea estable es la v2, en paquetes: `@modelcontextprotocol/server` 2.5.0 (implementa
  `2026-07-28`, Node ≥ 20, trae su propio zod 4), `@modelcontextprotocol/node` 2.1.2
  (adaptador para `IncomingMessage`/`ServerResponse`) y `@modelcontextprotocol/express` 2.0.2
  (opcional; acepta Express 4.18+).
- La v2 **no** trae un servidor de autorización: solo verificación de bearer y el router de
  metadatos de recurso. Los endpoints OAuth, si se hacen, son código propio.
- Los esquemas de entrada de las tools deben implementar Standard Schema **con** JSON Schema.
  El zod del repo (3.25.76) no lo hace ni por su subruta `zod/v4`; zod 4.3.6 sí. El lockfile
  ya resuelve zod 4.3.6 por otra dependencia.
- CI y build usan Node 20 (`.github/workflows/ci.yml`), que cumple el mínimo de la v2.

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
  MCP compartirían un único cupo de 300/min. *(Estaba anotado aquí y no se implementó hasta el
  2026-12-14, en la revisión de seguridad.)*
- **Worktree**: sin `node_modules`; para levantar dev, skill `worktree-testing`.
- **Cloudflare**: `emaus.cc` está en DNS-only desde 2026-09-14, así que no hay proxy que
  bufferice o corte respuestas en streaming; el único intermediario es nginx.

## 8. Cómo envía WhatsApp la web (base de A3)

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

## 9. Lo que no se pudo comprobar

> Estado al 2026-12-14, al reconciliar con lo construido: los cuatro puntos siguen abajo con su
> desenlace.

- Que `req.isAuthenticated()` de passport devuelva `true` con solo asignar `req.user` desde
  otro middleware (base de D4). Es el primer test de M1. **No se dependió de eso:**
  `bearerAuth` asigna también `req.isAuthenticated = () => true` para las peticiones con token.
- Qué era del protocolo habla hoy cada cliente de Claude. No importa para el diseño: el
  servidor atiende las dos (§10). **Sin comprobar cliente por cliente**; Claude Code se probó a
  mano el 2026-12-09 (M1.9).
- Un cliente real de Claude contra el servidor. El prototipo se probó con `curl`. Es la
  verificación manual de M1. **Hecho con Claude Code el 2026-12-09.** El conector de claude.ai
  (criterio 2) sigue sin probarse: exige URL pública.
- Si la respuesta en streaming atraviesa bien el `location /api` de nginx. Las respuestas a
  clientes de la era antigua salen como `text/event-stream` con `x-accel-buffering: no`
  (cabecera que nginx respeta para no bufferizar); se prueba en M6. **Pendiente en
  producción**, donde el MCP llega apagado: entra en la prueba de extremo a extremo del runbook
  (`docs/features/mcp-server.md`), con un cliente de la era anterior.

## 10. Prototipo (2026-12-08)

Carpeta desechable fuera del repo; Express 4.18, `@modelcontextprotocol/server` 2.5.0,
`@modelcontextprotocol/node` 2.1.2, zod 3.25.76 como `zod` y zod 4.3.6 con el alias `zod4`.
Un servidor con `createMcpHandler(factory, { responseMode: 'json' })` envuelto en
`toNodeHandler`, montado en `/api/mcp` detrás de un middleware que pone `req.auth`.

| Prueba | Resultado |
| --- | --- |
| Request sin token | 401 con `WWW-Authenticate` (lo responde el middleware propio) |
| Cliente antiguo: `initialize` con `2025-11-25` | 200, negocia `2025-11-25`, sin sesión |
| Cliente antiguo: `tools/list` y `tools/call` sin `initialize` previo | 200; respuesta en `text/event-stream` |
| Cliente moderno: `tools/list` y `tools/call` con `_meta` y cabeceras | 200; respuesta JSON |
| `GET /api/mcp` | 405 |
| La fábrica recibe `authInfo` y la era en cada request | Sí: una tool registrada solo si el token trae `emaus:write` aparece solo con ese token |
| Esquema con `zod/v4` de zod 3.25.76 | No sirve: le falta `~standard.jsonSchema` |
| Esquema con zod 4.3.6 | Sirve; `tools/list` publica el JSON Schema |
| `annotations` (`readOnlyHint`, `destructiveHint`) | Se publican en `tools/list` |

Conclusiones que entran al plan: la v2 corre sobre el Express 4 del repo; es dual-era y sin
estado sin código extra; el filtrado de `tools/list` por usuario (R10) sale de registrar las
tools dentro de la fábrica; los esquemas de las tools usan zod 4 por alias.

*(2026-12-14: de esas conclusiones, R10 no se implementó —con A1 no oculta nada—; y las
funciones de WhatsApp y teléfono que §8 marca como «solo web» pasaron a `packages/utils` en
M5.5, con un `convertHtmlToWhatsApp` sin DOM para el servidor y el de siempre en la web, M5.6.)*
