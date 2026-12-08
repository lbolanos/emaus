# Plan: servidor MCP

> Diseño técnico de `spec.md` v1.1. Las rutas de archivos nuevos son propuesta; las de
> archivos existentes están verificadas en `research.md`.

## 1. Arquitectura

```
Claude (claude.ai / Desktop / Code)
   │  HTTPS  Authorization: Bearer <access token>
   ▼
nginx ── /api ───────────────► API Express (apps/api)
      └─ /.well-known/oauth-* ─►   │
                                   ├─ bearerAuth  ──► req.user + req.mcpAuth {clientId, scopes}
                                   ├─ /api/oauth/*   servidor de autorización
                                   ├─ /api/mcp       transporte MCP sin estado
                                   │      └─ tool handler
                                   │            └─ apiClient.loopback(método, ruta, cuerpo)
                                   │                   │ HTTP a 127.0.0.1:<PORT>/api/…
                                   │                   ▼  mismo Bearer del usuario
                                   └─ rutas REST existentes (guards, zod, auditoría, realtime)
```

Todo en el proceso del API. El handler de una tool no importa ningún service ni entidad de
dominio: solo el cliente de loopback. Un test de arquitectura lo hace cumplir (§8).

## 2. Autenticación por bearer (`middleware/bearerAuth.ts`)

Se monta en `index.ts` **después** de `passport.session()` y **antes** de
`enforceAbsoluteSessionExpiry` y `requestContextMiddleware`, para que el contexto de auditoría
ya vea al usuario.

1. Sin cabecera `Authorization: Bearer` → `next()`; el flujo de cookie no cambia en nada.
2. Con bearer y `MCP_ENABLED` apagado → 401.
3. Hash SHA-256 del token → busca en `oauth_token` (tipo access, no revocado, no vencido).
   No encontrado → 401 con `WWW-Authenticate`.
4. Carga el usuario; si está inactivo → 401. Asigna `req.user` y
   `req.mcpAuth = { tokenId, clientId, scopes }`.
5. **Scope**: sin `emaus:write`, cualquier método que no sea `GET`/`HEAD` → 403, salvo
   `POST /api/mcp` (el transporte). Esta es la barrera de R8.
6. **Lista de rutas vetadas a bearer** (R5): `/auth/*`, `/oauth/*` de gestión,
   `/user-management`, `/retreat-roles`, `/role-requests`, `/permission-overrides`,
   `/permission-inheritance`, `/invitations`, `/audit`, `/telemetry`. Lista en una constante
   con test que la recorre. Además de vetar administración, es defensa en profundidad de D8.
7. Actualiza `lastUsedAt` del token como mucho una vez por minuto (sin escribir en cada call).

**CSRF**: en `applyCsrfProtectionExcept` (`routes/index.ts`) y en `csrfMiddleware`, una request
con `req.mcpAuth` salta la validación. La condición es «se autenticó por bearer», nunca «trae
una cabecera Authorization»: una request con cookie y una cabecera Bearer inválida ya fue
rechazada en el paso 3. Criterio 13 lo fija.

**Auditoría**: `AuditContext` gana `channel?: 'web' | 'mcp'` y `oauthClientId`;
`requestContextMiddleware` los llena desde `req.mcpAuth`; `domainAuditService` los escribe en
`metadata` (sin columna nueva: `metadata` ya es texto libre JSON).

## 3. Servidor de autorización (`routes/oauthRoutes.ts`, `services/oauthService.ts`)

| Endpoint | Auth | Qué hace |
| --- | --- | --- |
| `GET /.well-known/oauth-protected-resource[/api/mcp]` | pública | Metadatos RFC 9728: recurso, servidor de autorización, scopes |
| `GET /.well-known/oauth-authorization-server` | pública | Metadatos del AS: endpoints, `S256`, vías de registro |
| `POST /api/oauth/register` | pública + rate limit | Registro dinámico (respaldo; se quita si M0 confirma que CIMD basta) |
| `GET /api/oauth/authorize` | pública | Valida cliente, `redirect_uri`, PKCE y `resource`; guarda la solicitud y redirige al SPA |
| `GET /api/oauth/requests/:id` | sesión | Datos de la solicitud para pintar el consentimiento |
| `POST /api/oauth/requests/:id/decision` | sesión + CSRF | Aprueba (con scopes elegidos) o rechaza; devuelve la URL de retorno con `code` |
| `POST /api/oauth/token` | pública + rate limit | `authorization_code` (verifica PKCE) y `refresh_token` (rota) |
| `POST /api/oauth/revoke` | pública | Revocación RFC 7009 |
| `GET /api/oauth/grants`, `DELETE /api/oauth/grants/:id` | sesión + CSRF | «Aplicaciones conectadas» |

**El flujo, por la trampa de `SameSite=Strict`** (`research.md` §7):

1. Claude abre `GET /api/oauth/authorize?...` (llega sin cookie). El API **no mira sesión**:
   valida parámetros, persiste una `oauth_authorization_request` de 10 minutos y responde 302
   a `/oauth/consent?request=<id>` (ruta del SPA).
2. El SPA carga. Su guard de router exige login; si no hay sesión, login normal (local o
   Google) y vuelve a la misma URL.
3. `OAuthConsentView.vue` pide `GET /api/oauth/requests/:id` (XHR same-site, con cookie) y
   muestra aplicación, cuenta, retiros y roles del usuario, el aviso de privacidad de A6 y el
   selector de alcance: «Solo lectura» (por defecto) / «Lectura y escritura». Quien no sea
   `superadmin` ni `admin` de algún retiro (A1) ve el rechazo con el motivo, y el endpoint
   de decisión lo impone por su cuenta (la pantalla no es la barrera).
4. Al aprobar, `POST …/decision` con CSRF; el API emite el `code` (un solo uso, 60 s, atado a
   usuario, cliente, `code_challenge`, `redirect_uri`, `resource`) y devuelve la URL; el SPA
   hace `window.location.assign(url)`.
5. Claude canjea en `/api/oauth/token`.

**Reglas de seguridad del AS** (cada una con test): `redirect_uri` por coincidencia exacta
contra las registradas; PKCE `S256` obligatorio (sin `plain`); `code` de un solo uso y su
reúso revoca los tokens emitidos con él; refresh rotativo con detección de reúso por familia;
tokens de 256 bits de `crypto.randomBytes`, solo el hash en base; comparación de hashes por
igualdad de índice, sin comparar secretos en claro; `resource` debe ser la URL canónica de
`/api/mcp`; la pantalla de consentimiento no se puede saltar ni con un cliente ya aprobado si
cambian los scopes; `X-Frame-Options`/CSP impiden embeber el consentimiento (helmet ya está).

**Registro de clientes**: CIMD como vía principal (el `client_id` es una URL https; el API
descarga el documento con timeout, tope de tamaño, sin seguir redirects a redes privadas, y lo
cachea). El fetch de una URL que da el cliente es un vector SSRF: lista de bloqueo de rangos
privados y solo https, con test. Registro dinámico como respaldo, con rate limit propio.

### Datos (una migración, `…_CreateOAuthTables.ts`)

| Tabla | Columnas clave |
| --- | --- |
| `oauth_client` | `id`, `clientIdUrl` o id generado, `name`, `redirectUris` (JSON), `registrationType` (`cimd`/`dcr`), `createdAt` |
| `oauth_authorization_request` | `id`, `clientId`, `redirectUri`, `codeChallenge`, `scopesRequested`, `resource`, `state`, `userId?`, `codeHash?`, `codeExpiresAt?`, `consumedAt?`, `expiresAt` |
| `oauth_token` | `id`, `tokenHash` (único), `type` (`access`/`refresh`), `familyId`, `userId`, `clientId`, `scopes`, `expiresAt`, `revokedAt?`, `lastUsedAt?`, `createdAt` |

FKs a `users` con `ON DELETE CASCADE`. Tablas nuevas sin FKs entrantes: no hay recreate-table.
Añadirlas a `clearOrder` del setup de tests. Un job (`node-cron`, ya en el repo) purga
solicitudes y tokens vencidos.

## 4. Servidor MCP (`apps/api/src/mcp/`)

```
mcp/
  server.ts          crea el servidor, registra las tools, monta el transporte en /api/mcp
  apiClient.ts       loopback: fetch a 127.0.0.1:<PORT>/api, reenvía Bearer y X-Forwarded-For
  toolRegistry.ts    defineTool({ name, description, input (zod), permission, write, handler })
  resolvers.ts       retiro por nombre/«activo», participante por nombre/idOnRetreat
  sanitize.ts        quita SENSITIVE_HEALTH_FIELDS, recorta, pagina, marca texto no confiable
  errors.ts          traduce 401/403/404/409/422 del REST a errores de tool legibles
  tools/
    session.ts  retreat.ts  participants.ts  tables.ts  beds.ts  payments.ts
    inventory.ts  responsibilities.ts  schedule.ts  tasks.ts  teams.ts
```

- **Sin estado**: un transporte por request, sin `Mcp-Session-Id`, respuesta JSON. No hay
  notificaciones servidor→cliente en v1, así que no se pierde nada.
- **`defineTool`** declara el permiso REST que gobierna la tool (`permission`) y si escribe
  (`write`). Con eso: (a) `tools/list` filtra por permisos y scope del usuario (R10) usando
  `getUserPermissions`; (b) se generan las anotaciones `readOnlyHint`/`destructiveHint`;
  (c) un test comprueba que el `permission` declarado coincide con el guard real de la ruta
  que la tool invoca, para que la cortesía de R10 no mienta.
- **`apiClient`** es el único punto que habla con el REST. Reenvía la IP real del cliente en
  `X-Forwarded-For` (el API confía en un salto) y una cabecera interna firmada por proceso
  para que el rate limiter distinga loopback legítimo (R17) — la cabecera no otorga ningún
  permiso, solo cambia la clave del limitador a `userId`.
- **`sanitize`** se aplica a toda respuesta antes de devolverla: es la implementación de A2 y
  R13/R15, en un solo sitio, con un test que recorre el catálogo (criterio 9).
- **Errores**: una tool nunca lanza por un 403; devuelve `isError` con el mensaje en español y,
  cuando aplica, qué rol tiene el usuario en ese retiro.
- **Idempotencia**: las escrituras mandan `Idempotency-Key` derivada del id de la llamada MCP,
  aprovechando `middleware/idempotency.ts`, para que un reintento del cliente no duplique un
  pago. Comprobar en M3 qué rutas lo soportan; las que no, se documentan.

## 5. Catálogo de tools

`R` = lectura, `W` = escritura (requiere `emaus:write`). El permiso es el del área en
`research.md` §4.

**M1-M2 — Lectura (17; las dos primeras salen en M1)**

| Tool | Permiso | Notas |
| --- | --- | --- |
| `whoami` | — | usuario, roles globales, por retiro: rol y permisos |
| `list_my_retreats` | `retreat:read` | con fechas, casa, estado, rol propio |
| `get_retreat` | `retreat:read` | detalle + cupos y ocupación |
| `list_participants` | `participant:list` | filtros: tipo, estado, pago, mesa, sin cama; paginado |
| `search_participants` | `participant:list` | por nombre, correo, teléfono, `idOnRetreat` |
| `get_participant` | `participant:read` | ficha sin campos de A2; mesa, cama, pagos resumidos |
| `get_table_assignments` | `table:list` | mesas con líderes y caminantes |
| `list_beds` | `house:read` | por cuarto, con ocupante; filtro «libres» |
| `get_payment_summary` | `payment:read` | totales y saldos del retiro |
| `list_payments` | `payment:read` | por retiro o por participante |
| `list_debts` | `payment:read` | deudas por retiro |
| `get_inventory` | `retreatInventory:read` | con alertas de faltante |
| `list_responsibilities` | `responsability:list` | con asignado; filtro «sin asignar» |
| `get_schedule` | `schedule:read` | Minuto a Minuto por día |
| `list_pre_retreat_tasks` | `preRetreatTask:read` | con estado y responsable |
| `list_service_teams` | acceso al retiro | equipos, líder, miembros |
| `get_shirt_report` | `participant:read` | tallas y pedido |

**M3 — Escritura núcleo (14)**

| Tool | Permiso | Notas |
| --- | --- | --- |
| `update_participant` | `participant:update` | lista blanca de campos; sin campos de A2 ni correo |
| `set_participant_status` | `participant:update` | caminante ↔ espera, cancelar (soft, no borra) |
| `check_in_participant` | `participant:update` | recepción |
| `assign_walker_to_table` / `unassign_walker_from_table` / `move_walker_to_table` | `table:update` | |
| `set_table_leader` / `remove_table_leader` | `table:update` | lider, colider1, colider2 |
| `assign_bed` / `unassign_bed` / `move_participant_to_bed` | `house:update` | |
| `record_payment` | `payment:create` | monto, método, fecha, nota |
| `update_payment` | `payment:update` | |
| `update_inventory_quantity` | `retreatInventory:update` | |

**M5 — Escritura de coordinación (8)** (M4 es OAuth y web, ver `tasks.md`)

`assign_responsibility`, `unassign_responsibility` (`responsability:assign` / `:unassign`);
`update_schedule_item`, `shift_schedule_item` (`schedule:manage`);
`set_pre_retreat_task_status`, `create_pre_retreat_task` (`preRetreatTask:manage`);
`add_team_member`, `remove_team_member` (`retreat:update`).

**M5 — WhatsApp asistido (2)** (A3, `research.md` §8)

| Tool | Permiso | Notas |
| --- | --- | --- |
| `list_message_templates` | `messageTemplate:read` | R; plantillas del retiro con su tipo y audiencia |
| `prepare_whatsapp_message` | `participant:update` | W; un participante + texto libre o `templateId`; devuelve texto final y enlace; registra la comunicación |

Cómo se construye sin duplicar la web:

1. `sanitizePhoneForWhatsapp`, `buildWhatsAppChatLink` y `buildWhatsAppSendLink` se mueven de
   `apps/web/src/utils/phone.ts` a `@repo/utils`; el archivo web los re-exporta para no tocar
   sus seis consumidores. Lo mismo con `convertHtmlToWhatsApp`. Son funciones puras: usarlas
   desde `mcp/tools/` no rompe la regla de §1 (el test de arquitectura veta services,
   entidades y data-source, no utilidades puras).
2. La tool pide por loopback la ficha, el retiro, la mesa y la plantilla; resuelve con
   `replaceAllVariables`; si `findEmptyVariables` devuelve algo, error (R22).
3. Variables con dato extra (próxima reunión, playeras, guardia, tareas): en v1 la tool
   resuelve solo las que salen de ficha, retiro y mesa. Una plantilla que use las otras
   falla por R22 con el nombre de la variable. Ampliar la cobertura es incremental.
4. Con el enlace armado, `POST /participant-communications` por loopback (R23).
5. La respuesta trae `text`, `url` y el contacto usado. La descripción de la tool le indica
   a Claude mostrar el enlace para que el usuario lo abra; el MCP no puede abrirlo.

**Deliberadamente fuera**: `create_participant` (el alta pública tiene captcha, confirmación
por correo y reglas de cupo; se evalúa en v2), operaciones masivas (`rebalance`, `clear-all`,
`auto-assign-beds`, `bed-assignments` DELETE), WhatsApp a varios destinatarios, correo y
secuencias, y todo lo de D8/A2/A4. Total v1: 41 tools.

## 6. Web

- `apps/web/src/views/OAuthConsentView.vue` + ruta `/oauth/consent` (requiere login).
- Sección «Aplicaciones conectadas» en el perfil de usuario.
- Sección de ayuda `apps/web/src/docs/es/` «Conectar Claude» (para servidores, tras login).
- Textos por i18n en español; componentes de `packages/ui`; llamadas por el servicio de API
  centralizado (`.claude/rules/frontend.md`).
- La landing pública **no** menciona el MCP (es para caminantes).

## 7. Despliegue y operación

- `nginx.conf`: `location /.well-known/oauth-` → proxy al API. Paso manual en el servidor
  (no lo aplica el deploy del push): se hace **antes** de encender `MCP_ENABLED`.
- Variables: `MCP_ENABLED`, `MCP_PUBLIC_URL` (URL canónica del recurso). Sin secretos nuevos:
  los tokens son aleatorios y se guardan hasheados. Cambiar `.env.production` según el skill
  `secrets-management`.
- Dependencias nuevas a `rollupOptions.external`; arrancar `dist/index.js` antes de cerrar.
- `docs/features/mcp-server.md`: cómo conectar cada cliente, cómo revocar, cómo apagar, qué
  mirar en la auditoría.
- Release escalonado: el código puede llegar a master con `MCP_ENABLED` apagado (D10).
  Encenderlo en prod es una decisión aparte, después de A6.

## 8. Estrategia de pruebas

- **Unitarias (jest)**: `oauthService` (PKCE, un solo uso, rotación, reúso, expiración),
  `bearerAuth` (scope, rutas vetadas, usuario inactivo, interruptor), `sanitize`, validación
  del documento CIMD y bloqueo SSRF.
- **Integración (supertest)**: flujo OAuth completo; matriz rol × tool sobre una fixture con
  un usuario por rol (admin, logistics, treasurer, communications, regular_server, sin
  acceso) — la tabla esperada sale de `role_permissions`, no se escribe a mano; criterio 13
  (cookie sin CSRF sigue en 403).
- **De arquitectura**: ningún archivo bajo `mcp/tools/` importa de `services/`, `entities/` ni
  `data-source`; el `permission` de cada tool coincide con el guard de su ruta.
- **Web (vitest)**: `OAuthConsentView` (render, aprobar, rechazar, solicitud vencida) y
  «Aplicaciones conectadas».
- **Manual**: criterios 1, 2 y 4 con Claude real contra el dev del worktree (puertos y DB
  aislados, skill `worktree-testing`).
- Una sola corrida de jest a la vez; la suite completa por shards.

## 9. Riesgos y evolución

| Riesgo | Mitigación |
| --- | --- |
| Inyección de instrucciones vía texto de participantes | R15, sin borrados ni envíos (D8, A3), confirmación de Claude en tools `destructiveHint`, scope de lectura por defecto, auditoría por canal |
| El catálogo deriva de la web cuando cambia un endpoint | Las tools llaman al REST: un cambio de contrato rompe su test de integración |
| Carga extra en el Lightsail | Sin estado, sin proceso nuevo; rate limit por usuario; medir en M6 |
| La spec de MCP/Claude cambia | M0 fija versiones; los endpoints OAuth son estándar (RFC), lo específico de MCP queda en `mcp/server.ts` |
| Token filtrado | Vida de 1 h, hash en base, revocación desde el perfil, atado al recurso, sin acceso a administración |

Evolución fuera de v1: Jessy consumiendo `toolRegistry` en vez de sus 28 tools en línea (un
solo catálogo, una sola regla de acceso); scope `emaus:health`; comunidades; mensajería con
doble confirmación.
