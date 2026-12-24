---
name: security-best-practices
description: Implement security best practices for web applications and infrastructure. Use when securing APIs, preventing common vulnerabilities, or implementing security policies. Handles HTTPS, CORS, XSS, SQL Injection, CSRF, rate limiting, and OWASP Top 10.
metadata:
  tags: security, HTTPS, CORS, XSS, SQL-injection, CSRF, OWASP, rate-limiting
  platforms: Claude, ChatGPT, Gemini
---


# Security Best Practices


## When to use this skill

- **New project**: consider security from the start
- **Security audit**: inspect and fix vulnerabilities
- **Public API**: harden APIs accessible externally
- **Compliance**: comply with GDPR, PCI-DSS, etc.

## Instructions

### Step 1: Enforce HTTPS and security headers

**Express.js security middleware**:
```typescript
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

const app = express();

// Helmet: automatically set security headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://trusted-cdn.com"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'", "https://api.example.com"],
      fontSrc: ["'self'", "https:", "data:"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  }
}));

// Enforce HTTPS
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && !req.secure) {
    return res.redirect(301, `https://${req.headers.host}${req.url}`);
  }
  next();
});

// Rate limiting (DDoS prevention)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // max 100 requests per IP
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/api/', limiter);

// Stricter for auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5, // only 5 times per 15 minutes
  skipSuccessfulRequests: true // do not count successful requests
});

app.use('/api/auth/login', authLimiter);
```

### Step 2: Input validation (SQL Injection, XSS prevention)

**Joi validation**:
```typescript
import Joi from 'joi';

const userSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().min(8).pattern(/^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/).required(),
  name: Joi.string().min(2).max(50).required()
});

app.post('/api/users', async (req, res) => {
  // 1. Validate input
  const { error, value } = userSchema.validate(req.body);

  if (error) {
    return res.status(400).json({ error: error.details[0].message });
  }

  // 2. Prevent SQL Injection: Parameterized Queries
  // ❌ Bad example
  // db.query(`SELECT * FROM users WHERE email = '${email}'`);

  // ✅ Good example
  const user = await db.query('SELECT * FROM users WHERE email = ?', [value.email]);

  // 3. Prevent XSS: Output Encoding
  // React/Vue escape automatically; otherwise use a library
  import DOMPurify from 'isomorphic-dompurify';
  const sanitized = DOMPurify.sanitize(userInput);

  res.json({ user: sanitized });
});
```

### Step 3: Prevent CSRF

**CSRF Token**:
```typescript
import csrf from 'csurf';
import cookieParser from 'cookie-parser';

app.use(cookieParser());

// CSRF protection
const csrfProtection = csrf({ cookie: true });

// Provide CSRF token
app.get('/api/csrf-token', csrfProtection, (req, res) => {
  res.json({ csrfToken: req.csrfToken() });
});

// Validate CSRF on all POST/PUT/DELETE requests
app.post('/api/*', csrfProtection, (req, res, next) => {
  next();
});

// Use on the client
// fetch('/api/users', {
//   method: 'POST',
//   headers: {
//     'CSRF-Token': csrfToken
//   },
//   body: JSON.stringify(data)
// });
```

### Step 4: Manage secrets

**.env (never commit)**:
```bash
# Database
DATABASE_URL=postgresql://user:password@localhost:5432/mydb

# JWT
ACCESS_TOKEN_SECRET=your-super-secret-access-token-key-min-32-chars
REFRESH_TOKEN_SECRET=your-super-secret-refresh-token-key-min-32-chars

# API Keys
STRIPE_SECRET_KEY=sk_test_xxx
SENDGRID_API_KEY=SG.xxx
```

**Kubernetes Secrets**:
```yaml
apiVersion: v1
kind: Secret
metadata:
  name: myapp-secrets
type: Opaque
stringData:
  database-url: postgresql://user:password@postgres:5432/mydb
  jwt-secret: your-jwt-secret
```

```typescript
// Read from environment variables
const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  throw new Error('DATABASE_URL environment variable is required');
}
```

### Step 5: Secure API authentication

**JWT + Refresh Token Rotation**:
```typescript
// Short-lived access token (15 minutes)
const accessToken = jwt.sign({ userId }, ACCESS_SECRET, { expiresIn: '15m' });

// Long-lived refresh token (7 days), store in DB
const refreshToken = jwt.sign({ userId }, REFRESH_SECRET, { expiresIn: '7d' });
await db.refreshToken.create({
  userId,
  token: refreshToken,
  expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
});

// Refresh token rotation: re-issue on each use
app.post('/api/auth/refresh', async (req, res) => {
  const { refreshToken } = req.body;

  const payload = jwt.verify(refreshToken, REFRESH_SECRET);

  // Invalidate existing token
  await db.refreshToken.delete({ where: { token: refreshToken } });

  // Issue new tokens
  const newAccessToken = jwt.sign({ userId: payload.userId }, ACCESS_SECRET, { expiresIn: '15m' });
  const newRefreshToken = jwt.sign({ userId: payload.userId }, REFRESH_SECRET, { expiresIn: '7d' });

  await db.refreshToken.create({
    userId: payload.userId,
    token: newRefreshToken,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
  });

  res.json({ accessToken: newAccessToken, refreshToken: newRefreshToken });
});
```

## Constraints

### Required rules (MUST)

1. **HTTPS Only**: HTTPS required in production
2. **Separate secrets**: manage via environment variables; never hardcode in code
3. **Input Validation**: validate all user input
4. **Parameterized Queries**: prevent SQL Injection
5. **Rate Limiting**: DDoS prevention

### Prohibited items (MUST NOT)

1. **No eval()**: code injection risk
2. **No direct innerHTML**: XSS risk
3. **No committing secrets**: never commit .env files

## OWASP Top 10 checklist

```markdown
- [ ] A01: Broken Access Control - RBAC, authorization checks
- [ ] A02: Cryptographic Failures - HTTPS, encryption
- [ ] A03: Injection - Parameterized Queries, Input Validation
- [ ] A04: Insecure Design - Security by Design
- [ ] A05: Security Misconfiguration - Helmet, change default passwords
- [ ] A06: Vulnerable Components - npm audit, regular updates
- [ ] A07: Authentication Failures - strong auth, MFA
- [ ] A08: Data Integrity Failures - signature validation, CSRF prevention
- [ ] A09: Logging Failures - security event logging
- [ ] A10: SSRF - validate outbound requests
```

## Endpoints públicos: whitelist de campos, nunca la entidad

Un endpoint sin autenticación que devuelve la entidad de TypeORM tal cual filtra todo lo que
alguien agregue a esa tabla después, sin que nadie lo revise. No fue hipotético en este repo:
hasta 2026-09-14, `GET /api/retreats/public` (el **listado**, no el detalle) devolvía el
`Retreat` completo, exponiendo sin login `paymentInfo` (banco, titular, número de cuenta y CLABE),
`contactPhones` (nombre + celular de varias personas), `cost`, `openingNotes`/`closingNotes` y
`createdBy` de TODOS los retiros públicos de un jalón — material listo para pedir depósitos
suplantando a la organización, sin que nadie hubiera abierto el volante de ninguno. **Corregido**:
`getPublicRetreats` ahora arma un whitelist mínimo (id/parish/fechas/slug/tipo/ciudad-estado); el
volante público (`PublicRetreatFlyerModal`) SÍ necesita esos campos, pero solo los pide vía
`getRetreatByIdPublic`/`getRetreatBySlugPublic` al abrir un retiro específico, nunca en bloque.

Reglas:

- El controlador público arma un **objeto explícito** con los campos que la UI necesita
  (`res.json({ id, parish, startDate, endDate, house: { name, city } })`), no `res.json(entity)`.
  Patrón correcto en el repo: `getRetreatBySlugPublic` en `retreatController.ts`.
- Los datos sensibles (pago, teléfonos personales) se sirven **al consultar un recurso concreto**,
  no en listados masivos: sube el costo de recolectarlos en bloque.
- Al agregar una columna a una entidad con endpoints públicos, revisar qué endpoints la empiezan a
  exponer. Un `grep` de `res.json(` sobre los controladores públicos toma un minuto.
- Verificalo desde fuera, sin sesión: `curl -s https://emaus.cc/api/<ruta> | python3 -m json.tool`.
- **Scopear por ID no es scopear por permiso.** Al mover los campos sensibles del listado al
  detalle (`getRetreatByIdPublic`/`getRetreatBySlugPublic`), el primer intento devolvía
  `paymentInfo`/`contactPhones`/dirección para **cualquier** `id`/`slug` válido, incluidos
  retiros que la organización nunca marcó `isPublic: true` — el endpoint sí limitaba el radio a
  UN retiro, pero no verificaba que ESE retiro fuera público. `createParticipant` (la escritura)
  ya exige `isPublic: true` (`assertRetreatAcceptsRegistrations`); el detalle de LECTURA se había
  quedado sin el mismo guard. Encontrado por `security-review` en el cierre de la misma tarea que
  introdujo el bug. Regla: un endpoint público "de un recurso" necesita el mismo chequeo de
  visibilidad que el endpoint público "de escritura" sobre ese recurso — no alcanza con que la
  respuesta esté acotada a un solo ID.

## `z.string().url()` NO acota el esquema: acepta `javascript:`

Zod valida con `new URL()`, que admite cualquier esquema. `javascript:alert(1)` y
`data:text/html,<script>...</script>` pasan `.url()` sin quejarse. Es inofensivo mientras el
valor solo se muestre; deja de serlo en cuanto alguien lo navega, lo pone en un `href` o lo
codifica en un QR.

Caso real (2026-08-31, `retreat.externalRegistrationUrl`): el campo termina en
`window.location.replace()` dentro de `ParticipantRegistrationView`. Con solo `.url()`, un valor
`javascript:` habria sido XSS ejecutandose en el navegador del caminante.

Regla: **este repo ya tiene el helper — usalo, no lo reescribas.** `httpUrlSchema`, exportado
desde `packages/types/src/index.ts`, es exactamente eso y ya tiene su test
(`apps/api/src/tests/services/retreatMemorySchemas.test.ts`, que cubre `javascript:` y `data:`):

```ts
import { httpUrlSchema } from '@repo/types';

url: httpUrlSchema,                                  // caso simple
externalRegistrationUrl: z.preprocess(               // con largo, nullable y '' -> null
  (v) => (v === '' ? null : v),
  httpUrlSchema.refine((v) => v.length <= 500, 'El enlace es demasiado largo')
    .nullable().optional(),
),
```

Yo mismo lo reimplemente a mano en `externalRegistrationUrl` sin ver que ya existia; lo corrigio
el code-review del cierre. Antes de escribir una validacion de URL, `grep httpUrlSchema`.

Y la comprobacion se **repite en el punto de uso**, por si quedo un valor guardado antes de que
la validacion existiera: en `ParticipantRegistrationView` hay un `/^https?:\/\//i.test(...)`
justo antes del `location.replace`.

Dos detalles que muerden al escribirlo:

- `.refine()` devuelve un `ZodEffects`, que ya **no** tiene `.max()` ni `.regex()`. Todo lo que
  sea de `ZodString` va **antes** del refine. Si se pone despues, el paquete falla al importarse
  con `TypeError: ....max is not a function`, y como falla al cargar el modulo se lleva por
  delante cualquier comando que toque `@repo/types` — incluido `migration:run`, que muere sin
  llegar a mirar las migraciones.
- El guard del punto de uso se escribe en positivo (`/^https?:\/\//i`), no como lista negra
  (`!v.startsWith('javascript:')`): una lista negra de esquemas siempre se queda corta.

## Un `.omit()` en un write schema no protege nada si el middleware solo valida

Zod descarta las keys no declaradas **solo en el resultado del parseo**. `validateRequest` de
este repo hace `safeParse` y llama `next()` sin tocar `req.body`: el body crudo —keys omitidas
incluidas— llega entero al controller, y de ahí al `repo.update(...)` que hace spread del patch.
El omit queda decorativo: cambia qué se valida, no qué viaja.

Caso real (2026-09-21): el fix de code-review que omitía `flyerBackgroundUrl` /
`flyerCardOpacity` / `flyerOptions` de `updateCommunitySchema` dejó el bypass **vivo** — un
community owner seguía podido persistir un `flyerBackgroundUrl` arbitrario (fuga de IP/UA vía el
volante público) por el PUT genérico. El test de schema (que parsea el schema importado) daba
verde; lo cazó el test de RUTA (`communityUpdateRoutes.simple.test.ts`), cuya primera corrida
recibió el controller con las 3 keys en el body.

Patrón:

- Si el omit del write schema es un límite de seguridad, la ruta debe recibir el body **parseado**:
  `validateRequest(schema, { assignParsedBody: true })` — el middleware asigna
  `req.body = parsed.body` y las keys omitidas se descartan de verdad. Es opt-in a propósito:
  asignar globalmente cambiaría qué ven todas las rutas (defaults, coerciones).
- Lo mismo con los `z.preprocess`/`.transform` del schema: el `''`/`null` → `undefined` solo hace
  pasar la validación. Sin `assignParsedBody` el controller recibe el `null` crudo, y un
  `repo.merge` lo escribe como `NULL` (vacía la columna; `merge` solo ignora `undefined`). Caso
  2026-10-07: un campo de salud vacío en `PUT /participants/:id` es una escritura destructiva, y
  por eso el gate de `participant:health` también le responde 403
  (`participantHealthWriteGate.simple.test.ts`).
- Un test de schema NO basta para afirmar que un campo no persiste: hace falta uno de endpoint
  que capture el body con el que llega el controller (patrón del test de rutas de arriba:
  router real + middleware stubbeado + controller mockeado).
- Ojo con los demás `.omit({ id: true, ... })` del repo: ninguno está protegiendo nada por sí
  mismo; el body crudo puede llevar `id`/`createdAt` al repo.update.

### Lo que hace cada campo que no debía llegar (ronda 6, 2026-12-24)

Un servicio que aplica el body entero (`repo.update(id, body)`, `Object.assign(entidad, body)`,
`repo.create({ ...body })`) deja escribir tres cosas que ningún formulario edita:

| Campo en el body | Efecto |
| --- | --- |
| `retreatId` en un update | La fila se muda a OTRO retiro (los ids de retiro son públicos) |
| `id` + `save()` | `save` hace upsert por clave: reescribe la fila que tenga ese id, de cualquier retiro. En un `create`, el `id` del body gana si el spread va después del `uuidv4()` |
| una clave foránea (`participantId`, `leaderId`) | Ata la fila a una persona de otro retiro, y la relación la devuelve entera en la respuesta |

Patrón: el servicio nombra lo que acepta con `pickFields(body, CAMPOS)`
(`apps/api/src/utils/pickFields.ts`), o la ruta usa `assignParsedBody` si el schema ya omite lo
peligroso. Una clave foránea que viene del cliente se valida contra el retiro del recurso
(`participantAttendsRetreat`, `apps/api/src/utils/retreatAttendance.ts`). Tests:
`apps/api/src/tests/security/round6*.test.ts`.

## Un permiso sin retiro lo tiene quien lo tenga en cualquier parte

`requirePermission('x:y')` comprueba la **unión**: pasa quien tenga el permiso en algún retiro, o
en un rol global. Solo se cruza con un retiro concreto si en la cadena hay un guard de retiro
(`requireRetreatAccess`) o el controlador llama a `ensureRetreatAccess` / `checkRetreatPermission`
con el retiro del recurso. Dos consecuencias que ya costaron una ronda:

- **Ningún módulo es «global» porque lo parezca.** Las etiquetas, las copias de plantillas
  globales y la asignación de mesas por foto quedaron fuera de las auditorías por esa etiqueta, y
  las tres tocan un retiro. La pregunta por ruta es: ¿lee o escribe una fila con `retreatId`? Si
  sí, hay que cruzar contra ESE retiro, cargando el recurso si el id no viene en la ruta.
- **El rol `regular` es el de cualquier cuenta recién registrada**, y el registro es público. Un
  permiso que tenga `regular` lo tiene todo internet: una ruta que solo pida ese permiso no está
  protegida. El test de un control nuevo usa una cuenta con SOLO el rol por defecto
  (`tests/test-utils/retreatScopeFixture.ts` la trae hecha).

Y lo que se devuelve cuenta igual que lo que se deja hacer: una relación `participant` embebida
en otro recurso (equipo, responsabilidad) es la ficha entera, salud incluida. Pasa por
`apps/api/src/utils/embeddedParticipant.ts`.

## Autorizar ANTES de escribir: un 403 tras el `update` llega tarde

`updateMessageTemplate` hacía `service.update(id, body)` y **después** comprobaba el acceso al
retiro de la plantilla: quien no tenía acceso recibía 403… con el cambio ya guardado. Encima, el
`body` podía traer otro `retreatId` y mover la plantilla a un retiro ajeno. Se descubrió en el
cierre de M6 (2026-10-02), cuando la escritura empezó a tener efectos laterales (quitar la
predeterminada a las hermanas del tipo) y el 403 ya no deshacía nada.

- El patrón correcto es el de `deleteMessageTemplate`: `findById` → acceso al recurso **existente**
  → si el `body` lo mueve (`retreatId`/`communityId`/`scope`), acceso también al **destino** →
  recién entonces escribir.
- El test que lo fija tiene que mirar la base, no solo el status: `403` **y** el registro intacto
  (`apps/api/src/tests/controllers/messageTemplate.update.authz.integration.test.ts`). Corrido
  contra el controlador viejo, falla en esos dos casos: así se sabe que el test no pasa siempre.
- Auditoría del 2026-10-02 de los demás `update(req.params.id, req.body)`: verifican antes
  (tareas pre-retiro, preparaciones, agenda) o son plantillas globales; éste era el único.

## Escapar en el punto de salida, no solo donde parece que entra el dato

Un endpoint público que arma HTML por concatenación tiene que escapar **todos** los valores que
vienen de la base, no solo los que "parecen texto libre". El caso real de este repo (2026-08-17):
`ogController` escapaba `title` y `description` —los campos obvios— pero no la URL, que se
construye con `retreat.slug`. Y el slug no tenía formato validado en ninguna capa: el schema era
`z.string().optional()` y la normalización a `[a-z0-9]` vivía solo en el modal, que es cliente y
además opcional.

```ts
// MAL: parece seguro porque el slug "siempre" es limpio
const url = `${baseUrl}/${retreat.slug}`;
`<meta http-equiv="refresh" content="0;url=${url}">`

// BIEN: dos capas, y la de salida es la que cuenta
const safeUrl = escapeHtml(url);          // no depende de que nadie se salte la otra
slug: z.preprocess(                        // y el dato entra ya acotado
  (v) => (v === '' || v === null ? undefined : v),
  z.string().regex(/^[a-z0-9-]+$/).max(120).optional(),
)
```

Con el slug sin escapar se podía guardar `x"><meta http-equiv="refresh" content="0;url=...">` y
dejar servida desde el propio dominio una página que redirige a otro. El CSP de helmet frena el
`<script>` inline, **pero no el `<meta refresh>`**: no confiar en el CSP como sustituto del escape.

Al validar formato de un campo que ya existe en producción: **consultar primero los valores reales**
(`SELECT slug FROM retreat`) antes de añadir la regex, o el deploy rompe registros vivos. Y siempre
con `z.preprocess` para la cadena vacía — el formulario manda `''` y `.regex().optional()` la
rechaza con un 400 (bug recurrente de este repo).

Guard: `apps/api/src/tests/controllers/ogController.test.ts` intenta romper el atributo desde el
slug, no solo desde la parroquia.

## Best practices

1. **Principle of Least Privilege**: grant minimal privileges
2. **Defense in Depth**: layered security
3. **Security Audits**: regular security reviews

## References

- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
- [helmet.js](https://helmetjs.github.io/)
- [Security Checklist](https://github.com/shieldfy/API-Security-Checklist)

## Metadata

### Version
- **Current version**: 1.0.0
- **Last updated**: 2025-01-01
- **Compatible platforms**: Claude, ChatGPT, Gemini

### Related skills
- [authentication-setup](../authentication-setup/SKILL.md)
- [deployment](../deployment-automation/SKILL.md)

### Tags
`#security` `#OWASP` `#HTTPS` `#CORS` `#XSS` `#SQL-injection` `#CSRF` `#infrastructure`

## Examples

### Example 1: Basic usage
<!-- Add example content here -->

### Example 2: Advanced usage
<!-- Add advanced example content here -->
