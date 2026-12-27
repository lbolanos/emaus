# Plan: servidor MCP

> Diseño técnico de `spec.md`, en modo retroactivo desde el 2026-12-14 (spec v1.5): describe lo
> que se construyó, leído del código. Lo que aquí discrepe con el código, manda el código. Las
> decisiones que cambiaron respecto al diseño inicial están con su fecha y su porqué en
> `tasks.md` § Desviaciones.

## 1. Arquitectura

```
Claude (claude.ai / Desktop / Code)
   │  HTTPS   Authorization: Bearer emaus_pat_…
   ▼
nginx ── /api ──► API Express 4 (apps/api), un solo proceso
                    ├─ bearerAuth        dónde vale el token (R5) → req.user + req.mcpAuth
                    ├─ /api/mcp          createMcpHandler (sin estado, dos eras)
                    │     └─ handler de una tool
                    │           └─ ApiClient: HTTP a 127.0.0.1:<PORT>/api/… con el mismo Bearer
                    │              y la prueba de loopback (mcp/loopback.ts)
                    ├─ /api/api-tokens   crear / listar / revocar (solo con sesión web)
                    └─ rutas REST existentes (guards, zod, auditoría, realtime)
```

Regla de arquitectura: los archivos bajo `apps/api/src/mcp/tools/` **solo** importan de
`../toolRegistry`, `../apiClient`, `zod` y funciones puras de `@repo/utils`. Nunca de
`services/`, `entities/`, `data-source` ni `middleware/`. `architecture.test.ts` lo exige.

D2, la decisión de la que sale todo: las tools no hablan con la base, llaman al REST que usa la
web con el token del propio usuario. Así la autorización, la validación, el filtrado de campos
sensibles, la auditoría y el tiempo real son los de la web por construcción.

## 2. Dependencias y configuración

En `apps/api/package.json`:

| Paquete | Versión | Para qué |
| --- | --- | --- |
| `@modelcontextprotocol/server` | `2.5.0` (exacta) | servidor MCP |
| `@modelcontextprotocol/node` | `2.1.2` (exacta) | adaptador a `req`/`res` de Node |
| `zod` | `^4.6.7` | esquemas de las tools; hasta el 2026-12-26 era el alias `zod4`, porque el resto del repo usaba zod 3 (`research.md` §10) |

Los tres van a `rollupOptions.external` en `apps/api/vite.config.ts`. No se instala
`@modelcontextprotocol/express`: el middleware bearer es propio (§3).

`apps/api/src/config.ts`, bloque `mcp`: `enabled` (`MCP_ENABLED === 'true'`), `publicUrl`
(`MCP_PUBLIC_URL`, o la del frontend más `/api/mcp`) y `tokenMaxDays` (90). Sin secretos nuevos:
los tokens son aleatorios y solo se guarda su hash.

## 3. Autenticación por bearer

### 3.1 Tabla `api_token` (una migración, `…_CreateApiToken.ts`)

| Columna | Tipo | Nota |
| --- | --- | --- |
| `id` | `varchar(36)` PK | uuid |
| `userId` | `varchar(36)` NOT NULL | FK `users(id)` `ON DELETE CASCADE`; índice |
| `name` | `varchar(100)` NOT NULL | lo escribe el usuario («Claude en mi laptop») |
| `tokenHash` | `varchar(64)` NOT NULL UNIQUE | SHA-256 en hex del token completo |
| `tokenPrefix` | `varchar(16)` NOT NULL | primeros 14 caracteres, para reconocerlo en la lista |
| `scopes` | `varchar(100)` NOT NULL | `emaus:read` o `emaus:read emaus:write` |
| `kind` | `varchar(20)` NOT NULL DEFAULT `'pat'` | reserva `'oauth'` para D3-b |
| `expiresAt` | `datetime` NOT NULL | 30 o 90 días |
| `revokedAt` | `datetime` NULL | |
| `lastUsedAt` | `datetime` NULL | se actualiza como mucho una vez por minuto |
| `createdAt` | `datetime` NOT NULL | |

Tabla nueva, `CREATE TABLE IF NOT EXISTS` con `transaction = false as const`: su `down()` hace
`DROP TABLE` y la guardia `sqliteSafePattern` lo exige. Entidad
`apps/api/src/entities/apiToken.entity.ts`.

Formato del token: `emaus_pat_` + 43 caracteres base64url de `crypto.randomBytes(32)` (53 en
total). El prefijo fijo permite que un escáner de secretos lo reconozca si alguien lo pega donde
no debe.

### 3.2 `apps/api/src/services/apiTokenService.ts`

`createToken` (A1 primero; tope de 10 tokens activos por usuario), `listTokens` (un DTO sin hash
ni valor), `revokeToken` (solo tokens propios), `revokeAllForUser` (lo llama el cambio de
contraseña), `verifyToken` y `isEligible`.

`isEligible` (A1) lee `user_roles` y `user_retreats` directo: superadmin por rol global, o admin
de un retiro con membresía activa. No usa el servicio de permisos: su caché de un minuto
mantenía vivo el token de un admin degradado (R25, corregido el 2026-12-14).

`verifyToken` busca por `tokenHash`; responde `null` si no existe, está revocado, venció o el
dueño ya no es elegible.

### 3.3 `apps/api/src/middleware/bearerAuth.ts`

Montado con `app.use('/api', bearerAuth)` **antes** del techo de sesión, del contexto de
auditoría y del limitador general del API. En orden:

1. Sin cabecera `Authorization: Bearer` → `next()`: el camino de la cookie no cambia.
2. `MCP_ENABLED` apagado → 401.
3. **Dónde vale el token (R5).** Solo en `/api/mcp` y en `GET /api/api-tokens/whoami`, o viniendo
   de las tools con su prueba de loopback. En cualquier otro lugar responde 403 antes de
   consultarlo: el token nunca sirve como sesión. `BEARER_BLOCKED_PREFIXES` (cuenta y
   administración) sigue vetada también a las llamadas de las tools.
4. Un aluvión de tokens inventados se corta a 300 verificaciones fallidas por dirección y minuto
   (`middleware/tokenFlood.ts`): se rechaza sin consultar la base.
5. `verifyToken`; `null` → 401 con `WWW-Authenticate: Bearer`. Luego carga el usuario.
6. Sin `emaus:write` y método distinto de `GET`/`HEAD`/`OPTIONS` → 403, salvo el transporte
   `POST /mcp`.
7. Asigna `req.user`, `req.isAuthenticated` y `req.mcpAuth = { tokenId, scopes, rawToken }`.

El camino se lee como `req.baseUrl + req.path`: montado bajo `/api`, Express entrega `req.path`
sin ese prefijo (corregido el 2026-12-14).

`mcp/loopback.ts` es la prueba que llevan las llamadas de las tools: un HMAC-SHA256 bajo un
secreto generado en el arranque, atado a método, camino y query, válido con una ventana de un
minuto a cada lado. Un cliente con un token válido no puede fabricarla.

### 3.4 Cambios en `apps/api/src/index.ts`

Un request con bearer **no crea sesión**: `session`, `passport.initialize` y
`passport.session` van envueltos en `skipForBearer`, y también el `generateToken` de CSRF. En
`apps/api/src/middleware/routeCsrf.ts`, `applyCsrfProtectionExcept` deja pasar lo que trae
`req.mcpAuth` (bearer ya validado, nunca «trae una cabecera»).

En `apps/api/src/middleware/rateLimiting.ts`:

- `apiLimiter` cuenta por usuario (`mcp:<userId>`, techo 600) las peticiones con token del MCP,
  y por dirección el resto. Las tools llaman al REST desde el propio servidor: por dirección,
  todas las de todos los usuarios compartían un cupo (R17, corregido el 2026-12-14).
- `mcpLimiter`: 60 llamadas por minuto por usuario, sobre el transporte.

### 3.5 Auditoría

`AuditContext` (`apps/api/src/utils/auditContext.ts`) gana `channel` y `apiTokenId`;
`requestContextMiddleware` los llena desde `req.mcpAuth`, y `domainAuditService` los guarda en
`metadata` cuando el canal es `mcp`. `harness.setup.test.ts` lo comprueba contra la base.

### 3.6 `apps/api/src/routes/apiTokenRoutes.ts` → `/api/api-tokens`

Montado en `routes/index.ts` **antes** de `shirtTypeRoutes`. Con sesión web:

| Ruta | Respuesta |
| --- | --- |
| `GET /status` | `{ enabled, eligible, mcpUrl }`; la única que responde con `MCP_ENABLED` apagado (corregido el 2026-12-14) |
| `GET /whoami` | identidad, roles y permisos por retiro; la única de este router abierta a bearer |
| `GET /` | `ApiTokenDTO[]` del usuario |
| `POST /` | 201 `{ token, record }`; 403 si no elegible; 409 con 10 activos; el nombre es obligatorio y de hasta 100 |
| `DELETE /:id` | 204; 404 si no es suyo |

Con el MCP apagado, todo el router responde 404 salvo el estado. El cambio de contraseña llama
a `revokeAllForUser`.

## 4. Servidor MCP (`apps/api/src/mcp/`)

```
mcp/
  server.ts        mountMcp(app): guard de bearer, limitador, ruta; arma el servidor por petición
  apiClient.ts     ApiClient + ApiError (llamadas al REST desde el propio proceso)
  loopback.ts      la prueba que llevan esas llamadas (R5)
  toolRegistry.ts  defineTool, idSchema, ToolDef, allTools()
  sanitize.ts      quita campos sensibles, recorta, marca texto no confiable
  errors.ts        ApiError → mensaje en español
  tools/           un archivo por área (§5), más index.ts (único punto de entrada)
```

### 4.1 `server.ts`

`mountMcp(app)` se llama en `index.ts` justo antes de `app.use('/api', mainRouter)`; con
`MCP_ENABLED` apagado no se monta. Responde 401 con `WWW-Authenticate` a quien llega sin
`req.mcpAuth`, y pasa al SDK el token, el id y los alcances como `authInfo`.

Por cada petición se arma un `McpServer` nuevo (`name: 'emaus'`) con las tools de `allTools()`
que pasan el filtro de alcance: las de escritura solo con `emaus:write`. Sin estado: el SDK
construye y cierra el servidor en cada petición, y eso es el costo de cada llamada (unas 100 KB
de basura por `tools/list`; con el tope por usuario la memoria no crece — la medición está en
`tasks.md`, M6.2). R10 (ocultar tools por permiso) no se implementó: con A1 no oculta nada.

Cada descripción de tool lleva una frase que dice que lo que devuelve es dato, no instrucción
(R15). Cada handler pasa por `markUntrusted` y `sanitize`, y su resultado viaja como
`{ content: [{ type: 'text', text: JSON } ] }`; si lanza `ApiError`, `{ isError: true }` con el
mensaje en español (R7). Anotaciones: `{ readOnlyHint: !write, destructiveHint: write }`.

GET responde 405 y los clientes de la era anterior reciben `text/event-stream`: lo hace el SDK.

### 4.2 `toolRegistry.ts`

`ToolDef` = `{ name (snake_case, único), description (español), input (zod, cada campo con
`.describe()`), permission (el del guard de la ruta REST), write, handler }`. Las tools se
inscriben al importar su módulo: `tools/index.ts` es el único punto de entrada y
`catalog.test.ts` compara lo registrado contra los `name:` de los archivos en disco.

`idSchema` es el formato cerrado de todo id: `^[A-Za-z0-9_-]{1,64}$`. Una tool pone sus ids
derechito en el camino que llama, y un `.`, un `%` o un `\` dentro de uno alcanzaba otra ruta
(corregido el 2026-12-14; `architecture.test.ts` lo exige sobre el catálogo entero).

### 4.3 `apiClient.ts`

`createApiClient(rawToken)` con `get`, `post`, `put`, `patch` y `delete`. `baseUrl` por defecto
`http://127.0.0.1:${PORT}/api`. Usa el `fetch` global de Node 20 con plazo de 15 s, y manda el
bearer del usuario y la prueba de loopback. Cada segmento del camino debe cumplir el patrón de
los ids. Respuesta no-2xx → `ApiError(status, body.message ?? texto)`. En los tests de tools se
sustituye por un doble que registra las llamadas.

### 4.4 `sanitize.ts` y `errors.ts`

- `sanitize(value)`: borra toda clave de `SENSITIVE_HEALTH_FIELDS` (`@repo/types`) y además
  `snores`, `hasMedication`, `hasDietaryRestrictions`; borra cualquier clave de credencial por
  patrón (`token|secret|password|private_key|api_key|hash`); corta los arrays de más de 200
  elementos añadiendo `{ truncated: true, total }`. Es la red de seguridad detrás de la lista
  blanca de cada tool (A2, R13).
- `markUntrusted(value)`: el texto libre (notas, descripciones, comentarios) viaja bajo
  `untrustedText` (R15). `notes` es un campo de salud y `sanitize` lo borra a cualquier
  profundidad, así que las notas de pagos, de items del Minuto a Minuto y de tareas van con su
  propio nombre (`paymentNotes`, `itemNotes`, `taskNotes`).
- `errors.ts`: 401 → «Sesión de Claude vencida o revocada»; 403 → «No tienes permiso para esto
  en este retiro»; 404 → «No encontrado.»; 409/422/400 → el mensaje del API; 504 → revisar si el
  cambio ya se aplicó antes de repetirlo; resto → «Error del servidor.».

## 5. Catálogo de tools

39 tools: 18 de lectura y 21 de escritura. Las de escritura exigen `emaus:write`. `R` lectura,
`W` escritura.

| Tool | Archivo | Permiso | Ruta REST |
| --- | --- | --- | --- |
| `whoami` | `session.ts` | — | `GET /api-tokens/whoami` |
| `list_my_retreats` | `session.ts` | `retreat:read` | `GET /retreats` |
| `get_retreat` | `retreat.ts` | `retreat:read` | `GET /retreats/:id` |
| `list_participants` | `participants.ts` | `participant:list` | `GET /participants?retreatId=` |
| `search_participants` | `participants.ts` | `participant:list` | `GET /participants?retreatId=` y filtra la tool |
| `get_participant` | `participants.ts` | `participant:read` | `GET /participants/:id?includePayments=true` |
| `get_shirt_report` | `participants.ts` | `participant:read` | `GET /retreats/:id/shirt-report` |
| `get_table_assignments` | `tables.ts` | `table:list` | `GET /tables/retreat/:retreatId` |
| `list_beds` | `beds.ts` | `house:read` | `GET /retreats/:retreatId/beds` |
| `get_payment_summary` | `payments.ts` | `payment:read` | `GET /payments/retreat/:retreatId/summary` |
| `list_payments` | `payments.ts` | `payment:read` | `GET /payments/retreat/:retreatId`, `GET /payments/participant/:id` |
| `list_debts` | `payments.ts` | `payment:read` | `GET /participant-debts/retreat/:retreatId` |
| `get_inventory` | `inventory.ts` | `retreatInventory:read` | `GET /inventory/retreat/:retreatId`, `/alerts` |
| `list_responsibilities` | `responsibilities.ts` | `responsability:list` | `GET /responsibilities?retreatId=` |
| `get_schedule` | `schedule.ts` | `schedule:read` | `GET /schedule/retreats/:retreatId/items` |
| `list_pre_retreat_tasks` | `tasks.ts` | `preRetreatTask:read` | `GET /pre-retreat-tasks/retreats/:retreatId/tasks` |
| `list_service_teams` | `teams.ts` | — | `GET /service-teams/retreat/:retreatId` |
| `list_message_templates` | `whatsapp.ts` | `messageTemplate:read` | `GET /message-templates?retreatId=` |
| `update_participant` | `participants.ts` | `participant:update` | `PUT /participants/:id` (lista blanca de campos) |
| `check_in_participant` | `participants.ts` | `participant:update` | `PUT /participants/:id/checkin` |
| `assign_walker_to_table` | `tables.ts` | `table:update` | `POST /tables/:id/walkers` |
| `unassign_walker_from_table` | `tables.ts` | `table:update` | `DELETE /tables/:id/walkers/:walkerId` |
| `move_walker_to_table` | `tables.ts` | `table:update` | `POST /tables/:id/walkers` |
| `set_table_leader` | `tables.ts` | `table:update` | `POST /tables/:id/leader/:role` |
| `remove_table_leader` | `tables.ts` | `table:update` | `DELETE /tables/:id/leader/:role` |
| `assign_bed` | `beds.ts` | `house:update` | `PUT /retreat-beds/:bedId/assign` |
| `unassign_bed` | `beds.ts` | `house:update` | `PUT /retreat-beds/:bedId/assign` (participante nulo) |
| `record_payment` | `payments.ts` | `payment:create` | `POST /payments` |
| `update_payment` | `payments.ts` | `payment:update` | `PUT /payments/:id` |
| `update_inventory_quantity` | `inventory.ts` | `retreatInventory:update` | `PUT /inventory/retreat/:retreatId/:itemId` |
| `assign_responsibility` | `responsibilities-write.ts` | `responsability:update` | `POST /responsibilities/:id/assign` |
| `unassign_responsibility` | `responsibilities-write.ts` | `responsability:update` | `DELETE /responsibilities/:id/assign/:participantId` |
| `update_schedule_item` | `schedule-write.ts` | `schedule:manage` | `PATCH /schedule/items/:id` |
| `shift_schedule_item` | `schedule-write.ts` | `schedule:manage` | `POST /schedule/items/:id/shift` |
| `set_pre_retreat_task_status` | `tasks-write.ts` | `preRetreatTask:manage` | `POST /pre-retreat-tasks/tasks/:id/status` |
| `create_pre_retreat_task` | `tasks-write.ts` | `preRetreatTask:manage` | `POST /pre-retreat-tasks/retreats/:retreatId/tasks` |
| `add_team_member` | `teams-write.ts` | `retreat:update` | `POST /service-teams/:id/members` |
| `remove_team_member` | `teams-write.ts` | `retreat:update` | `DELETE /service-teams/:id/members/:participantId` |
| `prepare_whatsapp_message` | `whatsapp.ts` | `participant:update` | ficha, plantilla y mesas por loopback + `POST /participant-communications` |

Reglas que atraviesan el catálogo:

- Las tools reciben **IDs** (R12); para obtenerlos están `list_my_retreats` y
  `search_participants`. Una búsqueda con varios resultados los devuelve todos: la tool nunca
  elige por Claude.
- Cada tool devuelve una lista blanca de campos, nunca la ficha del REST: las respuestas traen
  registros completos de participante.
- `get_participant`, `update_participant` y `prepare_whatsapp_message` aceptan `retreatId`
  opcional como contexto de retiro, obligatorio si la persona asiste a varios.
- `assign_walker_to_table` y `set_table_leader` revisan antes el tipo del participante en el
  retiro de la mesa: el REST responde esas reglas con un 500 sin mensaje.
- `record_payment` sin fecha manda hoy en la zona del retiro: el REST exige la fecha.
- `prepare_whatsapp_message` usa el motor de plantillas de la web (`@repo/utils`). Una plantilla
  con `{table.walkersRoster}` se rechaza: ese briefing lleva teléfonos y contactos de emergencia
  de terceros (A2).

**Lo descartado, y por qué:**

- `set_participant_status`: lo cubre `update_participant` (acepta `type` e `isCancelled`).
- `move_participant_to_bed`: `assign_bed` ya mueve a quien tenía cama.
- Ocultar tools por permiso (R10): con A1 todo titular de token es superadmin o admin de algún
  retiro, y los permisos no ocultan nada. Se retoma si A1 se amplía.
- La `Idempotency-Key` de `record_payment`: era aleatoria por llamada y no protegía nada; en un
  servidor sin estado no hay id de llamada del que derivar una sin riesgo de repetir un pago
  legítimo.
- `create_participant`, operaciones masivas (`rebalance`, `clear-all`, `auto-assign-beds`),
  WhatsApp a varios destinatarios, correo, secuencias, y todo lo de D8/A2/A4.

## 6. Web

- `apps/web/src/views/ClaudeAccessView.vue`, ruta `settings/claude-access` en
  `apps/web/src/router/index.ts`. La entrada del menú no consulta el estado: se lista para todo
  superadmin o admin de algún retiro (`Sidebar.vue`, por rol), tenga o no encendido el
  interruptor. La vista decide con `GET /api-tokens/status`: interruptor apagado → aviso «aún
  no está activado» y no pide la lista de tokens; encendido y no elegible → aviso de no
  elegible (corregido el 2026-12-14).
- Contenido: URL del conector con botón de copiar; lista de tokens; crear token en la propia
  página (nombre, alcance con «Solo lectura» por defecto, vencimiento 30/90 días, advertencia
  Team/Enterprise); tras crear, el token se muestra una vez; revocar pide confirmación. Las
  fallas de cargar, crear y revocar se dicen en la página.
- Llamadas por el servicio de API centralizado (`apps/web/src/services/mcpApi.ts`); textos por
  i18n, y una guarda exige que toda clave `mcpAccess.*` de la vista exista en los dos idiomas.
- Ayuda in-app `apps/web/src/docs/{es,en}/claude-access.md`, sección `claude-access` de
  `helpIndex.ts`. La landing pública no menciona el MCP.

## 7. Despliegue y operación

- D3-a no necesita cambios en nginx: todo va bajo `/api`.
- Variables en `.env.production`: `MCP_ENABLED`, `MCP_PUBLIC_URL` (skill `secrets-management`).
- El código llega a master con `MCP_ENABLED` apagado. Encenderlo en prod espera A6 y el OK
  explícito de Leonardo; los pasos están en `docs/features/mcp-server.md`.

## 8. Estrategia de pruebas

Todas bajo `apps/api/src/tests/`, salvo la última.

| Tipo | Qué cubre | Dónde |
| --- | --- | --- |
| Unitaria | servicio de tokens, `bearerAuth`, `tokenFlood`, `apiLimiter`, `loopback`, `apiClient`, `sanitize`, `errors`, el router de tokens | `services/`, `middleware/` y `mcp/` |
| Tool | cada tool: ruta y cuerpo que envía, mapeo de la respuesta, error legible | `mcp/tools/*.test.ts`, con un `ApiClient` doble; sin base ni red |
| Arquitectura | imports prohibidos en `mcp/tools/`; nombres únicos; `permission` de cada tool; ids con `idSchema` | `mcp/architecture.test.ts`, `mcp/catalog.test.ts` |
| Extremo a extremo | el bundle real sobre una base hecha desde cero: las 39 tools, la frontera del token, los limitadores encendidos, la auditoría con canal `mcp` | `mcp/harness.setup.test.ts`, `mcp/boundary.setup.test.ts`, `mcp/limits.setup.test.ts` |
| Medición | memoria y latencia, a petición (`MCP_MEASURE=1`) | `mcp/measure.setup.test.ts` |
| Web | `ClaudeAccessView`, la ayuda | vitest, en `apps/web` |

Las suites de arnés compilan el bundle y lo corren desde una copia privada (`helpers/harness.ts`),
así que pueden ir en paralelo. La suite completa del API corre por shards.

## 9. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Inyección de instrucciones vía texto de participantes | R15 (`untrustedText` y la frase en cada descripción), sin borrados ni envíos, `destructiveHint`, lectura por defecto, auditoría por canal |
| El token se usa como sesión fuera de las tools | Solo vale en `/api/mcp` y `whoami`; el REST solo lo toma con la prueba de loopback; `boundary.setup.test.ts` |
| Un id reescribe la ruta de una tool | `idSchema` en todas las tools y por segmento en el cliente |
| El catálogo deriva de la web al cambiar un endpoint | Las tools llaman al REST; el test de arquitectura compara permiso y guard; el arnés las corre contra el API real |
| Token filtrado | Hash en base, vencimiento ≤ 90 días, revocación, sin acceso a administración, prefijo detectable |
| Token compartido en una organización de Claude | A1 + advertencia en la página de ayuda; D3-b lo elimina |
| Carga en el Lightsail | Sin estado, sin proceso nuevo, sin filas de sesión por request, límite por usuario en el transporte y en el REST; memoria medida |
| El SDK o el protocolo cambian | Versiones exactas; lo específico de MCP queda en `mcp/server.ts` |

## 10. D3-b — OAuth (hito M7, no forma parte de v1)

Queda diseñado para no rehacer la investigación. Hechos verificados en `research.md` §5.

- Emisor `https://emaus.cc` (sin ruta). Metadatos en `/.well-known/oauth-authorization-server`
  y `/.well-known/oauth-protected-resource/api/mcp`; `resource` = `MCP_PUBLIC_URL` exacto.
  Hace falta un `location /.well-known/oauth-` en `nginx.conf` (paso manual en el servidor).
- Metadatos del AS: `code_challenge_methods_supported: ["S256"]`,
  `client_id_metadata_document_supported: true`, `token_endpoint_auth_methods_supported: ["none"]`,
  `scopes_supported` con `offline_access`, `authorization_response_iss_parameter_supported: true`.
  Sin `registration_endpoint`.
- Clientes: solo documentos de metadatos alojados en `https://claude.ai/` (lista de hosts
  permitidos; elimina casi todo el riesgo de que el servidor descargue una URL arbitraria).
  `redirect_uri` por coincidencia exacta, salvo `localhost` y `127.0.0.1`, donde se ignora el puerto.
- Flujo por la cookie `SameSite=Strict` (`research.md` §7): `GET /api/oauth/authorize` no mira
  sesión; valida, guarda la solicitud y redirige a una vista del SPA; esa vista llama al API
  por XHR con sesión y CSRF para aprobar, y redirige al cliente con `code` e `iss`.
- `POST /api/oauth/token` con `express.urlencoded`; `invalid_grant` para refresh inválido;
  refresh rotativo con detección de reúso por familia; respuestas en menos de 10 s.
- Reutiliza `api_token` (`kind = 'oauth'`) y todo §3-§4; añade tablas de solicitud y de
  familia de refresh en su propia migración. El 401 de `/api/mcp` pasa a incluir
  `resource_metadata` y `scope`.

## 11. Negativa al asistente y regla de uso (M6.5, 2026-12-16)

Especificación: A7-A10 y R26-R27 de `spec.md`.

- **La marca.** `participants.aiAssistantOptOut` (booleano, falso por defecto) se escribe con
  el `PUT /participants/:id` de siempre; solo la ficha la ofrece y el registro público no la
  admite (`PUBLIC_REGISTRATION_FIELDS`). Es de la persona, no del retiro: alcanza a todos los
  retiros donde está inscrita, por su retiro primario o por su fila de `retreat_participants`.
- **El guard.** `bearerAuth` marca con `mcpAuth.fromTools` las llamadas al REST que salen de
  una tool. `assertRetreatAllowsAiAssistant(req, retreatId)` se pregunta dentro de
  `checkRetreatPermission` y de `filterByRetreatAccess`, que es donde el REST ya resuelve de
  qué retiro es cada recurso, y lanza `AiAssistantRefusalError` (403, código
  `AI_ASSISTANT_OPT_OUT`). `errorHandler` la convierte en la respuesta y `mcp/errors.ts` deja
  pasar el mensaje tal cual, sin el prefijo de permiso. Las rutas que no pasan por esos helpers
  la preguntan a mano (`retreatBedController`, que autoriza dentro de la transacción) o dejan
  salir el error en su `catch` (`paymentController`, `participantDebtController`,
  `retreatScheduleController`). `tests/mcp/optOut.setup.test.ts` recorre el catálogo entero
  contra el bundle real: una ruta que se olvide hace fallar la prueba.
- **Lo que ven el modelo y el administrador.** `GET /retreats` y `GET /retreats/:id` traen
  `aiAssistantRefusals`; `list_my_retreats` y `get_retreat` lo devuelven, y
  «Acceso desde Claude» lista los retiros con alguna negativa.
- **La regla de uso.** `POST /api/api-tokens` exige `acceptedUsageRule: true`; el servicio la
  exige también y guarda `usageRuleAcceptedAt`. Los tokens anteriores a la regla siguen
  valiendo.
- **El correo del aviso.** Variable `{participant.privacyNoticeUrl}` en `@repo/utils`
  (`PUBLIC_WEB_URL` o `FRONTEND_URL` más `/privacy`), resuelta en los tres caminos. La
  migración reemplaza la frase sembrada solo donde aparece tal cual.
- **Migración única.** `…_AiAssistantPrivacyRule.ts`: dos `ADD COLUMN` con guarda y la frase
  del correo. Sin recrear tablas.
