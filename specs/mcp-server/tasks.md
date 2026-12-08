# Tasks: servidor MCP

> `[P]` = paralelizable con las otras `[P]` del mismo hito. Al cerrar cada hito: marcar las
> casillas y anotar aquí las **desviaciones** respecto a `plan.md` (qué se hizo distinto y por
> qué). Compuerta entre hitos: OK de commit de Leonardo.

## Antes de M0 — cerrar decisiones

- [x] Leonardo cierra A1-A6 (2026-12-08). A3 cambió: WhatsApp asistido por enlace.
- [x] `spec.md` a v1.1 con lo cerrado; `research.md` §8 y `plan.md` §5 con el diseño de A3.
- [ ] Texto de privacidad (A6): arrancarlo ya con quien firma; bloquea M6, no el desarrollo.

## M0 — Spike de verificación externa (sin código de producto)

Objetivo: convertir en hechos lo marcado «por verificar» en `research.md` §5 y §9.

- [ ] Leer entera la revisión vigente de la spec MCP de autorización; anotar endpoints
      `/.well-known/` exactos y si el registro dinámico sigue siendo necesario.
- [ ] Leer la doc de autenticación de conectores de Claude; confirmar CIMD, callback y qué
      pide claude.ai frente a Claude Code.
- [ ] Elegir línea del SDK (1.x vs v2) y versión exacta; comprobar compatibilidad con el zod
      del repo y si trae helpers de AS reutilizables con almacenamiento propio.
- [ ] Prototipo desechable fuera de `apps/api`: servidor MCP mínimo con una tool, sin auth,
      conectado desde Claude Code. Confirma transporte sin estado y respuesta JSON.
- [ ] Reescribir `research.md` §5 con lo verificado y ajustar `plan.md` §3-§4 si cambia algo.

**Salida**: `research.md` sin «por verificar» en §5; versiones fijadas.

## M1 — Bearer en el API + esqueleto MCP

Probable con un token emitido por script, antes de que exista OAuth.

- [ ] Test que fija el supuesto de D4: asignar `req.user` hace pasar `isAuthenticated`.
- [ ] Migración única `CreateOAuthTables` (las tres tablas) + entidades + `clearOrder` de tests.
- [ ] `oauthService`: emitir, hashear, validar y revocar tokens (sin flujo de autorización aún).
- [ ] `middleware/bearerAuth.ts` con scope, rutas vetadas, usuario inactivo y `MCP_ENABLED`.
- [ ] Salto de CSRF solo para requests autenticadas por bearer + test del criterio 13.
- [ ] `AuditContext.channel` / `oauthClientId` y su escritura en `metadata` de la auditoría.
- [ ] `[P]` Rate limit por usuario para `/api/mcp`; tratamiento del loopback (R17).
- [ ] `[P]` `mcp/server.ts`, `apiClient.ts`, `toolRegistry.ts`, `errors.ts`, `sanitize.ts`.
- [ ] `[P]` Tools `whoami` y `list_my_retreats`.
- [ ] Script de desarrollo que emite un token para un usuario (solo `NODE_ENV=development`).
- [ ] Dependencias a `rollupOptions.external`; `pnpm --filter api build`; arrancar `dist/index.js`.

**Verificación**: Claude Code con cabecera estática contra el dev del worktree lista y ejecuta
las dos tools; usuario sin retiros recibe lista vacía; token revocado → 401.

## M2 — Catálogo de lectura (15 tools restantes)

- [ ] `resolvers.ts` (retiro por nombre/activo, participante por nombre/`idOnRetreat`,
      ambigüedad → candidatos).
- [ ] `[P]` `tools/retreat.ts`, `tools/participants.ts`
- [ ] `[P]` `tools/tables.ts`, `tools/beds.ts`
- [ ] `[P]` `tools/payments.ts` (pagos, resumen, deudas)
- [ ] `[P]` `tools/inventory.ts`, `tools/responsibilities.ts`
- [ ] `[P]` `tools/schedule.ts`, `tools/tasks.ts`, `tools/teams.ts`, reporte de playeras
- [ ] Fixture de integración con un usuario por rol; matriz rol × tool de lectura generada
      desde `role_permissions`.
- [ ] Test que recorre el catálogo y falla si aparece un campo de `SENSITIVE_HEALTH_FIELDS`.
- [ ] Test de arquitectura: `mcp/tools/` no importa services/entidades; `permission` declarado
      coincide con el guard de la ruta.
- [ ] Filtrado de `tools/list` por permisos y scope (R10).

**Verificación**: criterios 3, 7, 8 (lado lectura) y 9.

## M3 — Escritura núcleo (14 tools)

- [ ] Por cada tool, leer el controller que invoca y fijar: campos aceptados, validaciones,
      si soporta `Idempotency-Key`, qué devuelve. Anotar aquí lo que difiera del plan.
- [ ] Determinar qué endpoint cambia el estado de un participante (espera, cancelación) antes
      de diseñar `set_participant_status`; si no hay uno limpio, la tool sale de v1.
- [ ] `[P]` Mesas (5 tools) · `[P]` Camas (3) · `[P]` Pagos (2) · `[P]` Participantes (3) ·
      `[P]` Inventario (1)
- [ ] Anotaciones `readOnlyHint` / `destructiveHint` y devolución del estado resultante (R14).
- [ ] Matriz rol × tool de escritura; test de que un token `emaus:read` no escribe.
- [ ] Test de que la escritura emite el evento realtime y la fila de auditoría con canal `mcp`.

**Verificación**: criterios 4, 5, 6 (sembrando un `treasurer`) y 8.

## M4 — OAuth completo y web

- [ ] Endpoints de metadatos `/.well-known/` + proxy en el Vite de dev.
- [ ] `GET /api/oauth/authorize` + persistencia de la solicitud.
- [ ] `[P]` Registro de clientes: CIMD con protección SSRF (y registro dinámico si M0 lo pide).
- [ ] `[P]` `POST /api/oauth/token` (code + PKCE, refresh rotativo, reúso) y `/revoke`.
- [ ] `[P]` `OAuthConsentView.vue` + ruta + i18n + tests.
- [ ] `[P]` «Aplicaciones conectadas» en el perfil + endpoints de grants + tests.
- [ ] Revocar tokens al desactivar usuario y al cambiar contraseña.
- [ ] Job de purga de solicitudes y tokens vencidos.
- [ ] Regla de A1 (quién puede conectar) en la decisión de consentimiento.
- [ ] Texto de privacidad del consentimiento según A6 — lo cierra quien firma.
- [ ] Suite de seguridad del AS (`plan.md` §3, una prueba por regla).

**Verificación**: criterios 1, 2 (con túnel), 10, 11 y 18.

## M5 — Escritura de coordinación (8 tools) y WhatsApp asistido (2)

- [ ] `[P]` Responsabilidades (2) · `[P]` Minuto a Minuto (2) · `[P]` Tareas pre-retiro (2) ·
      `[P]` Equipos de servicio (2)
- [ ] `[P]` Mover `buildWhatsAppSendLink` y compañía, y `convertHtmlToWhatsApp`, a
      `@repo/utils` con re-export en la web; suites de web verdes sin tocar los consumidores.
- [ ] `list_message_templates` y `prepare_whatsapp_message` (depende de la tarea anterior):
      resolución de variables, R22, discriminar HTML de texto plano, registro en historial.
- [ ] Tests: lada por país, sin teléfono → error, variable no resoluble → error sin enlace,
      plantilla HTML convertida, registro creado con canal `mcp`.
- [ ] Ampliar las matrices de M2/M3.

**Verificación**: criterios 16 y 17.

## M6 — Endurecimiento y entrega

- [ ] `nginx.conf`: `location /.well-known/oauth-`; probar streaming a través de nginx.
- [ ] `docs/features/mcp-server.md` + ayuda in-app «Conectar Claude».
- [ ] Revisión de seguridad del diff completo (skill `security-best-practices`).
- [ ] Criterios 12, 14 y 15; medir memoria y latencia del API con el MCP en uso.
- [ ] Reconciliación: repasar `spec.md`, `research.md` y `plan.md` enteros contra lo
      construido; escribir lo descartado y por qué; pasar la spec a modo retroactivo.
- [ ] Runbook de encendido en prod (nginx → variables → `MCP_ENABLED`) para que lo ejecute
      Leonardo. **No se enciende sin su OK explícito.**

## Dependencias entre hitos

```
decisiones → M0 → M1 → M2 → M3 ─┬→ M5 ─→ M6
                    └──→ M4 ────┘
```

M4 (OAuth + web) solo depende de M1, así que puede ir en paralelo con M2-M3: dos frentes
desde el cierre de M1. Dentro de M2, M3 y M5 las tools `[P]` son independientes entre sí
(un archivo por área).

## Desviaciones

_(vacío — se llena al cerrar cada hito)_
