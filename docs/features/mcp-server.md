# MCP de Emaús — operación

> Cómo conectar Claude, crear tokens, revocar y apagar. Specs completas en
> `specs/mcp-server/`. Verificado en dev el 2026-12-09 (M1.9).

## Qué es

Servidor MCP montado en el API (`/api/mcp`, specs/mcp-server): Claude consulta y opera los
retiros donde el usuario es admin, con los mismos permisos que la web. El catálogo son 39 tools
(17 lectura, 12 escritura núcleo, 8 coordinación, 2 WhatsApp asistido).

## Activarlo y apagarlo

- Variable `MCP_ENABLED=true` en `.env.production` (o `apps/api/.env` en dev). Sin ella, el
  endpoint responde 404 y los tokens no autentican — apagarlo no requiere deploy de código,
  solo cambiar la variable y reiniciar pm2. El ítem «Acceso desde Claude» no desaparece del
  menú: la página dice que aún no está activado. Para eso `GET /api/api-tokens/status` es la
  única ruta de tokens que responde con el MCP apagado (solo devuelve el indicador y si el
  usuario es elegible); las demás siguen en 404.
- Con `MCP_ENABLED` activo, crear el primer token exige sesión web: «Acceso desde Claude» en
  Configuración (solo superadmin o admin de retiro).

## Conectar Claude Code

```bash
claude mcp add --transport http emaus http://emaus.cc/api/mcp \
  --header "Authorization: Bearer <tu-token>"
```

El token se crea en Configuración → «Acceso desde Claude» (se muestra una sola vez). En
claude.ai: añadir como conector personalizado la URL `https://emaus.cc/api/mcp` con la misma
cabecera.

## Seguridad (qué hereda y qué garantiza)

- El token NO es una sesión: no abre rutas de administración ni web.
- Alcances: `emaus:read` (solo lectura) y `emaus:write`. La creación del token elige el
  alcance; la barrera real son los permisos REST del usuario en cada retiro.
- A1/R25: solo superadmin y admin de retiro pueden tener tokens; si el usuario deja de serlo,
  el token deja de funcionar al instante (sin revocación manual).
- Toda escritura queda en la auditoría de dominio con `channel: 'mcp'` y el id del token en
  `metadata.apiTokenId`.
- Cambiar la contraseña revoca todos los tokens del usuario.
- Tokens guardados hasheados (SHA-256); el valor se muestra una vez al crear.
- WhatsApp asistido NO envía: devuelve el enlace y registra el intento en el historial.
- Tope del transporte: 60 llamadas por usuario por minuto; la siguiente recibe 429.

## Pruebas

`apps/api/src/tests/mcp`. El arnés (`harness.setup.test.ts`) compila el bundle, lo arranca sobre
una base construida desde cero con las migraciones reales y con datos ficticios, y llama a las 39
tools contra el API real (~6 s); no necesita ninguna base de desarrollo, así que corre igual en
CI. Las suites de contrato de cada tool usan un cliente simulado y aceptan cualquier petición:
lo que prueba que una tool llama la ruta correcta con la forma correcta es el arnés.

## Emergencias

- Revocar un token: Configuración → «Acceso desde Claude» → Revocar (o
  `DELETE /api/api-tokens/:id` con sesión).
- Revocar TODOS los tokens de un usuario: cambiarle la contraseña, o
  `POST /api/api-tokens` no tiene batch — borrar filas de `api_token` del usuario con
  `revokedAt = now` es el camino manual.
- Apagar todo: `MCP_ENABLED=false` + reinicio pm2.
