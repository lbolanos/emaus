# Tasks: servidor MCP

> Para `spec.md` v1.2 y `plan.md`. Escrito para que cada ficha la pueda ejecutar un modelo
> pequeño (Sonnet 5) sin tomar decisiones de diseño: las decisiones ya están en `plan.md`.
> Donde una ficha exige criterio, lo dice en su fila «Ejecutor».

## 0. Cómo ejecutar una ficha

Estas reglas aplican a **todas** las fichas, no solo a la primera.

1. Antes de empezar: lee `spec.md`, `plan.md` y la ficha completa. Trabaja en el worktree
   `.claude/worktrees/mcp-retreat-server`, rama `worktree-mcp-retreat-server`.
2. Haz solo lo que la ficha lista en «Archivos» y «Pasos». No refactorices, no renombres, no
   arregles código vecino, no añadas dependencias que la ficha no nombre.
3. Las rutas de archivo, nombres de función y firmas de `plan.md` se usan tal cual.
4. Jest: una sola corrida a la vez. Antes de correr, `ps aux | grep "[j]est"` debe salir vacío.
   Comando: `pnpm --filter api exec npx jest <ruta> --forceExit`. Nunca la suite entera sin
   `--shard`.
5. `tsc` del api tiene errores previos ajenos: mira solo los de tus archivos.
6. Código y comentarios en inglés. Textos que ve el usuario final, en español y por i18n.
7. Al terminar la ficha: su «Verificación» en verde → commit con solo tus archivos
   (`feat(mcp): <qué>` + la línea `Co-Authored-By`). Sin push.
8. **Detente y reporta, sin improvisar**, si: una ruta, función o archivo que la ficha nombra
   no existe o tiene otra forma; un test existente se rompe y no es por un typo tuyo; la
   ficha pide algo que contradice `plan.md`; o harías falta tocar un archivo fuera de «Archivos».
9. Al cerrar un hito: marca las casillas, escribe las desviaciones en la sección final, y para.
   El siguiente hito empieza con el OK de Leonardo.

## 1. Quién ejecuta qué

| Fichas | Ejecutor | Motivo |
| --- | --- | --- |
| PRE | Modelo grande (Opus/Fable) | Toca los guards de todo el API |
| M1.1-M1.3, M1.5, M1.6 | Sonnet 5 | Contrato cerrado en `plan.md` §3 |
| M1.4, M1.7, M1.8 | Modelo grande | Cadena de middlewares de autenticación y arnés de pruebas |
| M2.*, M3.*, M5.* | Sonnet 5 | Repetitivo, con receta (§2) y ejemplo |
| M4.* | Sonnet 5 | CRUD y una vista |
| M6.* | Modelo grande | Revisión de seguridad, reconciliación y runbook |
| M7 | Modelo grande | Servidor de autorización OAuth |

Revisión obligatoria por el modelo grande antes de fusionar: todo M1 y cualquier ficha que
toque `apps/api/src/middleware/`.

## 2. Receta para implementar una tool (M2, M3, M5)

Por cada tool de la ficha, en este orden:

1. Abre el archivo de rutas de la fila correspondiente en `plan.md` §5 y localiza la ruta.
   Anota sus guards. El permiso del guard debe ser el de la tabla; si es otro, **usa el de la
   ruta** y anótalo como desviación.
2. Abre la función del controller que atiende esa ruta. Anota: qué lee de `params`, `query` y
   `body`; el esquema zod si lo hay; y qué devuelve en `res.json(...)`.
3. Si la forma de la respuesta no se ve en el controller, sigue al service que lo llama y a la
   entidad. Anota los nombres **reales** de los campos. No supongas ninguno.
4. Escribe la tool con la forma de `plan.md` §4.5:
   - `input`: solo lo que la ruta necesita; cada campo con `.describe()` en español.
   - Salida: lista blanca de campos (nunca devuelvas el objeto entero ni uses spread);
     siempre el `id` y un nombre legible de cada cosa.
   - Texto libre escrito por o sobre participantes → bajo la clave `untrustedText`.
5. Expórtala y añádela a `allTools` en `toolRegistry.ts`.
6. Test en `apps/api/src/tests/mcp/tools/<archivo>.test.ts` usando el doble de `ApiClient` y
   el helper `runTool` (los crea M1.7). Cuatro casos por tool:
   a. llama al método y ruta esperados, con el cuerpo esperado;
   b. una respuesta de ejemplo se convierte en la salida esperada;
   c. si la respuesta de ejemplo trae `medicationDetails` y `emergencyContact1Name`, la salida
      no los contiene;
   d. un `ApiError(403)` produce `isError: true` con el mensaje en español.
7. Solo tools de escritura (`write: true`), además:
   - tras la llamada que modifica, vuelve a leer el recurso y devuelve su estado (R14);
   - si la ruta usa el middleware de `apps/api/src/middleware/idempotency.ts`, pasa
     `{ idempotencyKey: randomUUID() }` al `ApiClient`;
   - caso de test extra: se hizo la lectura posterior y la salida refleja el estado nuevo.
8. Corre la verificación de la ficha.

Detente y reporta (regla 8 de §0) también si: la ruta devuelve un archivo o binario; hace
falta un campo de los vetados por A2; o la tool necesitaría datos de más de un retiro.

## PRE — Prerrequisito de seguridad

- [x] Arreglo de autorización por retiro fusionado en master (fases S1 y S2 de su plan, que
      vive fuera del repo; Leonardo tiene la ruta). **M1 no empieza sin esto.**
- [x] `git merge` de master en esta rama después de ese arreglo (hecho: `13d2064a`, con la
      ronda 4 de seguridad, el 2026-12-11).

## Decisiones

- [x] A1-A6 cerradas (2026-12-08).
- [x] **D3 cerrada (2026-12-08): D3-a, token de acceso personal.** Estas fichas asumen D3-a ✓.
      D3-b queda como hito M7 con su diseño en `plan.md` §10.
- [x] Prerrequisito de seguridad: fusionado a master el 2026-12-08 (S1-S4 + H1-H6 + ronda 2).
- [x] Texto de privacidad de A6, con quien firma por la organización. Bloquea M6.4. Aprobado
      por Leonardo el 2026-12-14 e implementado el mismo día en los dos idiomas: el aviso
      (Terceros y Uso), el consentimiento de los dos registros y el aviso del token.

## M0 — Verificación externa ✅ (2026-12-08)

- [x] Especificación MCP `2026-07-28` y guía de conectores de Claude leídas completas.
- [x] SDK elegido y versiones fijadas (`plan.md` §2).
- [x] Prototipo fuera del repo (`research.md` §10).
- [x] `research.md` §5 reescrito con hechos; `plan.md` ajustado.

## M1 — Bearer, tokens y esqueleto MCP

### M1.1 Dependencias y configuración — Sonnet ✅

- **Archivos**: `apps/api/package.json`, `apps/api/vite.config.ts`, `apps/api/src/config.ts`,
  `pnpm-lock.yaml`.
- **Pasos**: añade las tres dependencias de `plan.md` §2 con esas versiones; añádelas a
  `rollupOptions.external`; añade el bloque `mcp` a `config`.
- **Verificación**: `pnpm install` sin errores y `pnpm --filter api build` termina bien.
- [x] Hecho

### M1.2 Tabla y entidad `api_token` — Sonnet ✅

- **Antes**: carga el skill `sqlite-migrations`.
- **Archivos**: `apps/api/src/migrations/sqlite/<timestamp>_CreateApiToken.ts` (timestamp
  posterior al último archivo de esa carpeta), `apps/api/src/entities/apiToken.entity.ts`, el
  archivo donde está registrada la entidad `ChatConversation` (búscalo con grep),
  `apps/api/src/tests/test-setup.ts` (`clearOrder`).
- **Pasos**: columnas exactas de `plan.md` §3.1. `up`: `CREATE TABLE IF NOT EXISTS` + índice
  en `userId`. `down`: `DROP TABLE IF EXISTS`. Solo importa de `typeorm`.
- **Test**: `apps/api/src/tests/services/apiTokenEntity.test.ts` — guarda y lee una fila en la
  base de pruebas; borrar el usuario borra sus tokens.
- **Verificación**: ese test en verde.
- [x] Hecho

### M1.3 `apiTokenService` — Sonnet ✅

- **Archivos**: `apps/api/src/services/apiTokenService.ts`,
  `apps/api/src/tests/services/apiTokenService.test.ts`.
- **Pasos**: implementa las firmas de `plan.md` §3.2, sin añadir ni quitar ninguna.
- **Casos de test** (uno por línea):
  - `createToken` devuelve un token que empieza por `emaus_pat_` y mide 53 caracteres;
  - en la base hay `tokenHash` y no el token; `listTokens` no devuelve `tokenHash`;
  - `verifyToken` del token recién creado devuelve `userId` y `scopes`;
  - `verifyToken` devuelve `null` para: token inexistente, revocado, vencido, y de un usuario
    que dejó de ser elegible;
  - `write: false` → scopes `['emaus:read']`; `write: true` → los dos;
  - `createToken` lanza para un usuario no elegible y al pasar de 10 tokens activos;
  - `revokeToken` de un token ajeno devuelve `false` y no lo revoca;
  - `revokeAllForUser` revoca todos los del usuario y ninguno de otro;
  - `lastUsedAt` se llena en el primer uso y no cambia en un segundo uso inmediato.
- **Nota**: `isEligible` usa `authorizationService`; en el test, espíalo con
  `jest.spyOn(...).mockResolvedValue(...)` y restaura con `jest.restoreAllMocks()`.
- **Verificación**: el archivo de test en verde.
- [x] Hecho

### M1.4 Middleware bearer y cadena de `index.ts` — Modelo grande ✅

- **Archivos**: `apps/api/src/middleware/bearerAuth.ts`, `apps/api/src/index.ts`,
  `apps/api/src/middleware/routeCsrf.ts`, `apps/api/src/middleware/rateLimiting.ts`,
  `apps/api/src/types/` (tipo de `req.mcpAuth`),
  `apps/api/src/tests/middleware/bearerAuth.test.ts`.
- **Pasos**: `plan.md` §3.3 y §3.4.
- **Primero, dos tests que fijan supuestos no verificados** (`research.md` §9). Si alguno
  falla, detente y reporta:
  - con `req.user` asignado por un middleware propio, `isAuthenticated` deja pasar;
  - con `skipForBearer` en sesión y passport, un request con bearer llega a una ruta protegida
    sin error y sin `Set-Cookie`.
- **Casos de test**: sin cabecera → no toca nada; `MCP_ENABLED` apagado → 401; token malo →
  401 con `WWW-Authenticate`; token bueno → `req.user` y `req.mcpAuth`; cada prefijo de
  `BEARER_BLOCKED_PREFIXES` → 403 (recorre la constante); `GET /api-tokens/whoami` → pasa;
  token de lectura + `POST` → 403, + `GET` → pasa, + `POST /mcp` → pasa; cabecera bearer
  inválida **con** cookie de sesión válida → 401 (la cookie no rescata); cookie de sesión sin
  token CSRF + `POST` → 403, igual que antes (criterio 13); un request con bearer no crea fila
  en la tabla de sesiones.
- **Verificación**: ese test, más `src/tests/middleware/routeCsrf.test.ts`,
  `src/tests/security/csrfRotation.test.ts` y `src/tests/security/sessionSecurity.test.ts`.
- [x] Hecho

### M1.5 Auditoría con canal — Sonnet ✅

- **Archivos**: `apps/api/src/utils/auditContext.ts`,
  `apps/api/src/middleware/requestContext.ts`, `apps/api/src/services/domainAuditService.ts`,
  test nuevo `apps/api/src/tests/services/domainAuditChannel.test.ts`.
- **Pasos**: `plan.md` §3.5. No cambies la firma de ninguna función existente.
- **Casos de test**: dentro de `auditContext.run({ userId, channel: 'mcp', apiTokenId })`, un
  evento de auditoría guarda ambos en `metadata`; sin `channel`, `metadata` queda como hoy.
- **Verificación**: ese test y los que ya existan con `domainAudit` en el nombre.
- [x] Hecho

### M1.6 Rutas de tokens — Sonnet ✅

- **Archivos**: `apps/api/src/routes/apiTokenRoutes.ts`,
  `apps/api/src/controllers/apiTokenController.ts`, `apps/api/src/routes/index.ts` (montar
  **antes** de `shirtTypeRoutes`), el handler de cambio de contraseña (búscalo desde
  `apps/api/src/routes/authRoutes.ts`), `apps/api/src/tests/routes/apiTokenRoutes.simple.test.ts`.
- **Pasos**: tabla de `plan.md` §3.6, incluida `GET /whoami` (forma en §5, nota).
- **Casos de test**: `MCP_ENABLED` apagado → 404 en las cinco (corregido el 2026-12-14: `status`
  responde 200 con `enabled: false`; ver § Desviaciones); sin sesión → 401; `POST` crea y
  devuelve el token una vez; `GET /` no lo devuelve; `POST` no elegible → 403; `DELETE` de un
  token ajeno → 404 y sigue activo; cambiar la contraseña revoca los tokens; `GET /whoami`
  devuelve, para un usuario con dos roles, los permisos de cada retiro por separado.
- **Verificación**: ese test en verde.
- [x] Hecho

### M1.7 Esqueleto MCP y dos tools — Modelo grande ✅

- **Archivos**: `apps/api/src/mcp/{server,apiClient,toolRegistry,sanitize,errors}.ts`,
  `apps/api/src/mcp/tools/session.ts`, `apps/api/src/index.ts` (llamar `mountMcp`),
  `apps/api/src/tests/mcp/{sanitize,errors,architecture}.test.ts`,
  `apps/api/src/tests/mcp/helpers/{fakeApiClient,runTool}.ts`,
  `apps/api/src/tests/mcp/tools/session.test.ts`.
- **Pasos**: `plan.md` §4. Tools `whoami` y `list_my_retreats` siguiendo la receta (§2).
  `fakeApiClient` registra `{ method, path, body, opts }` y devuelve respuestas programadas;
  `runTool(def, input, api)` aplica el mismo envoltorio que `server.ts`.
- **Test de arquitectura**: ningún archivo de `mcp/tools/` importa de `services`, `entities`,
  `data-source` ni `middleware`; nombres de tool únicos y en `snake_case`; toda tool con
  `write: true` tiene `permission` no nulo.
- **Verificación**: `src/tests/mcp` en verde; `pnpm --filter api build`; arrancar
  `apps/api/dist/index.js` y que `/health` responda (regla del bundle ESM).
- [x] Hecho

### M1.8 Arnés extremo a extremo — Modelo grande ✅ (2026-12-08; reescrito el 2026-12-11)

- **Archivos**: `apps/api/src/tests/mcp/harness.setup.test.ts`,
  `apps/api/src/tests/mcp/helpers/harness.ts`, `apps/api/src/tests/mcp/helpers/harnessSeed.ts`.
- **Qué monta**: compila el bundle (`pnpm run build`, siempre, para no probar código viejo), lo
  arranca como proceso hijo en un puerto libre y sobre una base que construye **desde cero con
  las migraciones reales**. El entorno es explícito —no carga el `.env` del desarrollador— y la
  siembra es ficticia: dos retiros, un `superadmin`, un `admin` cuyo único rol es admin de un
  retiro (como en producción), el admin del otro retiro, un usuario sin retiros, seis
  participantes y los registros que cada tool necesita. Nada depende de una base de desarrollo,
  así que corre igual en local y en CI (~6 s).
- **Dos migraciones no se pueden reproducir sobre una base vacía** (`AssignSanAgustinTables`,
  `FixBuenDespachoPalancasSequence`): exigen filas de la historia de producción. El arnés las
  registra como aplicadas sin correrlas, y solo a esas dos: cualquier otra que falle sobre la
  base vacía hace fallar el arnés con la bitácora del arranque.
- **Casos**: puerta de token (401 sin token y con el token de un usuario no elegible), catálogo
  completo del bundle real, alcance de solo lectura, las dos eras del protocolo; después **las 39
  tools contra el REST real** como admin de un solo retiro, comprobando el efecto en la base;
  los accesos a otro retiro se deniegan; y ningún resultado lleva un canario sembrado en columnas
  sensibles (salud, contactos de emergencia, credenciales).
- **Para qué sirve**: es la capa que detecta una tool que llama la ruta equivocada o manda la
  forma equivocada. Los tests de contrato con `fakeApiClient` aceptan cualquier petición.
- **Verificación**: ese test en verde, corrido solo.
- [x] Hecho

### M1.9 Prueba manual con Claude — Modelo grande, con Leonardo ✅ (2026-12-09: emaus-dev conectado, tools visibles y operativas)

- [x] Levantar el dev del worktree (skill `worktree-testing`) con `MCP_ENABLED=true`.
- [x] Crear un token desde la API con la sesión de prueba y conectar Claude Code:
      `claude mcp add --transport http emaus-dev <url>/api/mcp --header "Authorization: Bearer <token>"`.
      **El token no se escribe en ningún archivo del repo.**
- [x] `whoami` y `list_my_retreats` responden; revocar el token → la siguiente llamada falla.

## M2 — Tools de lectura (15)

Todas: Sonnet, receta de §2. Verificación de cada ficha:
`pnpm --filter api exec npx jest src/tests/mcp --forceExit`.

- [x] **M2.1** `tools/retreat.ts`: `get_retreat`.
- [x] **M2.2** `tools/participants.ts`: `list_participants`, `search_participants`,
      `get_participant`, `get_shirt_report`. `list_participants` pagina (`limit` máximo 100,
      `offset`) y filtra por tipo y por cancelados; si la ruta no pagina, se pagina en la tool.
- [x] **M2.3** `tools/tables.ts`: `get_table_assignments`.
- [x] **M2.4** `tools/beds.ts`: `list_beds` (con filtro `onlyFree`).
- [x] **M2.5** `tools/payments.ts`: `get_payment_summary`, `list_payments`, `list_debts`.
- [x] **M2.6** `tools/inventory.ts`: `get_inventory`.
- [x] **M2.7** `tools/responsibilities.ts`: `list_responsibilities` (con filtro `onlyUnassigned`).
- [x] **M2.8** `tools/schedule.ts`: `get_schedule` (filtro opcional por día).
- [x] **M2.9** `tools/tasks.ts` y `tools/teams.ts`: `list_pre_retreat_tasks`, `list_service_teams`.
- [x] **M2.10** — Modelo grande. `apps/api/src/tests/mcp/e2e/readMatrix.e2e.test.ts`: para cada
      tool de lectura y cada usuario del arnés, el resultado (permitido / error de permiso)
      coincide con lo que da `role_permissions` para el `permission` de la tool; ninguna
      respuesta contiene una clave de `SENSITIVE_HEALTH_FIELDS` (criterios 3, 7 y 9).
- [x] **M2.11** — Sonnet. Ampliar `architecture.test.ts`: el `permission` de cada tool aparece
      como guard en el archivo de rutas que la tool invoca.

Las fichas M2.1-M2.9 son independientes entre sí `[P]`: un archivo por ficha. `toolRegistry.ts`
lo tocan todas: quien fusione resuelve ese archivo (solo líneas de import y de la lista).

## M3 — Tools de escritura núcleo (14)

Todas: Sonnet, receta de §2 incluido el paso 7.

- [x] **M3.1** `tools/tables.ts`: `assign_walker_to_table`, `unassign_walker_from_table`,
      `move_walker_to_table`, `set_table_leader`, `remove_table_leader`.
      `move_walker_to_table`: si la asignación a la mesa nueva falla después de quitar de la
      vieja, vuelve a asignar a la vieja y devuelve el error.
- [x] **M3.2** `tools/beds.ts`: `assign_bed`, `unassign_bed`, `move_participant_to_bed`.
- [x] **M3.3** `tools/payments.ts`: `record_payment`, `update_payment`.
- [x] **M3.4** `tools/participants.ts`: `update_participant`, `check_in_participant`. Campos
      permitidos en `update_participant`: los que acepte el esquema de `PUT /participants/:id`
      **menos** `email` y todo `SENSITIVE_HEALTH_FIELDS`; el `input` zod es `strict`.
- [x] **M3.5** (desviación: cubierto por update_participant — el PUT acepta type e isCancelled; sin tool nueva) `set_participant_status`: primero busca qué ruta cambia el tipo o cancela a un
      participante. Si es una sola ruta con ese fin, impleméntala. Si exigiría armar un `PUT`
      con el objeto entero, **no la implementes**: anótalo en desviaciones y quítala del catálogo.
- [x] **M3.6** `tools/inventory.ts`: `update_inventory_quantity`.
- [x] **M3.7** — Modelo grande. `writeMatrix.e2e.test.ts`: matriz rol × tool de escritura,
      comprobando en la base que un rechazo no cambió nada; token de lectura no escribe; una
      escritura deja fila de auditoría con canal `mcp` (criterios 4, 5, 6 y 8).

## M4 — Web: «Acceso desde Claude» (D3-a)

- [x] **M4.0** (endpoint whoami existía de M1.6; el gating del menú va por userProfile) — Sonnet. S5 del arreglo de seguridad: permisos por retiro para los menús.
      `GET /api/auth/my-retreat-permissions` (o similar; el guard ya existe como
      `getUserPermissionsForRetreat`): el store de permisos del SPA consulta los permisos del
      **retiro seleccionado** en vez de la unión, para que los 2 usuarios con roles cruzados
      dejen de ver acciones que el REST les niega. Carga el plan de seguridad
      (`~/Documents/Personal/emaus/seguridad/2026-12-08-autorizacion-por-retiro-plan.md`, §5
      S5) antes. Test: con dos roles distintos, el menú muestra y oculta según el retiro.
- [x] **M4.1** — Sonnet. `apps/web/src/views/ClaudeAccessView.vue`, ruta, entrada de menú,
      claves i18n, servicio de API. `plan.md` §6. Carga `.claude/rules/frontend.md` antes.
- [x] **M4.2** — Sonnet. `apps/web/src/views/__tests__/ClaudeAccessView.test.ts`: no elegible
      → mensaje y sin botón; lista; crear muestra el token una vez y no lo guarda en el store;
      revocar pide confirmación. Usa `flushPromises`, no `nextTick`. Si usas un ícono de
      lucide nuevo, añádelo al mock de `apps/web/src/test/setup.ts`.
- [x] **M4.3** — Sonnet. Ayuda in-app «Conectar Claude» en `apps/web/src/docs/es/` (hecha el
      2026-12-14 en `es` y `en`: `claude-access.md`, sección `claude-access` en `helpIndex.ts`,
      y una prueba que mira también los archivos en disco; ver § Desviaciones).
- [ ] **M4.4** — con Leonardo. Abrir la vista en el dev del worktree y crear un token real
      desde ella (criterios 10, 11 y 18).

Verificación: `pnpm --filter web test src/views/__tests__/ClaudeAccessView.test.ts` y
`pnpm --filter web build`.

## M5 — Coordinación (8) y WhatsApp asistido (2)

- [x] **M5.1** Sonnet. `tools/responsibilities.ts`: `assign_responsibility`, `unassign_responsibility`.
- [x] **M5.2** Sonnet. `tools/schedule.ts`: `update_schedule_item`, `shift_schedule_item`.
- [x] **M5.3** Sonnet. `tools/tasks.ts`: `set_pre_retreat_task_status`, `create_pre_retreat_task`.
- [x] **M5.4** Sonnet. `tools/teams.ts`: `add_team_member`, `remove_team_member`.
- [x] **M5.5** Sonnet. Mover a `packages/utils/src/` las cuatro funciones de `plan.md` §5
      (WhatsApp, punto 1), con re-export en los dos archivos web. No cambies ninguno de sus
      consumidores. Mueve también sus tests. Verificación: `pnpm --filter web test` de los
      tests de `phone` y `message`, y `pnpm --filter web build`.
- [x] **M5.6** (desviación: convertHtmlToWhatsApp server-side DOM-free; la web conserva el suyo) Sonnet, depende de M5.5. `tools/messages.ts`: `list_message_templates` y
      `prepare_whatsapp_message` (`plan.md` §5, puntos 2-5). Carga el skill `template-variables`
      antes. Casos de test: teléfono de 10 dígitos de México → enlace con `52`; sin teléfono →
      error; variable no resoluble → error que la nombra y ningún enlace; plantilla en HTML →
      texto convertido; texto libre sin plantilla; se llamó a `POST /participant-communications`.
- [x] **M5.7** Modelo grande. Ampliar las dos matrices e2e con las tools de M5 (criterios 16 y 17).

## M6 — Endurecimiento y entrega — Modelo grande

- [x] **M6.1** Revisión de seguridad del diff completo (skill `security-best-practices`).
      Hecha el 2026-12-14, con pruebas adversarias contra el bundle real escritas antes de cada
      arreglo: 15 hallazgos, todos cerrados en el mismo cambio; las guardas nuevas son
      `mcp/boundary.setup.test.ts`, `mcp/tokenFlood.test.ts`, `mcp/apiClient.test.ts`,
      `mcp/loopback.test.ts` y `middleware/apiLimiter.test.ts`. Sin detalle explotable aquí (el
      repo es público): vive en la documentación privada de seguridad.
- [x] **M6.2** Criterios 12, 14, 15 y 19; medir memoria y latencia del API con el MCP en uso.
      Hecho el 2026-12-14. Criterios contra el bundle real (`boundary.setup.test.ts`,
      `harness.setup.test.ts`). Medición con `MCP_MEASURE=1` sobre `mcp/measure.setup.test.ts`:
      tools ligeras 2-3 ms de mediana y la más pesada 6 ms (p95 11 ms); a la carga que permite el
      tope por usuario la memoria no crece (356-396 MB planos en 1.119 llamadas); a 100 veces
      esa carga V8 deja subir el montón a ~1 GB antes de recolectar y baja 10 s después de parar
      (basura, no fuga). Costo por petición: el SDK arma y cierra un servidor MCP por cada una.
- [x] **M6.3** `docs/features/mcp-server.md` (existe; el 2026-12-14 se corrigió la dirección de
      conexión a `https` y se amplió la sección de seguridad).
- [x] **M6.4** Texto de privacidad de A6 en el diálogo de creación (lo aprueba quien firma).
      Hecho el 2026-12-14: `mcpAccess.create.warning` dice que los datos que Claude consulta
      pasan por los servidores de Anthropic y que salud y contactos de emergencia nunca salen.
      `PrivacyPolicyView.test.ts` exige en los dos idiomas que los cuatro sitios nombren a
      Claude, para que ninguno lo deje de decir en silencio.
- [x] **M6.5** Reconciliación: repasar `spec.md`, `research.md` y `plan.md` enteros contra lo
      construido; borrar de `plan.md` los fragmentos de diseño; escribir lo descartado y por qué.
      Hecha el 2026-12-14: `spec.md` v1.5 en modo retroactivo (R5, R10, R12, R15, R17, R25 y el
      estado de cada criterio), `plan.md` reescrito como descripción de lo construido, sin
      fragmentos de diseño, con el catálogo real y lo descartado, y `research.md` con el
      desenlace con fecha de lo que no se había podido comprobar.
- [x] **M6.6** Runbook de encendido en producción para Leonardo, en
      `docs/features/mcp-server.md` («Encenderlo en producción»). **No se enciende sin su OK.**

## M7 — OAuth (D3-b), fuera de v1

Diseño en `plan.md` §10. Se desglosa en fichas cuando A1 se amplíe a más roles.

## Dependencias

```
PRE ─► M1.1 ─► M1.2 ─► M1.3 ─► M1.4 ─► M1.5 ─┐
                                 └──► M1.6 ──┼─► M1.7 ─► M1.8 ─► M1.9
                                             │
M1.8 ─► M2.1…M2.9 [P] ─► M2.10, M2.11 ─► M3.1…M3.6 [P] ─► M3.7 ─► M5.* ─► M6
M1.6 ─► M4.* (en paralelo con M2 y M3)
```

Tandas: (1) PRE; (2) M1 en serie; (3) M2 y M4 a la vez; (4) M3; (5) M5; (6) M6.

## Desviaciones

- **M0**: el plan v1.0 preveía registro dinámico de clientes y OAuth como único camino. La
  verificación mostró que el registro dinámico está obsoleto en la especificación y que Claude
  acepta credencial estática en conectores personalizados; D3 se reabrió y v1 se replanificó
  sobre token personal. El SDK previsto (`@modelcontextprotocol/sdk` 1.x) se cambió por los
  paquetes de la v2. R12 se simplificó a «las tools reciben IDs».
- **M2-M5 (detectado el 2026-12-10, al verificar el servidor en vivo):** las 37 tools de esos
  hitos estaban registradas solo dentro de sus propios tests. Las tools se inscriben en el
  catálogo al importar su módulo, y `server.ts` importaba únicamente `./tools/session`: el
  servidor real exponía **2 tools de 39**. Pasó porque cada test importa el módulo que
  prueba, y el arnés E2E solo exigía que `tools/list` *contuviera* las dos primeras. La
  verificación de esos hitos fue, por tanto, de contrato por tool y no de integración —
  lo marcaron como hechas antes de comprobarlas contra el servidor. Arreglo (`bb391436`):
  `tools/index.ts` como único punto de entrada, más dos guardas — `catalog.test.ts` compara
  lo registrado vía el índice contra los `name:` de los archivos en disco y exige que
  `server.ts` importe solo `'./tools'`; el arnés exige que el `tools/list` del bundle real
  sea igual al catálogo. En el mismo cambio se quitó una línea de depuración que registraba
  el token en claro en el log del servidor en cada llamada (nunca empujada).
- **M6.1 (corrección de alcance):** la revisión independiente (`/code-review`) cubrió solo el
  último commit de master (la ronda 2 de seguridad). **Esta rama no ha tenido revisión
  independiente**: lo hecho en M6.1 fue revisar durante el desarrollo. Conviene revisarla
  antes del push (26 commits, con middleware de autenticación nuevo).
- **Revisión independiente de la rama (2026-12-10, `/code-review`):** 15 hallazgos, 14
  confirmados (el 11.º solo a medias: el limitador ya clasificaba por usuario; faltaba mapear el
  429). Siete tools estaban rotas o incorrectas y sus tests de contrato pasaban:
  `check_in_participant` no mandaba `checkedIn` (registraba la salida), `create_pre_retreat_task`
  mandaba `title` y `assignedToUserId` (400 siempre), `set_pre_retreat_task_status` usaba estados
  que la API no conoce, `list_message_templates` no mandaba `retreatId` (400 siempre),
  `prepare_whatsapp_message` no resolvía variables ni convertía HTML, `get_participant` pedía sin
  `includePayments` (todos con 0 pagado) y `list_my_retreats` leía el historial de asistencia.
  Además la vista no mostraba los errores y usaba una clave de i18n inexistente.
- **Lo que destapó el arnés reescrito (2026-12-11), que la revisión no vio:**
  - `get_payment_summary` devolvía el JSON crudo del REST, con fichas completas dentro, y
    `sanitize` solo quitaba salud y tres claves exactas. Arreglo en dos capas: lista blanca en la
    tool (también en `get_shirt_report` y `get_inventory`) y `sanitize` por patrón sobre cualquier
    clave de credencial, más la prueba de canarios sobre todos los resultados.
  - `assign_responsibility` y `unassign_responsibility` llamaban un router que la web no usa y
    cuyos permisos no concede ninguna migración: respondía 403 incluso a superadmin. Ahora usan
    las rutas de la web.
  - «Quitar responsable» respondía 200 sin quitarlo: el servicio ponía `undefined` y `save()` no
    lo persiste. Se arregló en `responsabilityService`, fuera del MCP, porque es la ruta de la
    web; la aserción nueva falla contra el código anterior.
  - `move_walker_to_table` leía la mesa actual en el retiro primario de la ficha y hacía una baja
    compensatoria que podía tocar una mesa de otro retiro. Ahora es una sola asignación.
  - `prepare_whatsapp_message` pasaba `null` como mesa y el motor de plantillas rellenaba
    `{table.*}` con datos de ejemplo.
  - `shift_schedule_item` informaba como movidos todos los items del retiro;
    `update_inventory_quantity` devolvía `name: null`; `get_schedule` no mostraba la
    responsabilidad detrás de cada item. El listado de inventario no expone notas, así que la
    tool tampoco las devuelve.
- **Detectado al verificar y sin arreglar en esta rama:**
  - La cadena de migraciones no se reproduce sobre una base vacía (ver M1.8).
  - Las reglas de negocio de mesas (tipo de participante, cancelado) y los conflictos de
    etiquetas llegan del REST como 500 sin mensaje. Las dos primeras se revisan en la tool para
    responder con un mensaje útil; los conflictos de etiquetas siguen llegando como error.
  - Con más de 10 migraciones pendientes, el verificador registra el error *antes* de correrlas
    y apaga el servidor aunque las haya aplicado todas.
- **Detectado al verificar y resuelto fuera de esta rama:** lo que el MCP heredaba del REST en las
  lecturas de participantes se cerró en la ronda 4 de seguridad, que está en master y en
  producción desde el 2026-12-11; el detalle consta en la documentación privada de seguridad. Con
  la fusión `13d2064a` esta rama ya lo incluye.
- **Decidido no tocar — CORS:** una petición a `/api/mcp` con `Origin` ajeno recibe 500 por el
  `cors()` global, pero Claude Code, Desktop y el conector de claude.ai llaman desde la
  infraestructura de Anthropic, sin `Origin` (documentación oficial consultada el 2026-12-11).
  CORS solo lo exige el add-in de Office, que no aplica.
- **Resuelto el 2026-12-11 (antes «pendiente para v1.1»):** `get_participant`,
  `update_participant` y `prepare_whatsapp_message` aceptan `retreatId` opcional y lo usan como
  contexto de retiro (`contextRetreatId` en la escritura).
- **Corregido el 2026-12-14, antes del merge (M1.6, M4 y criterio 12):** `plan.md` §6 listaba la
  entrada de menú solo cuando el estado decía `enabled && eligible`; la implementación la lista por
  rol, con el interruptor encendido o no. Apagado —como llega a producción— el estado respondía 404
  y la página mostraba el error «no se pudo cargar» a todo admin. Ahora `GET /api/api-tokens/status`
  responde también apagado (200 con sesión: solo `enabled: false` y la elegibilidad; las otras
  cuatro rutas siguen en 404) y la vista muestra un aviso neutro sin pedir la lista de tokens.
- **M4.3 figuraba como hecha y no se hizo (detectado y hecho el 2026-12-14):** no había página
  de ayuda «Conectar Claude» ni entrada en el índice. Ahora están en los dos idiomas, y la
  prueba lee los archivos en disco para que no vuelva a pasar.
- **Lo que cambió la revisión de seguridad (2026-12-14), contra lo que decía el plan:**
  - R5 se cerró de verdad: el token solo vale en `/api/mcp` y en `whoami`; las tools llaman al
    REST desde el propio servidor con una prueba por llamada (`mcp/loopback.ts`). La lista de
    rutas vetadas del plan era el único límite y no alcanzaba.
  - Todo id de tool lleva `idSchema` (letras, dígitos, `-` y `_`), y el cliente hacia el REST
    exige lo mismo por segmento.
  - R25 se lee de las tablas de roles en cada uso, no de la caché de permisos (un admin
    degradado conservaba el token hasta un minuto).
  - R17: las llamadas de las tools al REST cuentan por usuario (eran un solo cupo para todos) y
    hay un tope de verificaciones fallidas por dirección (`middleware/tokenFlood.ts`). El tope
    es un compromiso asumido: pasado, toda petición con token de esa dirección recibe 429 hasta
    que venzan sus fallos, también las de tokens válidos.
  - R15 se implementó (no estaba): texto libre bajo `untrustedText` y una frase en cada
    descripción de tool. Las notas de pagos, items y tareas viajan con nombre propio porque
    `notes` es un campo de salud y el sanitizador lo borra.
  - `record_payment` sin fecha fallaba (el REST la exige): ahora manda hoy en la zona del
    retiro. Y no es idempotente a propósito: la clave aleatoria que mandaba no protegía nada y
    en un servidor sin estado no hay id de llamada del que derivar una sin riesgo de repetir
    un pago legítimo.
  - El cliente hacia el REST tiene plazo de 15 s (el plan lo decía y no estaba) y el nombre
    del token se acota. Un body que no es JSON responde 400: lo arreglaron a la vez esta rama y
    la ronda 5 de seguridad; al fusionar master (`7757e076`) se conservó la versión de master.
  - El arnés, al pedir un segundo servidor, daba por arrancado al primero: con el MCP
    «apagado» se probaba el encendido. Ahora exige que el hijo siga vivo tras el health.
  - El mismo destape mostró que el verificador de migraciones tomaba una cadena ausente como
    «nada pendiente» y el API arrancaba sobre una base a medias. Se arregló aparte del MCP:
    `docs/features/migration-verification.md`.
  - El arnés no soportaba correr sus suites a la vez (el hook pre-push lo hace: corre jest sin
    `--detectOpenHandles`). El bundle resuelve sus migraciones contra su directorio de trabajo;
    un arnés que arrancaba mientras otro recompilaba `dist/` no las encontraba por un instante,
    su verificador lo tomaba como «nada pendiente» y levantaba sobre una base con 85 de las 163
    migraciones. Ahora cada arnés compila bajo un candado y corre desde una copia privada del
    bundle, con su propia carpeta de trabajo.
  - Se ganó una comprobación que faltaba: la escritura por MCP queda en la auditoría de dominio
    con canal `mcp` y el id del token (criterio 4).
- **R10 no se implementó (decisión, 2026-12-14):** con A1 todo titular de token es superadmin o
  admin de algún retiro, así que ocultar tools por permiso no oculta nada; el filtro es el
  alcance y la barrera es el REST. Por lo mismo los criterios 5 y 6 se leen bajo A1. Se retoma
  si A1 se amplía.

## M6.5 — Privacidad: lo que siguió de A6 (hecho el 2026-12-16)

Las cinco preguntas que quedaron abiertas en A6 se explicaron y recomendaron; Leonardo aprobó
las cinco y los textos. Se llama M6.5 para no tomar el nombre de M7, que es D3-b (OAuth).

- [x] **A7 — Tercero nombrado.** El aviso dice «Anthropic PBC, una empresa de Estados Unidos»,
  la lista completa de lo que envían las tools y que la transferencia va con el consentimiento
  de la persona.
- [x] **A8 — Forma de negarse.** Columna `participants.aiAssistantOptOut`; se marca desde la
  ficha (`ParticipantAiAssistantOptOutToggle`). El guard vive junto a la autorización por
  retiro del REST (`services/aiAssistantService.ts`, `middleware/authorization.ts`), no tool
  por tool. Las tools reciben la negativa con su mensaje; `list_my_retreats` y `get_retreat`
  traen `aiAssistantRefusals`.
- [x] **A9 — Regla de uso por token.** Columna `api_token.usageRuleAcceptedAt`; sin aceptación
  el servicio responde 400. El diálogo la muestra y pide la casilla.
- [x] **A10 — Cambios al aviso.** Cláusula nueva en el aviso. El correo del aviso enlaza al
  aviso con la variable `{participant.privacyNoticeUrl}`; la migración reemplaza solo la frase
  sembrada.
- [x] Una sola migración para todo: `…_AiAssistantPrivacyRule.ts` (dos columnas y la frase).
- [x] `docs/features/mcp-server.md`: negativas, regla de uso y el paso para los inscritos
  anteriores.

**Desviaciones respecto a lo planeado**

- La negativa se impuso primero solo en los helpers centrales de acceso por retiro. La prueba
  de las 39 tools contra el bundle real encontró tres rutas que no pasan por ahí y seguían
  operando el retiro: asignar o liberar una cama (autoriza dentro de la transacción), crear un
  pago y actualizar un item del Minuto a Minuto (las dos convierten todo error en 500). Cada
  una preguntó la negativa por su lado. Esa prueba es la que garantiza que una ruta nueva no
  la olvide: si una tool no recibe la negativa, falla.
- Los textos aprobados cambiaron dos cosas respecto a la propuesta: la casilla del registro no
  dice «si no lo acepto» (es obligatoria), sino que dice que puede pedirse; y el aviso dice
  «puedes negarte en cualquier momento» en vez de «es opcional».
- El aviso no enlaza todavía a la política de Anthropic: dice que se trata conforme a ella.
- En el navegador, el interruptor de la ficha quedó debajo de la barra de desplazamiento del
  formulario (el encabezado scrollea con él): se le dio margen. Ninguna prueba unitaria lo veía.
- `apiTokenRoutes.simple.test.ts` pasó a `listenForTests`: con `request(app)` fallaba al azar en
  la corrida por shards, por el puerto efímero que contesta otra aplicación de la Mac.

## M6.6 — Conectarse también desde ChatGPT (2026-12-16)

Leonardo pidió que la ayuda explicara cómo conectarse desde varias plataformas y no solo desde
Claude, y eligió las apps de Claude y ChatGPT. Eso abre el aviso a un segundo proveedor, porque
desde ChatGPT los datos los trata OpenAI y no Anthropic.

- [x] **Textos** (es/en), aprobados por Leonardo el 2026-12-17 («si va bien así, dale»); la fecha
  de vigencia del aviso pasa al 17 de diciembre de 2026:
  - el aviso pasa la entrada de Anthropic a una sola, `privacy.thirdParties.aiAssistants`, que
    nombra a Anthropic PBC y a OpenAI OpCo, LLC, ambas de Estados Unidos;
  - el uso, la casilla del registro y el aviso del token hablan de «asistente» en vez de Claude;
  - la regla de uso: punto 1 por proveedor (OpenAI: un espacio Business o Enterprise) y punto 2
    «solo con Claude y con ChatGPT».
- [x] **Ayuda de la app**: una sección por programa (Claude Code, Claude en claude.ai y sus apps,
  ChatGPT) y la regla actualizada.
- [x] Runbook y spec v1.8 (A7 y A9 ampliadas).

**Lo que se apoyó en fuentes y lo que no**

- Cómo se crea la conexión en ChatGPT, y que exige un plan Business, Enterprise o Edu en la web:
  la ayuda de OpenAI leída el 2026-12-16. Los nombres exactos de los campos de autenticación con
  clave de API no aparecen ahí; la ayuda de Emaús los describe como se ven en pantalla y hay que
  confirmarlos con la primera conexión real.
- Que OpenAI entrena con el contenido de las cuentas personales salvo que se apague, y que con
  los productos de negocios (ChatGPT Team o Business, Enterprise y la API) no entrena por defecto:
  su política «How your data is used to improve model performance». No dice nada específico sobre
  conectores. La razón social y el país salen de su política de privacidad.
- **Sin probar:** una conexión real desde ChatGPT a Emaús. Nadie del equipo tiene confirmado un
  plan que lo permita. La sección se publicó tal como se escribió, con su OK: la primera persona
  que la siga confirma los nombres de los campos de autenticación, y si algo no casa se corrige.

## M6.7 — La marca de negativa no viaja con el guardado de la ficha (2026-12-18)

Hallazgo del cierre de M6.6, sacado a mano sobre el diff del PR #20.

- **Qué pasaba.** `EditParticipantForm` guarda la ficha entera, así que cada «Guardar» mandaba
  `aiAssistantOptOut` con el valor que el formulario tenía al abrirse. Un formulario abierto
  antes de que alguien marcara la negativa, o una edición guardada sin señal y reenviada después,
  la revirtiera sin pasar por la confirmación del interruptor. Reproducido en el navegador sobre
  el dev: con el formulario abierto en una pestaña y la negativa marcada desde otra, el
  «Guardar» de la primera respondió 200 y la negativa desapareció.
- **Arreglo.** El guardado genérico ya no lleva esa clave: solo el interruptor la manda, y él
  pide confirmación para quitarla. Prueba en `EditParticipantForm.test.ts`: se escribió primero y
  falló contra el código sin arreglo. El mismo escenario del navegador, con el arreglo, deja la
  negativa en su lugar. No se tocó el servidor: rechazar la clave cuando llega con otros campos
  rompería el guardado a quien todavía tenga el bundle anterior en caché.
- **De paso.** El comando de Claude Code del runbook lleva `--scope user`, como el de la ayuda.
