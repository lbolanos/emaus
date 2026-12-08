# Spec: servidor MCP para operar un retiro desde Claude

> SDD spec — versión 1.1 (2026-12-08). Estado: **decisiones de producto cerradas; listo para
> M0**. Modo prospectivo: nada de esto existe todavía. v1.1 cerró A1-A6 con Leonardo (A3 cambió
> respecto a la recomendación: envío asistido por enlace de WhatsApp). D1-D10 siguen como
> recomendadas, sin objeción. v1.0 era el borrador para revisión.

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
  MCP en memoria, sobrevive a un `pm2 restart`. *Descartado*: app aparte `apps/mcp` (segundo
  proceso en un Lightsail justo de RAM, segundo pipeline); servidor local stdio (no sirve a
  claude.ai ni al móvil, y obliga a repartir credenciales).
- **D2 — Las tools no tocan services ni repositorios: llaman al propio API REST por loopback,
  con el token del usuario.** Cada tool es un envoltorio fino sobre uno o varios endpoints. Así
  la autorización, la validación zod, el filtrado de campos sensibles, la auditoría de dominio
  y los eventos realtime son **los mismos** que los de la web, por construcción y no por copia.
  *Descartado*: invocar services directo (patrón de Jessy): duplica las reglas de acceso en un
  segundo lugar que deriva del primero, y buena parte de la lógica vive en controllers
  (`research.md` §3).
- **D3 — Autenticación: OAuth 2.1 con PKCE, servidor de autorización propio dentro del API.**
  Es lo que Claude exige a un conector remoto (`research.md` §5). Tokens opacos aleatorios,
  guardados **hasheados**; access token corto (1 h), refresh rotativo (30 días). Registro de
  clientes por Client ID Metadata Documents y, como respaldo, registro dinámico.
  *Descartado*: token personal estático como único mecanismo (no funciona como conector de
  claude.ai y es una credencial larga pegada en configs); delegar en un proveedor externo
  (Auth0 y similares: costo y otra cuenta que cuidar para ~50 usuarios).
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

## Requerimientos

**Conexión y autenticación**

- **R1** — `POST /api/mcp` habla MCP por Streamable HTTP sin estado. Sin token válido responde
  401 con `WWW-Authenticate` apuntando a los metadatos del recurso protegido.
- **R2** — El API publica los metadatos de recurso protegido y de servidor de autorización en
  las rutas `/.well-known/` que la especificación MCP vigente pida, alcanzables a través de nginx.
- **R3** — Flujo authorization code + PKCE S256 obligatorio. El usuario se autentica con el
  login existente (local o Google) y aprueba en una pantalla de la web que muestra: qué
  aplicación pide acceso, con qué cuenta, y los scopes (lectura / lectura y escritura).
- **R4** — Access token 1 h, refresh 30 días con rotación y detección de reúso (reusar un
  refresh ya rotado revoca la familia entera). En base solo se guarda el hash.
- **R5** — El token está atado al recurso (`/api/mcp`) y no sirve como sesión web: no abre
  rutas de administración de cuenta (cambio de contraseña, gestión de tokens, usuarios).
- **R6** — «Aplicaciones conectadas» en el perfil: lista (cliente, scopes, creado, último uso)
  y revocar. Desactivar un usuario o cambiar su contraseña revoca sus tokens.

**Autorización**

- **R7** — Toda tool se ejecuta como el usuario dueño del token. Un rol sin el permiso recibe
  el mismo rechazo que en la web, devuelto como error de tool legible («No tienes permiso
  para… en este retiro»), no como fallo de protocolo.
- **R8** — Token con scope `emaus:read`: cualquier tool de escritura falla antes de tocar nada.
- **R9** — `whoami` devuelve usuario, roles globales y, por retiro, rol y permisos efectivos,
  para que Claude sepa qué puede hacer antes de intentarlo.
- **R10** — `tools/list` solo anuncia las tools que el usuario podría usar en al menos un
  retiro con su scope (un `regular_server` no ve `record_payment`). Es cortesía, no la
  barrera: la barrera es R7.

**Tools**

- **R11** — Lectura y escritura según el catálogo de `plan.md` §5, por hitos M2-M5.
- **R12** — Las tools aceptan nombres además de IDs donde sea natural (retiro por nombre o
  «el activo», participante por nombre o `idOnRetreat`) y, si hay ambigüedad, devuelven los
  candidatos en vez de elegir.
- **R13** — Respuestas compactas: listas paginadas con tope, solo los campos útiles, y nunca
  los campos de A2.
- **R14** — Las escrituras devuelven el estado resultante (no solo «ok») para que Claude
  confirme lo que pasó de verdad.
- **R15** — Los textos libres de participantes (notas, comentarios) viajan marcados como dato
  no confiable en la respuesta de la tool.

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

- **R16** — Auditoría de dominio con canal `mcp` y el identificador del cliente OAuth (D9).
- **R17** — Rate limit propio por usuario para `/api/mcp` y para los endpoints OAuth; el
  loopback no agota el cupo por IP del resto del API.
- **R18** — `MCP_ENABLED` (D10) y documentación de operación en `docs/features/mcp-server.md`.
- **R19** — Una sola migración crea las tablas OAuth; sin imports de `@repo/types`.
- **R20** — El bundle de prod arranca: dependencias nuevas externalizadas, sin `__dirname`,
  `require` ni `import.meta`.

## Criterios de aceptación (end-to-end)

Datos: la base de desarrollo ya tiene usuarios activos con rol `admin` (18), `communications`
(8), `regular_server` (3) y `logistics` (1), y 2 usuarios con más de un rol de retiro
(`research.md` §6). No hay `treasurer` activo: el criterio 6 se siembra en la DB desechable
del worktree.

1. Claude Code con `claude mcp add --transport http` contra el dev del worktree: completa
   OAuth en el navegador y `tools/list` responde.
2. Un conector personalizado en claude.ai contra un túnel al dev completa OAuth y ejecuta
   `whoami`. (Requiere URL pública: se verifica con el túnel de `docs/tunnel.md`.)
3. Como `admin` de un retiro: `list_participants`, `get_table_assignments` y `list_beds`
   devuelven lo mismo que la web para ese retiro.
4. Como `admin` con scope `emaus:write`: `move_walker_to_table` mueve al caminante, la web
   abierta en ese retiro lo refleja, y la auditoría de dominio muestra al usuario, canal `mcp`.
5. Como `regular_server`: `move_walker_to_table` y `record_payment` devuelven error de permiso
   y la base no cambia; `tools/list` no las anuncia.
6. Como `treasurer` (sembrado): `record_payment` funciona y `move_walker_to_table` no.
7. Usuario sin acceso al retiro X: toda tool con `retreatId` de X falla con «sin acceso», y
   `list_my_retreats` no lo lista.
8. Token `emaus:read` de un `admin`: lecturas sí, toda escritura no.
9. Ninguna respuesta de ninguna tool contiene un campo de `SENSITIVE_HEALTH_FIELDS`, ni
   siquiera para `admin` (test automático que recorre el catálogo).
10. Revocar en «Aplicaciones conectadas»: la siguiente llamada del cliente recibe 401.
11. Refresh: pasado el vencimiento del access token el cliente sigue operando sin
    intervención; reusar un refresh viejo invalida la familia.
12. `MCP_ENABLED` apagado: `/api/mcp` y `/api/oauth/*` responden 404 y la web funciona igual.
13. Una request con cookie de sesión y sin token CSRF sigue recibiendo 403 (el camino bearer
    no abrió un atajo para la cookie).
14. `pnpm --filter api build` y arrancar `dist/index.js`: levanta y responde `/health`.
15. Suites de `api` y `web` verdes, incluidas las nuevas.
16. `prepare_whatsapp_message` para un participante con teléfono nacional a 10 dígitos
    devuelve un enlace con lada; abrirlo muestra el chat correcto con el texto precargado, y
    el historial de comunicaciones del participante en la web muestra el registro.
17. La misma tool con una plantilla que usa una variable no resoluble devuelve error con el
    nombre de la variable y ningún enlace.
18. Un usuario con rol distinto de `superadmin`/`admin` (A1) no puede completar el
    consentimiento: la pantalla le explica por qué.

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
