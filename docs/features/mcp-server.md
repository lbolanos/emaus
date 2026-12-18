# MCP de Emaús — operación

> Cómo conectar Claude, crear tokens, revocar y apagar. Specs completas en
> `specs/mcp-server/`. Verificado en dev el 2026-12-09 (M1.9).

## Qué es

Servidor MCP montado en el API (`/api/mcp`, specs/mcp-server): Claude consulta y opera los
retiros donde el usuario es admin, con los mismos permisos que la web. El catálogo son 39 tools:
18 de lectura y 21 de escritura (12 núcleo, 8 de coordinación y 1 de WhatsApp asistido); la lista
con su ruta REST está en `specs/mcp-server/plan.md` §5.

## Activarlo y apagarlo

- Variable `MCP_ENABLED=true` en `.env.production` (o `apps/api/.env` en dev), junto con
  `MCP_PUBLIC_URL=https://emaus.cc/api/mcp`. Sin ella, `/api/mcp` no atiende (403 o 404 sin
  token, 401 con uno) y los tokens no autentican — apagarlo no requiere deploy de código, solo
  cambiar la variable y reiniciar pm2. El ítem «Acceso desde Claude» no desaparece del menú: la
  página dice que aún no está activado. Para eso `GET /api/api-tokens/status` es la única ruta
  de tokens que responde con el MCP apagado (solo devuelve el indicador y si el usuario es
  elegible); las demás siguen en 404.
- Con `MCP_ENABLED` activo, crear el primer token exige sesión web: «Acceso desde Claude» en
  Configuración (solo superadmin o admin de retiro), y aceptar la **regla de uso** que muestra
  el diálogo. Sin aceptarla el API responde 400 y guarda en el token cuándo se aceptó.
- La ayuda dentro de la app para esa página es `apps/web/src/docs/{es,en}/claude-access.md`.

## Regla de uso

Cada administrador la acepta al crear un token. Lo que hace el proveedor con los datos depende
de la cuenta con la que se conecte, y esa cuenta no es de Emaús (especificación A7-A9):

1. Cuenta donde el proveedor no entrene con los datos. Anthropic: API, Team o Enterprise, o Pro o
   Max con la mejora del modelo apagada; nunca el plan gratuito. OpenAI: un espacio de trabajo
   Business o Enterprise (OpenAI publica que no entrena por defecto con el contenido de esos
   planes; con las cuentas personales entrena salvo que uno lo apague).
2. Solo con Claude y con ChatGPT. Otro asistente u otro proveedor de modelos, aunque el programa
   sea Claude Code, es otro destinatario que el aviso de privacidad no nombra.
3. Sin `/feedback`, `/bug` ni `/share` de Claude Code en sesiones con datos de participantes:
   suben la conversación.
4. Computadora propia y con candado: Claude Code guarda ahí la conversación durante 30 días.

Los tokens creados antes de la regla siguen valiendo. Lo que publica cada proveedor sobre
entrenamiento cambia: antes de tocar esta regla o el aviso, volver a leerlo (el 2026-12-16 se
leyeron las políticas de Anthropic y de OpenAI).

## Conectar

El servidor habla MCP, así que acepta cualquier cliente que hable ese protocolo con una cabecera
de portador. Los pasos para cada programa están en la ayuda de la app
(`apps/web/src/docs/{es,en}/claude-access.md`). Resumen:

```bash
claude mcp add --scope user --transport http emaus https://emaus.cc/api/mcp \
  --header "Authorization: Bearer <tu-token>"
```

`--scope user` deja el servidor disponible en cualquier carpeta; sin él, Claude Code solo lo usa
en el proyecto donde se corrió el comando.

Siempre con `https`: por `http://` el token viajaría en claro en la primera petición, antes de
cualquier redirección. El token se crea en Configuración → «Acceso desde Claude» (se muestra una
sola vez). En claude.ai y en la app de escritorio se añade como conector personalizado con la
URL `https://emaus.cc/api/mcp` y «Authorization: Bearer». En ChatGPT es un plugin con servidor
MCP propio; según la ayuda de OpenAI (leída el 2026-12-16) exige un plan Business, Enterprise o
Edu, y la conexión con Emaús todavía no se probó desde ahí.

Cuando una persona pide que sus datos no se usen con el asistente, el coordinador abre su ficha
y marca «No usar con asistentes de IA». Desde ese momento ningún asistente puede operar ningún
retiro en el que esa persona esté inscrita: las tools responden que el retiro se trabaja desde la
web, y «Acceso desde Claude» lista esos retiros. La marca solo cambia desde ese interruptor, que
pide confirmación para quitarla: el guardado normal de la ficha no la envía, así que un
formulario abierto antes de la negativa no la revierte.

## Seguridad (qué hereda y qué garantiza)

- El token NO es una sesión: fuera de `/api/mcp` y de `whoami` no abre ninguna ruta, ni del REST
  ni de la gestión de tokens. Las tools llaman al REST desde el propio servidor, con una prueba
  que un cliente no puede fabricar; salud, contactos de emergencia y borrados solo existen en la
  web.
- Los IDs que recibe una tool tienen un formato cerrado (letras, dígitos, `-` y `_`): ninguno
  puede reescribir la ruta que la tool llama.
- Alcances: `emaus:read` (solo lectura) y `emaus:write`. La creación del token elige el
  alcance; la barrera real son los permisos REST del usuario en cada retiro.
- A1/R25: solo superadmin y admin de retiro pueden tener tokens; si el usuario deja de serlo,
  el token deja de funcionar en la llamada siguiente, sin revocación manual (la elegibilidad se
  lee de las tablas de roles en cada uso, no de la caché de permisos).
- Toda escritura queda en la auditoría de dominio con `channel: 'mcp'` y el id del token en
  `metadata.apiTokenId`.
- Cambiar la contraseña revoca todos los tokens del usuario.
- Tokens creados antes del 2026-12-16, cuando empezó a pedirse la regla de uso, siguen valiendo.
- **Negativa (R26):** en un retiro donde alguien pidió no usar el asistente, toda tool falla
  antes de leer o escribir, con un mensaje que dice por qué. Alcanza al superadmin y a todos
  los retiros donde esa persona esté inscrita. Se impone junto a la autorización por retiro del
  REST, no tool por tool: `apps/api/src/tests/mcp/optOut.setup.test.ts` recorre las 39 tools y
  hace fallar a cualquier ruta que se olvide.
- Tokens guardados hasheados (SHA-256); el valor se muestra una vez al crear.
- WhatsApp asistido NO envía: devuelve el enlace y registra el intento en el historial.
- Tope del transporte: 60 llamadas por usuario por minuto; la siguiente recibe 429. Antes de
  eso, un tope por IP acota lo que cuesta un aluvión de tokens inventados.
- El texto libre que devuelven las tools (notas, descripciones) viaja marcado como
  `untrustedText` y cada descripción de tool dice que es dato, no instrucción.

## Pruebas

`apps/api/src/tests/mcp`. El arnés (`harness.setup.test.ts`) compila el bundle, lo arranca sobre
una base construida desde cero con las migraciones reales y con datos ficticios, y llama a las 39
tools contra el API real (~6 s); no necesita ninguna base de desarrollo, así que corre igual en
CI. `boundary.setup.test.ts` hace lo mismo con la frontera del token: qué responde el REST a un
token válido fuera del MCP, qué hacen las tools con un id hostil, la revocación, el vencimiento y
el MCP apagado. `limits.setup.test.ts` lo repite con los limitadores encendidos. `optOut.setup.test.ts` lo repite con una persona que se
negó al asistente: las 39 tools responden la negativa y la base no cambia. Las suites de
contrato de cada tool usan un cliente simulado y aceptan cualquier petición: lo que prueba que una
tool llama la ruta correcta con la forma correcta es el arnés. Para medir memoria y latencia,
`MCP_MEASURE=1 pnpm --filter api test -- src/tests/mcp/measure.setup.test.ts`.

## Encenderlo en producción

El código llega a master con el MCP apagado: nada cambia para nadie hasta que se cambien dos
variables. **No se enciende sin el OK explícito de Leonardo**, y antes tienen que cumplirse dos
cosas:

1. El aviso de privacidad y la pantalla de consentimiento ya dicen, con todas las letras, que
   los datos de participantes pasan por Claude (decisión A6 de la spec). Están desde el
   2026-12-14, en los dos idiomas: el aviso (`/privacy`), el consentimiento del registro y el
   aviso del diálogo de crear token. Si alguno deja de decirlo, una prueba del web falla.
2. Hay un respaldo reciente de la base (el `backup-db.sh` de siempre).

Pasos:

1. Mirar el estado antes: `POST https://emaus.cc/api/mcp` sin token responde 403 o 404.
2. En el servidor, cambiar en `apps/api/.env.production` **solo estas dos líneas**, con el
   procedimiento de siempre para tocar una variable en prod (respaldo del archivo, `sed` de esas
   líneas, `pm2 restart emaus-api --update-env`, esperar el health en el puerto 3001 — más de
   tres segundos de arranque): `MCP_ENABLED=true` y `MCP_PUBLIC_URL=https://emaus.cc/api/mcp`.
   El comando exacto está en el skill `secrets-management`; nunca subir el `.env.production`
   local entero.
3. Verificar desde fuera, antes de crear ningún token:
   - `POST https://emaus.cc/api/mcp` sin token → 401 con cabecera `WWW-Authenticate: Bearer`.
   - `POST https://emaus.cc/api/mcp` con `Authorization: Bearer inventado` → 401.
   - Con sesión en la web, Configuración → «Acceso desde Claude» muestra la dirección y el
     formulario, ya no el aviso de «aún no está activado».
4. Prueba de extremo a extremo, con Leonardo y con datos reales:
   - Un token de **solo lectura** a 30 días desde la página; conectarlo en Claude Code;
     `whoami`, `list_my_retreats` y una lectura de su retiro.
   - Un token de **lectura y escritura**; registrar un pago pequeño de prueba y verlo en la web
     y en la auditoría de dominio con canal `mcp`.
   - La respuesta en streaming a través de nginx, que es lo único que no se pudo probar antes
     (`specs/mcp-server/research.md` §9). Con el token de solo lectura:

     ```bash
     curl -s https://emaus.cc/api/mcp \
       -H "Authorization: Bearer <tu-token>" \
       -H 'Content-Type: application/json' \
       -H 'Accept: application/json, text/event-stream' \
       -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami","arguments":{}}}'
     ```

     Debe responder `event: message` y, debajo, `data: {…}` con el usuario. Cortado, vacío o
     con HTML: revisar `proxy_buffering` y `proxy_read_timeout` del `location /api`.
   - Revocar los dos: la llamada siguiente recibe 401.
5. Los primeros días: memoria del API en `pm2 monit` (pm2 lo reinicia al pasar de 700 MB), y
   los 429 en sus logs. Lo medido en local está en `specs/mcp-server/tasks.md` (M6.2).
6. **Retiros con inscritos anteriores al aviso.** El consentimiento del registro solo nombra a
   Claude desde el 14 de diciembre de 2026. Antes de conectar Claude a los datos de un retiro
   que tenga inscritos de antes de esa fecha, mándales el aviso actualizado con el texto de
   abajo (desde la web, a los inscritos del retiro). Mientras no se les avise, ese retiro se
   trabaja desde la web.

   > **Asunto: Actualización del aviso de privacidad de Emaús**
   >
   > Hola {nombre}:
   >
   > Te escribimos porque estás inscrito en {retiro} y actualizamos nuestro aviso de
   > privacidad. Los administradores del retiro ahora pueden usar un asistente de inteligencia
   > artificial (Claude, de Anthropic PBC) para consultarlo y organizarlo. Si lo hacen, se envían
   > a Anthropic datos como tu nombre y contacto, mesa y cama, tallas y pagos, tareas y equipos,
   > que se procesan fuera de México. Los datos de salud y los contactos de emergencia nunca se
   > envían.
   >
   > Puedes leer el aviso completo en https://emaus.cc/privacy. Si no quieres que el asistente se
   > use con tus datos, responde a este correo y no lo conectaremos a tu retiro.

   Si alguien responde pidiendo que no se use, se marca su ficha («No usar con asistentes de
   IA») y el retiro queda fuera del alcance de Claude.

Apagarlo es al revés y surte efecto en el reinicio: `MCP_ENABLED=false`. Los tokens no se
borran, dejan de autenticar. Para cortar uno solo, revocarlo en la página; para todos los de un
usuario, cambiarle la contraseña.

## Emergencias

- Revocar un token: Configuración → «Acceso desde Claude» → Revocar (o
  `DELETE /api/api-tokens/:id` con sesión).
- Revocar TODOS los tokens de un usuario: cambiarle la contraseña, o
  `POST /api/api-tokens` no tiene batch — borrar filas de `api_token` del usuario con
  `revokedAt = now` es el camino manual.
- Apagar todo: `MCP_ENABLED=false` + reinicio pm2.
