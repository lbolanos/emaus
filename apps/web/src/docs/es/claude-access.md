# Conectar Claude

Esta sección explica cómo dar a tu asistente de inteligencia artificial acceso a Emaús para consultar y operar los retiros donde eres administrador.

## Qué es

Emaús puede conectarse con tu asistente de inteligencia artificial, Claude o ChatGPT, para que consulte la información de tus retiros y haga en ellos las operaciones que le pidas. El asistente trabaja con **tus mismos permisos**: lo que tú no puedes hacer en la web, tampoco puede hacerlo él.

## Quién puede usarlo

Superadmins y administradores de retiro. Si tu cuenta no tiene ese rol, la página te dirá que no está disponible.

Si dejas de ser administrador, tus tokens dejan de funcionar sin que nadie tenga que revocarlos.

## Si la página dice que aún no está activado

La función ya está instalada, pero quien administra el sitio todavía no la ha encendido. No tienes que hacer nada: cuando se active, esta misma página te dejará crear tu token.

## Crear un token

Un token es la llave que identifica a tu cuenta cuando el asistente se conecta. Para crear uno:

1. Ve a **Configuración → Acceso desde Claude**.
2. Escribe un **nombre** que te diga de qué programa o dispositivo se trata.
3. Elige el **alcance**:
   - **Solo lectura**: el asistente solo consulta información.
   - **Lectura y escritura**: también puede registrar pagos, mover caminantes de mesa, asignar camas, etc.
4. Elige el **vencimiento**: 30 o 90 días.
5. Lee la **regla de uso** y marca la casilla que dice que la aceptas. Sin eso, el botón no se activa.
6. Haz clic en **Crear token** y **cópialo en ese momento**: por seguridad, solo se muestra esa vez.

Puedes tener hasta 10 tokens activos. Si necesitas otro, revoca uno primero.

## Regla de uso

Cada token nace de aceptar estas cuatro reglas. Lo que hace el proveedor con los datos depende de la cuenta con la que te conectes, y esa cuenta es tuya, no de Emaús:

1. Conéctate solo con cuentas donde el proveedor no entrene con los datos. Anthropic: API, Team o Enterprise, o Pro o Max con la mejora del modelo apagada; nunca el plan gratuito. OpenAI: un espacio de trabajo Business o Enterprise.
2. Solo con Claude y con ChatGPT. No uses otro asistente ni otro proveedor de modelos, aunque el programa sea Claude Code.
3. No uses `/feedback`, `/bug` ni `/share` de Claude Code en sesiones con datos de participantes: suben la conversación.
4. Usa tu propia computadora, con candado: Claude Code guarda ahí la conversación durante 30 días.

## Conectarlo

La dirección es siempre `https://emaus.cc/api/mcp`. Aparece en la página, con un botón para copiarla.

### Claude Code

Corre este comando en la terminal, con tu token:

```bash
claude mcp add --scope user --transport http emaus https://emaus.cc/api/mcp --header "Authorization: Bearer <tu-token>"
```

Luego abre Claude Code y escribe `/mcp`: debe aparecer `emaus` conectado.

### Claude (claude.ai, escritorio y móvil)

1. Ve a **Conectores** y oprime **+ Add**.
2. Elige **Add custom connector** y pega la dirección `https://emaus.cc/api/mcp`.
3. Revisa el nombre y, en **Sign-in method**, elige **API key**.
4. Pega tu token y deja **Authorization: Bearer**: Claude añade la palabra «Bearer» por ti.
5. Oprime **Add**.

Para usarlo en un chat, oprime el botón **+** de la esquina inferior, entra a **Conectores** y actívalo. La app de escritorio y la app móvil usan los mismos conectores de tu cuenta; en el móvil, instalar conectores todavía está en versión beta.

En Claude Team o Enterprise lo añade el dueño de la organización: **Organization settings → Connectors → Add → Custom → Web**. Después cada usuario oprime **Connect**.

### ChatGPT

Según OpenAI, las conexiones con servidores MCP propios requieren un plan Business, Enterprise o Edu, en la web.

1. Ve a **Plugins**, oprime el botón **+** y elige **Add custom MCP server**. Si tu espacio todavía usa el camino anterior, es **Configuración del espacio → Apps → Create**.
2. Escribe un nombre y, en **Connection**, pega la dirección `https://emaus.cc/api/mcp`.
3. En autenticación elige **API key**. Como nombre de la cabecera deja `Authorization` y como valor escribe `Bearer ` seguido de tu token.
4. Marca **I understand and want to continue** y oprime **Create as a plugin**. Según el espacio, un administrador tiene que publicarlo.
5. Empieza una conversación nueva, escribe `@` y elige el plugin. Para pedir algo que necesite datos actualizados, vuelve a mencionarlo con `@`.

## Qué puede hacer y qué no

**Sí puede** consultar participantes, mesas, camas, pagos, deudas, inventario, el Minuto a Minuto, tareas, equipos de servicio y plantillas de mensaje. Con un token de escritura también puede registrar y corregir pagos, mover caminantes de mesa, asignar camas, actualizar el inventario, el Minuto a Minuto y las tareas.

**No puede** borrar nada, administrar usuarios ni roles, ni enviar correos o mensajes de WhatsApp. Si le pides un mensaje de WhatsApp, lo redacta y te da el enlace para que lo envíes tú desde tu teléfono.

Tampoco ve datos de salud ni contactos de emergencia de los caminantes, aunque tu cuenta sí pueda verlos en la web.

Cada cambio que hace queda en la auditoría, marcado como hecho desde el asistente.

## Privacidad

Cuando usas esta conexión, los datos de los participantes que el asistente consulta salen de Emaús y pasan al proveedor con el que lo conectaste: Anthropic PBC, la empresa de Estados Unidos que hace Claude, u OpenAI OpCo, LLC, la que hace ChatGPT. Ambos los tratan fuera de México, conforme a su propia política de privacidad. Conéctalo solo si eso corresponde en tu comunidad.

## Cuando alguien no quiere que se usen sus datos

El aviso de privacidad dice que una persona puede pedir que los asistentes no se usen con sus datos. Si te lo piden, abre su ficha y haz clic en **No usar con asistentes de IA**. Mientras siga marcada, ningún asistente puede operar ningún retiro en el que esa persona esté inscrita: te dirá que el retiro se trabaja desde la web. La página de «Acceso desde Claude» te muestra esos retiros.

Solo tú puedes quitar la marca, desde la ficha. Hazlo únicamente si la persona cambió de opinión o la marca se puso por error.

## Cuidado con el token

- No lo compartas: quien lo tenga entra con tus permisos.
- En una organización de Claude tipo Team o Enterprise, todos sus miembros pueden usar el mismo token.
- Cambiar tu contraseña revoca todos tus tokens.
- Para cortar el acceso de inmediato, haz clic en **Revocar** en la lista: la siguiente llamada del asistente recibe un error.

## Límites

El asistente puede hacer 60 llamadas por minuto con tu cuenta. Si responde que hay demasiadas solicitudes, espera un minuto y vuelve a pedirle.

## Si algo no funciona

- **«Token inválido, vencido o revocado»**: el token expiró o lo revocaste. Crea uno nuevo y vuelve a conectarlo.
- **«No tienes permiso para esto en este retiro»**: el asistente tiene tus permisos. Pide primero a un administrador del retiro que te los dé a ti.
- **«Este retiro no se puede operar desde el asistente»**: alguien de ese retiro pidió que sus datos no se usen con asistentes de inteligencia artificial. Trabaja ese retiro desde la web. Si la marca fue un error, quítala en la ficha de esa persona.
- **La página no carga la configuración**: no se pudo contactar al servidor. Vuelve a cargarla en un momento.
