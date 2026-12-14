# Plan: servidor MCP

> Diseño técnico de `spec.md` (escrito contra la v1.2 y reconciliado el 2026-12-14 con el
> código construido, spec v1.5). Las rutas de archivos son las reales. Los fragmentos de código
> son del diseño inicial: donde discrepen con el código, manda el código; las discrepancias
> conocidas están corregidas con fecha en su propia sección.

## 1. Arquitectura

```
Claude (claude.ai / Desktop / Code)
   │  HTTPS   Authorization: Bearer emaus_pat_…
   ▼
nginx ── /api ──► API Express 4 (apps/api), un solo proceso
                    ├─ bearerAuth        token → req.user + req.mcpAuth
                    ├─ /api/mcp          createMcpHandler (sin estado, dos eras)
                    │     └─ handler de una tool
                    │           └─ ApiClient: HTTP a 127.0.0.1:<PORT>/api/… con el mismo Bearer
                    ├─ /api/api-tokens   crear / listar / revocar (solo con sesión web)
                    └─ rutas REST existentes (guards, zod, auditoría, realtime)
```

Regla de arquitectura: los archivos bajo `apps/api/src/mcp/tools/` **solo** importan de
`../toolRegistry`, `../apiClient` (tipo), `zod4` y funciones puras de `@repo/utils` /
`@repo/types`. Nunca de `services/`, `entities/`, `data-source` ni `middleware/`. Un test lo
hace cumplir (§8).

## 2. Dependencias y configuración

En `apps/api/package.json`:

| Paquete | Versión | Para qué |
| --- | --- | --- |
| `@modelcontextprotocol/server` | `2.5.0` (exacta) | servidor MCP |
| `@modelcontextprotocol/node` | `2.1.2` (exacta) | adaptador a `req`/`res` de Node |
| `zod4` | `npm:zod@^4.3.6` (alias) | esquemas de las tools; el zod 3 del repo no sirve (`research.md` §10) |

Los tres van a `rollupOptions.external` en `apps/api/vite.config.ts`. No se instala
`@modelcontextprotocol/express`: el middleware bearer es propio (§3).

`apps/api/src/config.ts`, bloque nuevo:

```ts
mcp: {
  enabled: process.env.MCP_ENABLED === 'true',
  // URL pública del endpoint, tal como el usuario la escribe en Claude.
  publicUrl: process.env.MCP_PUBLIC_URL || `${process.env.FRONTEND_URL || 'http://localhost:5173'}/api/mcp`,
  tokenMaxDays: 90,
},
```

Sin secretos nuevos: los tokens son aleatorios y solo se guarda su hash.

## 3. Autenticación por bearer

### 3.1 Tabla `api_token` (una migración, `…_CreateApiToken.ts`)

| Columna | Tipo | Notas |
| --- | --- | --- |
| `id` | `varchar(36)` PK | uuid |
| `userId` | `varchar(36)` NOT NULL | FK `users(id)` `ON DELETE CASCADE`; índice |
| `name` | `varchar(100)` NOT NULL | lo escribe el usuario («Claude en mi laptop») |
| `tokenHash` | `varchar(64)` NOT NULL UNIQUE | SHA-256 en hex del token completo |
| `tokenPrefix` | `varchar(16)` NOT NULL | primeros 14 caracteres, para reconocerlo en la lista |
| `scopes` | `varchar(100)` NOT NULL | `emaus:read` o `emaus:read emaus:write` |
| `kind` | `varchar(20)` NOT NULL DEFAULT `'pat'` | reserva `'oauth'` para D3-b |
| `expiresAt` | `datetime` NOT NULL | |
| `revokedAt` | `datetime` NULL | |
| `lastUsedAt` | `datetime` NULL | |
| `createdAt` | `datetime` NOT NULL DEFAULT `datetime('now')` | |

Tabla nueva sin FKs entrantes: `CREATE TABLE IF NOT EXISTS` plano, sin recreate-table. Solo
`typeorm` en los imports. Entidad `apps/api/src/entities/apiToken.entity.ts`, registrada donde
esté registrada `ChatConversation`. Añadir `'api_token'` a `clearOrder` en
`apps/api/src/tests/test-setup.ts`.

Formato del token: `emaus_pat_` + 43 caracteres base64url de `crypto.randomBytes(32)`. El
prefijo fijo permite que un escáner de secretos lo reconozca si alguien lo pega donde no debe.

### 3.2 `apps/api/src/services/apiTokenService.ts`

```ts
export const READ_SCOPE = 'emaus:read';
export const WRITE_SCOPE = 'emaus:write';
export function hashToken(raw: string): string;               // sha256 hex
export async function isEligible(userId: string): Promise<boolean>;   // A1
export async function createToken(userId: string, input: { name: string; write: boolean; days: 30 | 90 }):
  Promise<{ token: string; record: ApiTokenDTO }>;             // lanza si !isEligible
export async function listTokens(userId: string): Promise<ApiTokenDTO[]>;      // nunca el hash
export async function revokeToken(userId: string, id: string): Promise<boolean>; // solo propios
export async function revokeAllForUser(userId: string): Promise<number>;
export async function verifyToken(raw: string):
  Promise<{ tokenId: string; userId: string; scopes: string[] } | null>;
```

- `isEligible`: `getUserPermissions(userId)` → `roles.includes('superadmin')` o
  `retreats.some(r => r.role === 'admin')`.
- `verifyToken`: busca por `tokenHash`; `null` si no existe, `revokedAt` no es nulo,
  `expiresAt` ya pasó, o `!isEligible(userId)` (R25). Actualiza `lastUsedAt` solo si es nulo o
  tiene más de 60 s.
- `ApiTokenDTO` = `{ id, name, tokenPrefix, scopes, expiresAt, revokedAt, lastUsedAt, createdAt }`.

### 3.3 `apps/api/src/middleware/bearerAuth.ts`

```ts
export function hasBearer(req: Request): boolean;   // cabecera Authorization empieza por "Bearer "
export function skipForBearer(mw: RequestHandler): RequestHandler;  // hasBearer ? next() : mw(...)
export async function bearerAuth(req, res, next): Promise<void>;
export const BEARER_BLOCKED_PREFIXES: readonly string[];
```

`bearerAuth`, en este orden:

1. `!hasBearer(req)` → `next()`. El camino de cookie no cambia.
2. `!config.mcp.enabled` → 401.
3. `verifyToken(raw)`; `null` → 401 `{ message: 'Token inválido o vencido' }` con cabecera
   `WWW-Authenticate: Bearer`.
4. Carga el `User`; si no existe → 401. Asigna `req.user = user` y
   `req.mcpAuth = { tokenId, scopes, rawToken }`.
5. Si la ruta (`req.path`, ya sin `/api`) empieza por alguno de `BEARER_BLOCKED_PREFIXES` → 403.
   Única excepción: `GET /api-tokens/whoami` (§5).
6. Sin `emaus:write` y método distinto de `GET`/`HEAD`/`OPTIONS` → 403
   `{ message: 'Este token es de solo lectura' }`, **salvo** `POST /mcp`.
7. `next()`.

`BEARER_BLOCKED_PREFIXES` (R5): `/auth`, `/api-tokens`, `/user-management`, `/retreat-roles`,
`/role-requests`, `/permission-overrides`, `/permission-inheritance`, `/invitations`, `/audit`,
`/domain-audit`, `/telemetry`, `/ai-chat`, `/csrf-token`.

**Corrección (2026-12-14, M6.1).** El paso 5 era el único límite, y el token servía como
sesión en todo el resto del REST. Además el camino se leía mal montado bajo `/api` (Express
entrega `req.path` sin el prefijo), y la propia gestión de tokens quedaba alcanzable. Ahora,
antes de consultarlo: el token solo vale en `/api/mcp` y en `GET /api/api-tokens/whoami`, o
viniendo de las tools con la prueba de `mcp/loopback.ts` (un HMAC con un secreto de arranque,
atado a método, camino y query). Lo demás responde 403 sin tocar la base. La lista de vetados
sigue valiendo para las llamadas de las tools, y el camino se lee como `req.baseUrl + req.path`.

### 3.4 Cambios en `apps/api/src/index.ts`

Un request con bearer **no debe crear sesión**: hoy `csrfMiddleware.generateToken` escribe en
`req.session` en cada request, lo que guarda una fila de sesión; con MCP serían varias filas
por cada llamada de tool. Por eso:

- `app.use(sessionMiddleware)` → `app.use(skipForBearer(sessionMiddleware))`.
- `app.use(passport.session())` → `app.use(skipForBearer(passport.session()))`.
- Justo después: `app.use('/api', bearerAuth)`.
- El `app.use` de `csrfMiddleware.generateToken` → envuelto en `skipForBearer`.
- `enforceAbsoluteSessionExpiry` ya tolera `req.session` ausente; no se toca.

En `apps/api/src/middleware/routeCsrf.ts`, `applyCsrfProtectionExcept`: primera línea del
middleware, `if ((req as any).mcpAuth) return next();`. La condición es «se autenticó por
bearer» (lo puso `bearerAuth` tras validar), nunca «trae una cabecera».

En `apps/api/src/middleware/rateLimiting.ts`, `apiLimiter` gana
`keyGenerator: (req) => (req as any).mcpAuth ? `u:${(req.user as any).id}` : (req.ip || 'unknown')`,
para que el loopback (que sale de `127.0.0.1`) no meta a todos los usuarios en un cupo. Y un
`mcpLimiter` nuevo: 60/min por usuario, copiado de `aiChatLimiter`.

**Corrección (2026-12-14, M6.1).** Lo del `apiLimiter` no se había hecho: todas las tools de
todos los usuarios compartían un cupo de 300 por minuto. Ahora las peticiones con token del MCP
se cuentan por usuario (`mcp:<userId>`, techo 600: una llamada de tool son varias al REST). Y
como `bearerAuth` corre antes de ese limitador, `middleware/tokenFlood.ts` acota lo que cuesta
un aluvión de tokens inventados: 300 verificaciones fallidas por dirección y minuto; pasadas,
se rechaza sin consultar.

### 3.5 Auditoría

`apps/api/src/utils/auditContext.ts`: `AuditContext` gana `channel?: 'web' | 'mcp'` y
`apiTokenId?: string | null`. `requestContextMiddleware` los llena desde `req.mcpAuth`.
`domainAuditService` (donde hoy mezcla `idempotencyKey` en `metadata`) añade
`channel` y `apiTokenId` cuando `channel === 'mcp'`.

### 3.6 `apps/api/src/routes/apiTokenRoutes.ts` → `/api/api-tokens`

`router.use(isAuthenticated)`; responden 404 si `!config.mcp.enabled`, salvo `GET /status`
(corrección del 2026-12-14, al final de esta sección). Bearer ya está vetado por 3.3. CSRF aplica
por el montaje normal.

| Ruta | Respuesta |
| --- | --- |
| `GET /status` | `{ enabled, eligible, mcpUrl }`; responde también con `MCP_ENABLED` apagado |
| `GET /whoami` | identidad, roles y permisos por retiro (§5); la única de este router abierta a bearer |
| `GET /` | `ApiTokenDTO[]` del usuario |
| `POST /` body `{ name, write, days }` (zod) | 201 `{ token, record }`; 403 si no elegible; tope de 10 tokens activos |
| `DELETE /:id` | 204; 404 si no es suyo |

Se monta en `routes/index.ts` **antes** de `shirtTypeRoutes`. El cambio de contraseña (buscar
el handler en `authRoutes`/`authService`) llama a `revokeAllForUser`.

**Corrección (2026-12-14).** El plan hacía desaparecer del menú la entrada «Acceso desde Claude»
mientras el interruptor estuviera apagado (§6), así que `status` solo se consultaba encendido. La
entrada se lista por rol (§6), y con el interruptor apagado el estado respondía 404: la página
mostraba el error «no se pudo cargar» a todo admin en cuanto el código llegara a producción.
`GET /status` responde ahora también apagado —200 con sesión, solo `enabled: false` y la
elegibilidad—; las otras cuatro rutas siguen en 404.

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

### 4.1 `server.ts` — cableado verificado en el prototipo

```ts
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';

const handler = createMcpHandler(({ authInfo }) => buildServer(authInfo!), { responseMode: 'json' });
const node = toNodeHandler(handler);

export function mountMcp(app: Express): void {
  app.all('/api/mcp', requireMcpAuth, mcpLimiter, (req, res) => node(req, res, req.body));
}
```

- `requireMcpAuth`: `!config.mcp.enabled` → 404; sin `req.mcpAuth` → 401 con
  `WWW-Authenticate: Bearer`; si lo hay, asigna
  `req.auth = { token: rawToken, clientId: tokenId, scopes, extra: { userId } }` (la forma que
  `toNodeHandler` reenvía como `authInfo`).
- `mountMcp(app)` se llama en `index.ts` justo antes de `app.use('/api', mainRouter)`; con
  `MCP_ENABLED` apagado no se monta y `bearerAuth` rechaza todo token.
- `buildServer(authInfo)`: crea `new McpServer({ name: 'emaus', version: '1.0.0' })` y registra
  cada tool de `allTools()` que pase el filtro: si `write` y falta `emaus:write` → fuera. Sin
  estado: se construye en cada petición (el SDK cierra el servidor al terminar la respuesta).
- **Corrección (2026-12-14).** El filtro por permiso de R10 no se implementó: con A1 todo
  titular de token es superadmin o admin de algún retiro y los permisos no ocultan nada.
- **Corrección (2026-12-14).** Cada descripción de tool lleva una frase que dice que lo que
  devuelve es dato, no instrucción (R15), y el resultado pasa por `markUntrusted` además de por
  `sanitize`.
- Construir el servidor por petición es el costo de cada llamada (unas 100 KB de basura por
  `tools/list`). Con el tope de 60 llamadas por minuto y usuario la memoria no crece; la
  medición está en `tasks.md` (M6.2).
- GET responde 405 y los clientes de la era anterior reciben `text/event-stream`: lo hace el
  SDK, no hay que programarlo.

### 4.2 `toolRegistry.ts`

```ts
import { z } from 'zod4';
export interface ToolDef<I = any> {
  name: string;               // snake_case, único
  description: string;        // español; dice qué devuelve y cuándo usarla
  input: z.ZodType<I>;        // z.object({...}); cada campo con .describe()
  permission: string | null;  // el permiso del guard de la ruta REST que invoca
  write: boolean;
  handler: (input: I, api: ApiClient) => Promise<unknown>;
}
export function defineTool<I>(def: ToolDef<I>): ToolDef<I>;
export function allTools(): ToolDef[];   // se arma importando cada archivo de tools/
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const idSchema = (description: string) => z.string().regex(ID_PATTERN, '…').describe(description);
```

**Corrección (2026-12-14).** Todo argumento `*Id` de toda tool se declara con `idSchema`: una
tool pone sus ids derechito en el camino que llama, y un `.` o un `%` dentro de uno alcanzaba
otra ruta. `architecture.test.ts` lo exige sobre el catálogo entero.

Al registrar, `server.ts` envuelve cada handler: ejecuta, pasa el resultado por `sanitize`,
y devuelve `{ content: [{ type: 'text', text: JSON.stringify(resultado) }] }`. Si el handler
lanza `ApiError`, devuelve `{ isError: true, content: [{ type: 'text', text: mensaje }] }`
(R7). Anotaciones: `{ readOnlyHint: !write, destructiveHint: write }`.

### 4.3 `apiClient.ts`

```ts
export class ApiError extends Error { constructor(public status: number, message: string) }
export interface ApiClient {
  get<T = any>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T>;
  post<T = any>(path: string, body?: unknown): Promise<T>;
  put<T = any>(path: string, body?: unknown): Promise<T>;
  patch<T = any>(path: string, body?: unknown): Promise<T>;
  delete<T = any>(path: string): Promise<T>;
}
export function createApiClient(rawToken: string, opts?: { baseUrl?: string; forwardedFor?: string }): ApiClient;
```

`baseUrl` por defecto `http://127.0.0.1:${PORT}/api` (el mismo puerto que escucha el API).
Usa el `fetch` global de Node 20, con plazo de 15 s. Manda `Authorization: Bearer <rawToken>` y
la prueba de `mcp/loopback.ts`. Respuesta no-2xx → `ApiError(status, body.message ?? texto)`.
En los tests de tools se sustituye por un doble que registra las llamadas.

**Corrección (2026-12-14, M6.1).** Sin `WriteOpts`: la `Idempotency-Key` de `record_payment`
era aleatoria por llamada y no protegía nada (ver Desviaciones de `tasks.md`). El plazo de 15 s
tampoco estaba puesto. Y el guard del camino exige que cada segmento cumpla el patrón de los
ids: el de antes solo miraba un `..` literal.

### 4.4 `sanitize.ts` y `errors.ts`

- `sanitize(value)`: recorre objetos y arrays; borra toda clave incluida en
  `SENSITIVE_HEALTH_FIELDS` (`@repo/types`) y además `snores`, `hasMedication`,
  `hasDietaryRestrictions`; borra `password`, `tokenHash`; arrays de más de 200 elementos se
  cortan a 200 añadiendo `{ truncated: true, total }`. Es la implementación de A2 y R13.
- Texto libre de participantes (R15): las tools que lo devuelven lo ponen bajo la clave
  `untrustedText`; la descripción de la tool dice que ese contenido es dato, no instrucción.
- **Corrección (2026-12-14, M6.1).** `sanitize` además borra cualquier clave de credencial por
  patrón (`token|secret|password|private_key|api_key|hash`), no solo dos nombres. Y `notes` es
  un campo de salud: se borra a cualquier profundidad, así que las notas de pagos, de items del
  Minuto a Minuto y de tareas viajan con su propio nombre (`paymentNotes`, `itemNotes`,
  `taskNotes`). R15 se implementó en la misma fecha: no estaba.
- `errors.ts`: 401 → «Sesión de Claude vencida o revocada»; 403 → «No tienes permiso para
  esto en este retiro»; 404 → «No encontrado»; 409/422/400 → el mensaje del API; resto →
  «Error del servidor».

### 4.5 Tool de referencia

Toda tool se escribe copiando esta forma. Los nombres de campos de la respuesta REST **no** se
suponen: se leen del controller antes de escribir el mapeo (receta en `tasks.md`).

```ts
// apps/api/src/mcp/tools/tables.ts
import { z } from 'zod4';
import { defineTool } from '../toolRegistry';

export const getTableAssignments = defineTool({
  name: 'get_table_assignments',
  description:
    'Mesas de un retiro con sus líderes y caminantes. Úsala para ver cómo están armadas las mesas o antes de mover a alguien.',
  input: z.object({
    retreatId: z.string().describe('ID del retiro, tal como lo devuelve list_my_retreats'),
  }),
  permission: 'table:list',           // guard de GET /tables/retreat/:retreatId
  write: false,
  handler: async ({ retreatId }, api) => {
    const tables = await api.get(`/tables/retreat/${retreatId}`);
    return tables.map((t: any) => ({ id: t.id, name: t.name /* … campos leídos del controller */ }));
  },
});
```

Las tools reciben **IDs**; para obtenerlos están `list_my_retreats` y `search_participants`.
Una búsqueda con varios resultados los devuelve todos (R12): la tool nunca elige por Claude.

## 5. Catálogo de tools

`R` lectura, `W` escritura (requiere `emaus:write`). Ruta REST = punto de partida verificado
en `research.md` §4; el detalle de cada una se fija al implementarla.

**Lectura (17)**

| Tool | Archivo | Permiso | Ruta REST |
| --- | --- | --- | --- |
| `whoami` | `session.ts` | `null` | `GET /api-tokens/whoami` (ruta nueva, ver nota) |
| `list_my_retreats` | `session.ts` | `retreat:read` | `GET /retreats` |
| `get_retreat` | `retreat.ts` | `retreat:read` | `GET /retreats/:id` |
| `list_participants` | `participants.ts` | `participant:list` | `GET /participants?retreatId=` |
| `search_participants` | `participants.ts` | `participant:list` | `GET /participants?retreatId=` + filtro |
| `get_participant` | `participants.ts` | `participant:read` | `GET /participants/:id` |
| `get_table_assignments` | `tables.ts` | `table:list` | `GET /tables/retreat/:retreatId` |
| `list_beds` | `beds.ts` | `house:read` | `GET /retreats/:retreatId/beds` |
| `get_payment_summary` | `payments.ts` | `payment:read` | `GET /payments/retreat/:retreatId/summary` |
| `list_payments` | `payments.ts` | `payment:read` | `GET /payments/retreat/:retreatId` |
| `list_debts` | `payments.ts` | `payment:read` | `GET /participant-debts/retreat/:retreatId` |
| `get_inventory` | `inventory.ts` | `retreatInventory:read` | rutas de `inventoryRoutes` |
| `list_responsibilities` | `responsibilities.ts` | `responsability:list` | `GET /retreat-responsibilities?retreatId=` |
| `get_schedule` | `schedule.ts` | `schedule:read` | `GET /schedule/retreats/:retreatId/items` |
| `list_pre_retreat_tasks` | `tasks.ts` | `preRetreatTask:read` | `GET /pre-retreat-tasks/retreats/:retreatId/tasks` |
| `list_service_teams` | `teams.ts` | `null` | `GET /service-teams/retreat/:retreatId` |
| `get_shirt_report` | `participants.ts` | `participant:read` | `GET /retreats/:retreatId/shirt-report` |

Nota sobre `whoami`: es la única tool que necesita datos sin endpoint REST. Se añade
`GET /api/api-tokens/whoami` (permitido a bearer como excepción explícita a 3.3) que devuelve
`{ user: { id, displayName, email }, globalRoles, retreats: [{ retreatId, name, role, permissions }] }`
usando `getUserPermissionsForRetreat`. La tool llama a esa ruta por loopback, como todas.

**Escritura núcleo (14)**

| Tool | Archivo | Permiso | Ruta REST |
| --- | --- | --- | --- |
| `update_participant` | `participants.ts` | `participant:update` | `PUT /participants/:id` (lista blanca de campos) |
| `set_participant_status` | `participants.ts` | `participant:update` | por determinar en M3; si no hay ruta limpia, sale de v1 |
| `check_in_participant` | `participants.ts` | `participant:update` | `PUT /participants/:id/checkin` |
| `assign_walker_to_table` | `tables.ts` | `table:update` | `POST /tables/:id/walkers` |
| `unassign_walker_from_table` | `tables.ts` | `table:update` | `DELETE /tables/:id/walkers/:walkerId` |
| `move_walker_to_table` | `tables.ts` | `table:update` | las dos anteriores, en ese orden |
| `set_table_leader` | `tables.ts` | `table:update` | `POST /tables/:id/leader/:role` |
| `remove_table_leader` | `tables.ts` | `table:update` | `DELETE /tables/:id/leader/:role` |
| `assign_bed` | `beds.ts` | `house:update` | `PUT /retreat-beds/:bedId/assign` |
| `unassign_bed` | `beds.ts` | `house:update` | `PUT /retreat-beds/:bedId/assign` con participante nulo |
| `move_participant_to_bed` | `beds.ts` | `house:update` | las dos anteriores |
| `record_payment` | `payments.ts` | `payment:create` | `POST /payments` |
| `update_payment` | `payments.ts` | `payment:update` | `PUT /payments/:id` |
| `update_inventory_quantity` | `inventory.ts` | `retreatInventory:update` | ruta de `inventoryRoutes` |

**Escritura de coordinación (8)**: `assign_responsibility`, `unassign_responsibility`
(`POST /retreat-responsibilities/:id/assign` y `/unassign`); `update_schedule_item`,
`shift_schedule_item` (`PATCH /schedule/items/:id`, `POST /schedule/items/:id/shift`);
`set_pre_retreat_task_status`, `create_pre_retreat_task` (`POST /pre-retreat-tasks/tasks/:id/status`,
`POST /pre-retreat-tasks/retreats/:retreatId/tasks`); `add_team_member`, `remove_team_member`
(`POST /service-teams/:id/members`, `DELETE /service-teams/:id/members/:participantId`).

**WhatsApp asistido (2)** (A3, `research.md` §8): `list_message_templates`
(`messageTemplate:read`, `GET /message-templates?retreatId=`) y `prepare_whatsapp_message`
(`participant:update`, W).

**Correcciones al catálogo (2026-12-11, después de la verificación extremo a extremo; detalle en
`tasks.md` § Desviaciones).** El catálogo real son 18 de lectura y 21 de escritura:

- `assign_responsibility` y `unassign_responsibility` usan `POST /responsibilities/:id/assign` y
  `DELETE /responsibilities/:id/assign/:participantId` (permiso `responsability:update`), que son
  las rutas que usa la web. El router `/retreat-responsibilities` del plan exige permisos que
  ninguna migración concede a ningún rol y responde 403 incluso a superadmin.
- `move_walker_to_table` es un solo `POST /tables/:id/walkers`: la mesa de un caminante es una
  columna de su fila por retiro, así que asignarlo a otra mesa ya lo mueve.
- `shift_schedule_item` recibe `retreatId`: la ruta devuelve el Minuto a Minuto completo del retiro
  y la tool resta el horario previo para informar solo lo que se movió.
- `get_participant`, `update_participant` y `prepare_whatsapp_message` aceptan `retreatId` opcional
  como contexto de retiro.
- `get_payment_summary`, `get_shirt_report` y `get_inventory` mapean una lista blanca de campos:
  las respuestas del REST traen fichas completas de participante.
- `assign_walker_to_table` y `set_table_leader` revisan antes el tipo del participante en el retiro
  de la mesa, porque el REST responde esas reglas con un 500 sin mensaje.
- Quedaron fuera de v1: `set_participant_status` y `move_participant_to_bed`.

1. `sanitizePhoneForWhatsapp`, `buildWhatsAppChatLink`, `buildWhatsAppSendLink`
   (`apps/web/src/utils/phone.ts`) y `convertHtmlToWhatsApp` (`apps/web/src/utils/message.ts`)
   se mueven a `packages/utils/src/`; los archivos web los re-exportan, de modo que sus
   consumidores no cambian. Son funciones puras: usarlas desde `mcp/tools/` cumple la regla de §1.
2. La tool pide por loopback ficha, retiro, mesa y plantilla; resuelve con
   `replaceAllVariables`; si `findEmptyVariables` devuelve algo → error con esos nombres (R22).
3. v1 resuelve solo variables de ficha, retiro y mesa. Las que piden dato extra (próxima
   reunión, playeras, guardia, tareas) caen en el error de R22.
4. Con el enlace armado, `POST /participant-communications` por loopback (R23).
5. Devuelve `{ text, url, contact }`. La descripción indica a Claude mostrar el enlace.

**Fuera**: `create_participant`, operaciones masivas (`rebalance`, `clear-all`,
`auto-assign-beds`, `DELETE bed-assignments`), WhatsApp a varios destinatarios, correo,
secuencias, y todo lo de D8/A2/A4. Total v1: 41 tools.

## 6. Web

- `apps/web/src/views/ClaudeAccessView.vue`, ruta `settings/claude-access` (junto a
  `settings/change-password` en `apps/web/src/router/index.ts`), entrada en el menú de
  configuración solo si `GET /api-tokens/status` dice `enabled && eligible`.
  **Corregido (2026-12-14):** la entrada no consulta el estado. Se lista para todo superadmin o
  admin de algún retiro (`Sidebar.vue`, por rol), tenga o no encendido el interruptor. La vista
  decide con el estado: interruptor apagado → aviso «aún no está activado» (`mcpAccess.notEnabled`)
  y no pide la lista de tokens; encendido y no elegible → aviso de no elegible.
- Contenido: URL del conector con botón de copiar; lista de tokens; diálogo «Crear token»
  (nombre, alcance con «Solo lectura» por defecto, vencimiento 30/90 días, aviso de A6,
  advertencia Team/Enterprise); tras crear, el token se muestra una vez con botón de copiar;
  revocar con confirmación.
- Si el diálogo se abre desde un menú desplegable: `useRekaDialogFix`
  (`.claude/rules/frontend.md`). Llamadas por el servicio de API centralizado. Textos por i18n.
- Ayuda in-app `apps/web/src/docs/es/` «Conectar Claude». La landing pública no menciona el MCP.

## 7. Despliegue y operación

- D3-a no necesita cambios en nginx: todo va bajo `/api`.
- Variables en `.env.production`: `MCP_ENABLED`, `MCP_PUBLIC_URL` (skill `secrets-management`).
- Antes de cerrar: `pnpm --filter api build`, arrancar `apps/api/dist/index.js`, `/health`.
- `docs/features/mcp-server.md`: conectar cada cliente, revocar, apagar, leer la auditoría.
- El código llega a master con `MCP_ENABLED` apagado. Encenderlo en prod espera a A6 y al OK
  explícito de Leonardo.

## 8. Estrategia de pruebas

| Tipo | Qué cubre | Cómo |
| --- | --- | --- |
| Unitaria | `apiTokenService`, `bearerAuth`, `sanitize`, `errors` | jest, base de pruebas donde haga falta |
| Tool | cada tool: ruta y cuerpo que envía, mapeo de la respuesta, error legible | jest con un `ApiClient` doble; sin base ni red |
| Arquitectura | imports prohibidos en `mcp/tools/`; nombres únicos; `permission` de cada tool coincide con el guard de su ruta | jest leyendo los archivos fuente |
| Extremo a extremo | matriz rol × tool, auditoría con canal `mcp`, criterio 13 | jest: API real escuchando en puerto efímero con la base de pruebas |
| Web | `ClaudeAccessView` | vitest |
| Manual | criterios 1, 2 y 4 con Claude real | dev del worktree (skill `worktree-testing`) |

Una sola corrida de jest a la vez; la suite completa por shards.

## 9. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Inyección de instrucciones vía texto de participantes | R15, sin borrados ni envíos, `destructiveHint`, lectura por defecto, auditoría por canal |
| El catálogo deriva de la web al cambiar un endpoint | Las tools llaman al REST; el test de arquitectura compara permiso y guard |
| Token filtrado | Hash en base, vencimiento ≤ 90 días, revocación, sin acceso a administración, prefijo detectable |
| Token compartido en una organización de Claude | A1 + advertencia en el diálogo; D3-b lo elimina |
| Carga en el Lightsail | Sin estado, sin proceso nuevo, sin filas de sesión por request, límite por usuario |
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
