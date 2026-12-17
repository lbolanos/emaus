# Spec: servidor MCP para operar un retiro desde Claude

> SDD spec — versión 1.8 (2026-12-16). Estado: **construido (M0-M6 y M6.5) y probado de extremo a
> extremo sobre el bundle real**; en master. A6 está implementada y el encendido en
> producción se hace con el runbook de `docs/features/mcp-server.md`. Modo retroactivo desde
> v1.5: lo que sigue dice lo que el sistema hace. v1.8 abrió A7 y A9 a OpenAI (conectarse desde
> ChatGPT). v1.7 cerró lo que siguió de A6 (A7-A10: el tercero nombrado, la forma de negarse, la
> regla de uso y los cambios al aviso). v1.6 cerró A6. v1.5 incorporó la revisión
> de seguridad (M6.1): R5 cerrada, R12 con formato de id, R17 por usuario, R25 sin caché, y el
> criterio 5 leído bajo A1.
> v1.4 corrigió el criterio 12: con el interruptor apagado, el estado de tokens responde.
> v1.3 cerró D3 con Leonardo.
> v1.2 incorporó la verificación externa (`research.md` §5 y §10): fija el SDK, confirma el
> transporte sin estado y reabrió D3. v1.1 cerró A1-A6 (A3: envío asistido por enlace de
> WhatsApp). v1.0 era el borrador para revisión.
>
> **Prerrequisito**: el MCP hereda las reglas de autorización del REST (D6). El arreglo de
> esas reglas (S1-S4 + H1-H6 + ronda 2) se fusionó a master el 2026-12-08 — cumple.

**Branch**: `worktree-mcp-retreat-server` · **Fecha**: 2026-12-08

> Repo público: sin PII y sin detalle explotable. Cualquier hallazgo de seguridad sobre el
> código actual va por canal aparte, no en estos archivos.

## Problema

Operar un retiro hoy exige la web: buscar un caminante, moverlo de mesa, registrar un pago o
revisar qué cama quedó libre son varios clics en pantallas distintas. El equipo coordinador ya
usa Claude a diario y no hay forma de que Claude vea ni toque el retiro. Lo más cercano es
«Jessy», el chat interno de la app (`research.md` §2): vive dentro de la web, usa el modelo que
tenga configurado el servidor y sus herramientas no son accesibles desde fuera.

## Objetivo

Un servidor MCP remoto, parte del sistema Emaús, al que un usuario conecta **su** Claude
(claude.ai, Claude Desktop, Claude Code) con **su** cuenta de Emaús, y desde el que puede
consultar y modificar los retiros a los que tiene acceso — **exactamente con los permisos de su
rol, ni uno más**.

## Historias de usuario

1. Como coordinador, conecto Emaús en Claude una vez (inicio de sesión + pantalla de
   consentimiento) y pregunto «¿cuántos caminantes confirmados llevamos y quién falta de pago?».
2. Como encargado de logística, le pido a Claude «pasa a Fulano a la mesa 4 y dale una cama en
   planta baja»; Claude lo hace y el cambio aparece en la web con mi nombre en la auditoría.
3. Como tesorero, registro un pago dictándolo; un servidor raso (`regular_server`) que intenta
   lo mismo recibe «no tienes permiso», igual que en la web.
4. Como usuario con rol distinto en dos retiros, Claude me dice qué puedo hacer en cada uno
   antes de intentarlo.
5. Como usuario, veo en mi perfil qué aplicaciones tienen acceso a mi cuenta y revoco una.
6. Como superadmin, apago el MCP completo con una variable de entorno, sin deploy de código.

## Decisiones de diseño (recomendadas, por cerrar)

- **D1 — Vive dentro de `apps/api`, montado en `/api/mcp`, transporte Streamable HTTP sin
  estado.** Un solo proceso, un solo deploy; nginx ya proxia `/api`. Sin estado = sin sesiones
  MCP en memoria, sobrevive a un `pm2 restart`. Verificado en prototipo (`research.md` §10):
  la v2 del SDK corre sobre el Express 4 del repo y atiende a la vez a clientes de la revisión
  `2026-07-28` y de las anteriores. *Descartado*: app aparte `apps/mcp` (segundo
  proceso en un Lightsail justo de RAM, segundo pipeline); servidor local stdio (no sirve a
  claude.ai ni al móvil, y obliga a repartir credenciales).
- **D2 — Las tools no tocan services ni repositorios: llaman al propio API REST por loopback,
  con el token del usuario.** Cada tool es un envoltorio fino sobre uno o varios endpoints. Así
  la autorización, la validación zod, el filtrado de campos sensibles, la auditoría de dominio
  y los eventos realtime son **los mismos** que los de la web, por construcción y no por copia.
  *Descartado*: invocar services directo (patrón de Jessy): duplica las reglas de acceso en un
  segundo lugar que deriva del primero, y buena parte de la lógica vive en controllers
  (`research.md` §3).
- **D3 — Autenticación: CERRADA en v1.3 — D3-a, token de acceso personal.** Leonardo la
  cerró el 2026-12-08 con la recomendación. La v1.0 afirmaba que un token estático no sirve
  como conector de claude.ai; al leer la guía de Claude resultó falso: los conectores
  personalizados aceptan una credencial fija en una cabecera, en todos los planes
  (`research.md` §5). Los dos caminos comparten el middleware bearer y la tabla de tokens
  (D4):
  - **D3-a — Token de acceso personal (ELEGIDO para v1).** El usuario lo crea en su perfil
    de Emaús (alcance y vencimiento), lo ve una sola vez y lo pega en Claude. Se guarda
    hasheado; vence a los 90 días como máximo; se revoca desde el perfil. Sin ningún
    endpoint público nuevo. Límite conocido: en una organización Team/Enterprise de Claude,
    si un Owner añade el conector, todos los miembros envían la misma clave y actúan como el
    dueño del token. Con A1 (solo `superadmin` y `admin`) y A5 (conector a mano) el riesgo es
    acotado, y el diálogo de creación lo advierte.
  - **D3-b — OAuth 2.1 con PKCE y servidor de autorización propio (M7, posterior).** Cada
    usuario entra con su cuenta desde Claude, sin copiar nada; access token de 1 h y refresh
    rotativo. Registro de clientes solo por Client ID Metadata Documents (el registro
    dinámico quedó obsoleto en la especificación) y solo para documentos alojados en
    `claude.ai`. Es el camino al abrir el acceso a más roles o a organizaciones; su diseño
    queda en `plan.md` §10.
  *Descartado*: delegar en un proveedor externo (Auth0 y similares: costo y otra cuenta que
  cuidar para ~50 usuarios).
- **D4 — Un middleware «bearer» en el API convierte el token en `req.user`.** A partir de ahí
  todo el pipeline existente (`isAuthenticated`, `requirePermission`, `requireRetreatAccess`,
  `auditContext`) funciona sin cambios. Las requests con bearer no llevan cookie, así que no
  pasan por CSRF (que protege a la cookie); las de cookie siguen igual.
- **D5 — Scopes del token: `emaus:read` y `emaus:write`.** Permiso efectivo = permisos del rol
  ∩ scope concedido. El consentimiento ofrece «solo lectura» por defecto; escritura es opt-in.
  Un token `emaus:read` solo puede hacer `GET` en el loopback — se impone en el middleware, no
  en cada tool.
- **D6 — El MCP no añade ni relaja reglas de RBAC: las hereda.** Si una regla debe endurecerse,
  se endurece en el REST y el MCP la recibe gratis.
- **D7 — Catálogo curado por tarea, no un espejo de los ~700 endpoints.** Tools con nombre de
  intención (`move_walker_to_table`), no de ruta. Cada una declara `readOnlyHint` /
  `destructiveHint` para que Claude pida confirmación en las que mutan. Catálogo en `plan.md` §5.
- **D8 — Sin tools de borrado, de administración ni de envío desde el servidor en v1.** Nada de eliminar retiros,
  participantes o casas; nada de usuarios, roles, invitaciones ni overrides de permisos.
- **D9 — Trazabilidad: cada escritura queda en la auditoría de dominio marcada como hecha por
  MCP y con qué cliente.** Y cada token registra su último uso.
- **D10 — Interruptor `MCP_ENABLED` (apagado por defecto).** Apagado: `/api/mcp` y los endpoints
  OAuth responden 404 y el middleware bearer rechaza todo token. Permite llevar el código a
  master sin exponerlo.

## Decisiones de producto (cerradas con Leonardo, 2026-12-08)

- **A1 — Quién puede conectar: solo `superadmin` y `admin` de algún retiro en v1.** Lista
  corta mientras se gana confianza; abrir al resto de roles es cambiar una condición.
  *Descartado*: cualquier usuario con un retiro activo desde el día uno.
- **A2 — Datos de salud, contactos de emergencia y cartas de familias: nunca salen por MCP en
  v1**, tenga el rol que tenga (se eliminan en la capa MCP). v2 evalúa un scope
  `emaus:health` con consentimiento explícito.
- **A3 — WhatsApp por envío asistido, igual que la web.** El MCP **no envía nada**: una tool
  prepara el mensaje y devuelve el enlace `api.whatsapp.com/send?phone=…&text=…`; el usuario
  lo abre y manda desde su propio WhatsApp. Es el mismo mecanismo que `MessageDialog` en la
  web (`research.md` §8). Un destinatario por llamada. Correo, secuencias y cualquier envío
  que salga del servidor siguen fuera de v1. *Cambió respecto a la recomendación inicial*
  (dejar toda la mensajería fuera): el enlace no dispara nada por sí solo, así que el riesgo
  de un envío masivo accidental no aplica.
- **A4 — Comunidades** (miembros, reuniones, asistencia): fase posterior; v1 es el retiro.
- **A5 — Distribución: conector personalizado que cada usuario añade a mano con la URL.**
  Sin publicar en el directorio de Claude.
- **A6 — Privacidad: se actualiza el aviso de privacidad y la pantalla de consentimiento dice
  con todas las letras que los datos de participantes pasan por Claude.** El texto lo cierra
  quien firma por la organización; bloquea el encendido en producción, no el desarrollo.
  *Cerrada el 2026-12-14*: cuatro textos, en español y en inglés —el aviso (Terceros y Uso de
  la información), el consentimiento del registro de caminantes y de servidores, y el aviso del
  diálogo de crear token—; todos dicen que Claude consulta datos de participantes y que salud
  y contactos de emergencia nunca se envían.
- **A7 — Anthropic y OpenAI son terceros, no encargados** (cerrada el 2026-12-16; ampliada ese
  mismo día a OpenAI, cuando Leonardo pidió instrucciones para conectarse también desde ChatGPT).
  Emaús no tiene contrato con ellos: la cuenta es del administrador. El aviso los nombra con
  razón social y país («Anthropic PBC» y «OpenAI OpCo, LLC, ambas de Estados Unidos»), lista los
  datos que se envían y dice que la transferencia se basa en el consentimiento de la persona.
  *Descartado*: llamarlos encargados; solo lo serían si la comunidad abriera su propia cuenta con
  condiciones comerciales. *Descartado*: abrir el aviso a cualquier proveedor sin nombrarlo; un
  proveedor nuevo entra cuando se añade al aviso y a la regla, no antes.
- **A8 — Una persona puede negarse, y su negativa alcanza al retiro entero.** La marca
  `aiAssistantOptOut` vive en la ficha y la pone el coordinador desde la web cuando la persona
  lo pide. Mientras alguien del retiro la tenga, ninguna tool del MCP puede operar ese retiro:
  ni lecturas, ni escrituras, ni el superadmin. La web sigue igual. *Descartado*: excluir solo
  a esa persona de los resultados — es una disciplina por tool que una tool nueva olvida, y un
  descuido le entrega al modelo justamente lo que la persona no quiso compartir.
- **A9 — Regla de uso aceptada por token.** Sin aceptarla el API no crea el token y guarda
  cuándo se aceptó. La regla: cuenta donde el proveedor no entrene con los datos (Anthropic:
  API, Team o Enterprise, o Pro o Max con la mejora del modelo apagada, nunca el plan gratuito;
  OpenAI: un espacio Business o Enterprise), solo Claude y ChatGPT, sin `/feedback`, `/bug` ni
  `/share` de Claude Code en sesiones con datos de participantes, y computadora propia con
  candado.
- **A10 — El aviso dice cómo se entera la gente de sus cambios**, y cuando un cambio afecta a
  personas ya inscritas se les avisa por correo (LFPDPPP, artículo 15, fracción VI).

## Requerimientos

**Conexión y autenticación**

Comunes a los dos caminos de D3:

- **R1** — `POST /api/mcp` habla MCP por Streamable HTTP sin estado y atiende tanto la
  revisión `2026-07-28` como las anteriores. Sin token válido responde 401 con
  `WWW-Authenticate: Bearer`. `GET` responde 405.
- **R4** — En base solo se guarda el hash del token. Un token vencido o revocado recibe 401.
- **R5** — El token no sirve como sesión web: no abre rutas de administración de cuenta
  (cambio de contraseña, gestión de tokens, usuarios, roles). Fuera de `/api/mcp` y de `whoami`
  no abre ninguna ruta: las tools llaman al REST desde el propio servidor, con una prueba atada
  a cada llamada que un cliente no puede fabricar.
- **R6** — «Acceso desde Claude» en la configuración del usuario: lista de tokens o
  aplicaciones (nombre, alcance, creado, vence, último uso) y revocar. Cambiar la contraseña
  revoca todos los tokens del usuario.
- **R25** — A1 se comprueba al emitir el token **y en cada uso**: si el usuario deja de ser
  `superadmin` o `admin` de algún retiro, su token deja de funcionar sin que nadie lo revoque.
  Se lee de las tablas de roles en cada uso, no de la caché de permisos.

Solo D3-a (token personal):

- **R3a** — El usuario crea el token eligiendo nombre, alcance (lectura por defecto) y
  vencimiento (30 o 90 días). El valor se muestra una sola vez. El diálogo muestra el aviso
  de privacidad de A6, la advertencia sobre organizaciones Team/Enterprise de Claude y la
  regla de uso de A9, que hay que aceptar para crear el token.

Solo D3-b (OAuth):

- **R2** — El API publica los metadatos de recurso protegido y de servidor de autorización en
  `/.well-known/`, alcanzables a través de nginx, y el 401 de R1 apunta a ellos.
- **R3b** — Authorization code + PKCE S256 obligatorio. El usuario se autentica con el login
  existente y aprueba en una pantalla de la web que muestra qué aplicación pide acceso, con
  qué cuenta y los scopes. Access token 1 h; refresh 30 días con rotación y detección de
  reúso (reusar un refresh ya rotado revoca la familia entera).

**Autorización**

- **R7** — Toda tool se ejecuta como el usuario dueño del token. Un rol sin el permiso recibe
  el mismo rechazo que en la web, devuelto como error de tool legible («No tienes permiso
  para… en este retiro»), no como fallo de protocolo.
- **R8** — Token con scope `emaus:read`: cualquier tool de escritura falla antes de tocar nada.
- **R9** — `whoami` devuelve usuario, roles globales y, por retiro, rol y permisos efectivos,
  para que Claude sepa qué puede hacer antes de intentarlo.
- **R10** — `tools/list` solo anuncia las tools que el usuario podría usar en al menos un
  retiro con su scope (un `regular_server` no ve `record_payment`). Es cortesía, no la
  barrera: la barrera es R7. *Sin implementar el filtro por permiso*: con A1 todo titular de
  token es superadmin o admin de algún retiro, así que los permisos no ocultan nada; el filtro
  que hay es el alcance. Se retoma si A1 se amplía (desviación en `tasks.md`).
- **R26** — En un retiro donde alguien se negó (A8), toda tool que lo toca falla antes de leer
  o escribir, con un mensaje propio que dice por qué y que se puede trabajar desde la web. Se
  impone junto a la autorización por retiro del REST, no tool por tool. `list_my_retreats` y
  `get_retreat` siguen respondiendo y traen `aiAssistantRefusals`, el número de personas que
  se negaron. Una tool no puede quitar la marca.

**Privacidad**

- **R27** — El aviso de privacidad dice quién recibe los datos (A7), cómo negarse y cómo se
  comunica sus cambios (A10). El consentimiento del registro también dice cómo negarse.

**Tools**

- **R11** — Lectura y escritura según el catálogo de `plan.md` §5, por hitos M2-M5.
- **R12** — Las tools reciben IDs. Para obtenerlos hay tools de búsqueda (`list_my_retreats`,
  `search_participants` por nombre, correo, teléfono o `idOnRetreat`); una búsqueda con varios
  resultados los devuelve todos, la tool nunca elige por Claude. (v1.2: se simplificó; antes
  cada tool aceptaba nombres.) Los IDs tienen un formato cerrado —letras, dígitos, `-` y `_`,
  hasta 64—: ninguno puede reescribir la ruta que la tool llama.
- **R13** — Respuestas compactas: listas paginadas con tope, solo los campos útiles, y nunca
  los campos de A2.
- **R14** — Las escrituras devuelven el estado resultante (no solo «ok») para que Claude
  confirme lo que pasó de verdad.
- **R15** — Los textos libres de participantes (notas, comentarios) viajan marcados como dato
  no confiable en la respuesta de la tool: bajo `untrustedText`, y toda descripción de tool
  dice que lo que devuelve es dato, no instrucción.

**WhatsApp asistido (A3)**

- **R21** — `prepare_whatsapp_message` recibe un participante y un texto libre o una plantilla
  del retiro, resuelve las variables y devuelve el texto final y el enlace de envío. El
  teléfono lleva la lada del país de la ficha, con la misma regla que la web.
- **R22** — Si queda alguna variable sin resolver, la tool **no** devuelve enlace: devuelve
  el error con las variables faltantes. Nunca sale un `{participant.x}` literal a un caminante.
- **R23** — La tool registra la comunicación en el historial del participante, como hace la
  web al abrir el enlace; por eso exige `emaus:write` y `participant:update`.
- **R24** — La función que arma el enlace es **una sola** para web y MCP (se mueve a un
  paquete compartido); no se reimplementa.

**Operación**

- **R16** — Auditoría de dominio con canal `mcp` y el identificador del token (D9).
- **R17** — Rate limit propio por usuario para `/api/mcp`; el loopback no agota el cupo por IP
  del resto del API. Las llamadas que las tools hacen al REST cuentan por usuario, no por
  dirección. Un aluvión de tokens inventados se corta a 300 verificaciones fallidas por
  dirección y minuto.
- **R18** — `MCP_ENABLED` (D10) y documentación de operación en `docs/features/mcp-server.md`.
- **R19** — Una sola migración crea la tabla de tokens; sin imports de `@repo/types`. D3-b,
  si se hace después, añade las suyas en su propia migración.
- **R20** — El bundle de prod arranca: dependencias nuevas externalizadas, sin `__dirname`,
  `require` ni `import.meta`.

## Criterios de aceptación (end-to-end)

Datos: la base de desarrollo ya tiene usuarios activos con rol `admin` (18), `communications`
(8), `regular_server` (3) y `logistics` (1), y 2 usuarios con más de un rol de retiro
(`research.md` §6). Las pruebas automáticas no dependen de ella: siembran datos ficticios.

1. Claude Code con `claude mcp add --transport http` contra el dev del worktree se conecta
   (D3-a: con el token en una cabecera; D3-b: completando OAuth en el navegador) y
   `tools/list` responde.
2. Un conector personalizado en claude.ai contra un túnel al dev se conecta por el mismo
   camino y ejecuta `whoami`. (Requiere URL pública: túnel de `docs/tunnel.md`.)
3. Como `admin` de un retiro: `list_participants`, `get_table_assignments` y `list_beds`
   devuelven lo mismo que la web para ese retiro.
4. Como `admin` con scope `emaus:write`: `move_walker_to_table` mueve al caminante, la web
   abierta en ese retiro lo refleja, y la auditoría de dominio muestra al usuario, canal `mcp`.
5. Bajo A1 un `regular_server` no puede tener token (lo cubre el criterio 18). Lo que este
   criterio perseguía — que una tool deniegue lo que el rol no puede, sin tocar la base — se
   comprueba con un admin fuera de su retiro (criterio 7) y con un token de solo lectura
   (criterio 8).
6. Bajo A1 un `treasurer` tampoco puede tener token: misma lectura que el criterio 5.
7. Usuario sin acceso al retiro X: toda tool con `retreatId` de X falla con «sin acceso», y
   `list_my_retreats` no lo lista.
8. Token `emaus:read` de un `admin`: lecturas sí, toda escritura no.
9. Ninguna respuesta de ninguna tool contiene un campo de `SENSITIVE_HEALTH_FIELDS`, ni
   siquiera para `admin` (test automático que recorre el catálogo).
10. Revocar en «Acceso desde Claude»: la siguiente llamada del cliente recibe 401.
11. D3-a: un token pasado de su vencimiento recibe 401, y el valor del token no aparece en
    ninguna respuesta posterior a su creación. D3-b: pasado el vencimiento del access token
    el cliente sigue operando sin intervención; reusar un refresh viejo invalida la familia.
12. `MCP_ENABLED` apagado: `/api/mcp` y los endpoints de tokens (y `/api/oauth/*` en D3-b)
    responden 404 —salvo `GET /api/api-tokens/status`, que responde con `enabled: false` para que
    la página diga que aún no está activado—, y la web funciona igual.
13. Una request con cookie de sesión y sin token CSRF sigue recibiendo 403 (el camino bearer
    no abrió un atajo para la cookie).
14. `pnpm --filter api build` y arrancar `dist/index.js`: levanta y responde `/health`.
15. Suites de `api` y `web` verdes, incluidas las nuevas.
16. `prepare_whatsapp_message` para un participante con teléfono nacional a 10 dígitos
    devuelve un enlace con lada; abrirlo muestra el chat correcto con el texto precargado, y
    el historial de comunicaciones del participante en la web muestra el registro.
17. La misma tool con una plantilla que usa una variable no resoluble devuelve error con el
    nombre de la variable y ningún enlace.
18. Un usuario con rol distinto de `superadmin`/`admin` (A1) no puede obtener acceso: la
    pantalla le explica por qué, y el endpoint lo rechaza aunque se le llame directo.
19. Un `admin` con token válido al que se le quita su último rol de `admin`: su siguiente
    llamada recibe 401 (R25).
20. Con una persona del retiro marcada como negada (A8): las 39 tools responden la negativa
    con su mensaje, la base no cambia, el `superadmin` también recibe la negativa, la marca
    alcanza a todos los retiros donde esa persona está inscrita, y al quitarla desde la web el
    retiro vuelve a responder. Crear un token sin aceptar la regla de uso responde 400 (A9).

**Cómo se verifican (2026-12-16).** Salvo los manuales, todos contra el bundle real, en
`apps/api/src/tests/mcp/`: `harness.setup.test.ts` cubre 3, 4, 7, 8, 9, 17 y 18 (y el transporte
del 1); `boundary.setup.test.ts` cubre 10, 11, 12, 14 y 19, y R5; `limits.setup.test.ts` cubre
R17 con los limitadores encendidos; `optOut.setup.test.ts` cubre la primera mitad del 20, tool
por tool; `measure.setup.test.ts` (a petición) mide memoria y latencia; el 13 tiene su prueba
unitaria, la regla de uso del 20 la tiene en `apiTokenService.test.ts` y el 15 es la suite de
CI. El 1 se probó a mano con Claude Code el 2026-12-09. Quedan manuales: el 2 (conector de
claude.ai, exige URL pública) y la mitad del 16 que abre WhatsApp.

## Fuera de alcance (v1)

- Borrados y administración de usuarios/roles/permisos (D8).
- Correo, secuencias y todo envío que salga del servidor; WhatsApp a varios destinatarios en
  una llamada (A3). Comunidades (A4), datos de salud y cartas (A2).
- Subida de archivos: fotos, comprobantes, flyers, importación de Excel.
- Generación de documentos (gafetes, etiquetas, PDFs): se siguen pidiendo en la web.
- Reescribir Jessy sobre este catálogo. Es la evolución natural (un solo catálogo de tools
  para el chat interno y para MCP) pero es otro proyecto; ver `plan.md` §9.
- Recursos y prompts de MCP: v1 expone solo tools.
- Retiros de parejas más allá de lo que los endpoints ya devuelvan: sin tools específicas.
