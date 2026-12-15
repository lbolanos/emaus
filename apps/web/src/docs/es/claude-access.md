# Conectar Claude

Esta sección explica cómo dar a tu Claude acceso a Emaús para consultar y operar los retiros donde eres administrador.

## Qué es

Emaús puede conectarse con tu Claude, en Claude Code o en claude.ai, para que consulte la información de tus retiros y haga en ellos las operaciones que le pidas. Claude trabaja con **tus mismos permisos**: lo que tú no puedes hacer en la web, tampoco puede hacerlo él.

## Quién puede usarlo

Superadmins y administradores de retiro. Si tu cuenta no tiene ese rol, la página te dirá que no está disponible.

Si dejas de ser administrador, tus tokens dejan de funcionar sin que nadie tenga que revocarlos.

## Si la página dice que aún no está activado

La función ya está instalada, pero quien administra el sitio todavía no la ha encendido. No tienes que hacer nada: cuando se active, esta misma página te dejará crear tu token.

## Crear un token

Un token es la llave que identifica a tu cuenta cuando Claude se conecta. Para crear uno:

1. Ve a **Configuración → Acceso desde Claude**.
2. Escribe un **nombre** que te diga de qué programa o dispositivo se trata.
3. Elige el **alcance**:
   - **Solo lectura**: Claude solo consulta información.
   - **Lectura y escritura**: también puede registrar pagos, mover caminantes de mesa, asignar camas, etc.
4. Elige el **vencimiento**: 30 o 90 días.
5. Haz clic en **Crear token** y **cópialo en ese momento**: por seguridad, solo se muestra esa vez.

Puedes tener hasta 10 tokens activos. Si necesitas otro, revoca uno primero.

## Conectarlo a Claude

En **Claude Code** corre este comando en la terminal, con tu token:

```bash
claude mcp add --transport http emaus https://emaus.cc/api/mcp --header "Authorization: Bearer <tu-token>"
```

En **claude.ai** añade un conector personalizado con la dirección `https://emaus.cc/api/mcp` y la misma cabecera.

La dirección aparece en la página, con un botón para copiarla.

## Qué puede hacer y qué no

**Sí puede** consultar participantes, mesas, camas, pagos, deudas, inventario, el Minuto a Minuto, tareas, equipos de servicio y plantillas de mensaje. Con un token de escritura también puede registrar y corregir pagos, mover caminantes de mesa, asignar camas, actualizar el inventario, el Minuto a Minuto y las tareas.

**No puede** borrar nada, administrar usuarios ni roles, ni enviar correos o mensajes de WhatsApp. Si le pides un mensaje de WhatsApp, lo redacta y te da el enlace para que lo envíes tú desde tu teléfono.

Tampoco ve datos de salud ni contactos de emergencia de los caminantes, aunque tu cuenta sí pueda verlos en la web.

Cada cambio que hace queda en la auditoría, marcado como hecho desde Claude.

## Privacidad

Cuando usas esta conexión, los datos de los participantes que Claude consulta salen de Emaús y pasan por los servidores de Anthropic, la empresa que hace Claude. Conéctala solo si eso corresponde en tu comunidad.

## Cuidado con el token

- No lo compartas: quien lo tenga entra con tus permisos.
- En una organización de Claude tipo Team o Enterprise, todos sus miembros pueden usar el mismo token.
- Cambiar tu contraseña revoca todos tus tokens.
- Para cortar el acceso de inmediato, haz clic en **Revocar** en la lista: la siguiente llamada de Claude recibe un error.

## Límites

Claude puede hacer 60 llamadas por minuto con tu cuenta. Si responde que hay demasiadas solicitudes, espera un minuto y vuelve a pedirle.

## Si algo no funciona

- **«Token inválido, vencido o revocado»**: el token expiró o lo revocaste. Crea uno nuevo y vuelve a conectarlo.
- **«No tienes permiso para esto en este retiro»**: Claude tiene tus permisos. Pide primero a un administrador del retiro que te los dé a ti.
- **La página no carga la configuración**: no se pudo contactar al servidor. Vuelve a cargarla en un momento.
