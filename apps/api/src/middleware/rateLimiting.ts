import rateLimit from 'express-rate-limit';
import { Request, Response } from 'express';

/**
 * Aggressive rate limit for password reset
 */
export const passwordResetLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 3, // Max 3 requests per IP
	message: {
		message: 'Demasiadas solicitudes de restablecimiento. Inténtalo en 15 minutos.',
		error: 'RATE_LIMIT_EXCEEDED',
	},
	standardHeaders: true,
	legacyHeaders: false,
	// MCP (fix specs/mcp-server): loopback callers share one IP — key by user
	// for bearer requests, by IP for everything else.
	keyGenerator: (req: Request) =>
		(req as any).mcpAuth ? `u:${(req.user as any)?.id}` : req.ip || 'unknown',
	handler: (req: Request, res: Response) => {
		console.warn(`⚠️  Rate limit - Password reset: IP=${req.ip}, Email=${req.body.email}`);
		res.status(429).json({
			message: 'Demasiadas solicitudes. Por favor, espera.',
			error: 'RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		// Skip rate limiting in development if needed
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Per-email rate limiter (prevent email bombing)
 */
export const emailBasedLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hour
	max: 5, // Max 5 requests per email per hour
	keyGenerator: (req: Request) => {
		const email = req.body.email || req.query.email || 'unknown';
		return `email-${email}`;
	},
	message: {
		message: 'Este correo ha recibido demasiadas solicitudes. Espera 1 hora.',
		error: 'EMAIL_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		// Skip rate limiting in development if needed
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * The account a login attempt targets, spelled the way the local strategy looks
 * it up (lower-cased, trimmed). Keying the limiter by the raw string gave one
 * account a fresh budget for every casing or spacing variant of its own email.
 */
export const loginAccountKey = (req: Request): string => {
	const email = req.body?.email;
	return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : 'unknown';
};

const LOGIN_LIMITED = {
	message: 'Demasiados intentos de inicio de sesión. Inténtalo en 15 minutos.',
	error: 'LOGIN_RATE_LIMIT_EXCEEDED',
};

/**
 * Login rate limiter per address and account (prevent credential stuffing)
 */
export const loginLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 10, // Max 10 attempts
	skipSuccessfulRequests: true,
	message: LOGIN_LIMITED,
	keyGenerator: (req: Request) => `${req.ip}-${loginAccountKey(req)}`,
	skip: (req: Request) => {
		// Skip rate limiting in development if needed
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Ceiling on failed attempts per address, across accounts. The limiter above
 * is keyed by address AND account, so on its own it leaves password spraying
 * — one guess per account, thousands of accounts — bounded only by the global
 * API limiter. Only failures count: a team arriving at a retreat house behind
 * one address and signing in at once is not caught by it.
 */
export const loginIpLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 50,
	skipSuccessfulRequests: true,
	message: LOGIN_LIMITED,
	keyGenerator: (req: Request) => req.ip || 'unknown',
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Ceiling on failed attempts per ACCOUNT, from any address (round 5, M1). The
 * two limiters above count per address, so guesses at one account spread over
 * many addresses met no ceiling at all. The price, accepted on purpose: anyone
 * who fails an account's password this many times locks its password sign-in
 * for the window; its owner still gets in by resetting the password or with
 * Google, which this limiter does not touch.
 *
 * Only a refused password counts (401). A failed reCAPTCHA answers 400 before
 * any password is checked: counting it would let anyone lock an account they
 * only know the address of, with junk tokens and no guess at all.
 */
export const loginAccountLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 20,
	skipSuccessfulRequests: true,
	requestWasSuccessful: (_req: Request, res) => res.statusCode !== 401,
	message: LOGIN_LIMITED,
	keyGenerator: (req: Request) => `login-account:${loginAccountKey(req)}`,
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Registration rate limiter (prevent mass account creation)
 * Stricter than login: IP-only key, lower cap
 */
export const registerLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hour
	max: 5, // Max 5 registration attempts per IP per hour
	skipSuccessfulRequests: false,
	message: {
		message: 'Demasiados intentos de registro. Inténtalo en 1 hora.',
		error: 'REGISTER_RATE_LIMIT_EXCEEDED',
	},
	keyGenerator: (req: Request) => req.ip || 'unknown',
	handler: (req: Request, res: Response) => {
		console.warn(`⚠️  Rate limit - Register: IP=${req.ip}`);
		res.status(429).json({
			message: 'Demasiados intentos de registro. Por favor, espera.',
			error: 'REGISTER_RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * General API rate limiter.
 *
 * Requests that come with an MCP token are counted per user, not per address:
 * the tools call the REST from the server itself, so every user's tool calls
 * arrive from the loopback address. Keyed by IP they would all share ONE
 * budget, and a single user could spend it for everybody (specs/mcp-server
 * R17). They get room for the several REST calls one tool call makes.
 */
export function createApiLimiter(webLimit = 300, mcpLimit = 600) {
	return rateLimit({
		windowMs: 1 * 60 * 1000, // 1 minute
		limit: (req: Request) => ((req as any).mcpAuth ? mcpLimit : webLimit),
		keyGenerator: (req: Request) =>
			(req as any).mcpAuth && (req.user as any)?.id ? `mcp:${(req.user as any).id}` : req.ip || 'unknown',
		message: {
			message: 'Demasiadas solicitudes. Reduce la velocidad.',
			error: 'API_RATE_LIMIT_EXCEEDED',
		},
		skip: (req: Request) => {
			// Skip rate limiting in development if needed
			return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
		},
	});
}

export const apiLimiter = createApiLimiter();

/**
 * Public participant registration rate limiter
 */
export const publicParticipantLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hour
	max: 10, // Max 10 registrations per IP per hour
	keyGenerator: (req: Request) => req.ip || 'unknown',
	message: {
		message: 'Demasiados registros. Inténtalo en 1 hora.',
		error: 'PARTICIPANT_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Reportes de error del cliente desde pantallas públicas.
 *
 * Generoso a propósito: si alguien reintenta tres veces queremos las tres
 * líneas en el log. Pero acotado, porque la ruta es anónima y escribe en el
 * log del API.
 */
export const clientErrorReportLimiter = rateLimit({
	windowMs: 10 * 60 * 1000, // 10 minutos
	max: 20,
	keyGenerator: (req: Request) => req.ip || 'unknown',
	message: {
		message: 'Demasiados reportes.',
		error: 'CLIENT_ERROR_REPORT_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * CSP violation reports (round 5, M3): one page load can report several
 * blocked resources at once, so the budget is wider than for client errors.
 */
export const cspReportLimiter = rateLimit({
	windowMs: 10 * 60 * 1000,
	max: 120,
	keyGenerator: (req: Request) => `csp-report:${req.ip || 'unknown'}`,
	message: { message: 'Demasiados reportes.', error: 'CSP_REPORT_RATE_LIMIT_EXCEEDED' },
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Public community registration rate limiter (prevent spam communities)
 */
export const publicCommunityRegisterLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hour
	max: 3, // Max 3 registrations per IP per hour
	keyGenerator: (req: Request) => req.ip || 'unknown',
	message: {
		message: 'Demasiados registros de comunidad. Inténtalo en 1 hora.',
		error: 'COMMUNITY_REGISTER_RATE_LIMIT_EXCEEDED',
	},
	handler: (req: Request, res: Response) => {
		console.warn(`⚠️  Rate limit - Community register: IP=${req.ip}`);
		res.status(429).json({
			message: 'Demasiados registros de comunidad. Inténtalo en 1 hora.',
			error: 'COMMUNITY_REGISTER_RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Limiter for resend-verification: prevents email-flood by replaying registration.
 * Keyed by email (lowercased) so an attacker can't bypass by rotating IPs.
 */
export const resendVerificationLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hour
	max: 3, // 3 resends per email per hour
	keyGenerator: (req: Request) => {
		const email = ((req.body?.email as string) || '').toLowerCase().trim();
		return `resend-verify:${email || req.ip || 'unknown'}`;
	},
	message: {
		message: 'Demasiados intentos de reenvío. Espera 1 hora.',
		error: 'RESEND_VERIFICATION_RATE_LIMIT_EXCEEDED',
	},
	handler: (req: Request, res: Response) => {
		console.warn(`⚠️  Rate limit - Resend verification: email=${req.body?.email}`);
		res.status(429).json({
			message: 'Demasiados intentos de reenvío. Espera 1 hora.',
			error: 'RESEND_VERIFICATION_RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Limiter para el endpoint de notificación de reunión (G3).
 * Previene que un admin malicioso (o un script abusando una sesión válida) dispare
 * spam-emails masivos a los miembros de su comunidad. Key por user+meetingId para
 * que distintos meetings tengan cuotas independientes.
 */
export const meetingNotifyLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hora
	max: 5, // Máx 5 notificaciones del MISMO meeting por user por hora
	keyGenerator: (req: Request) => {
		const userId = (req as any).user?.id || 'anonymous';
		const meetingId = req.params.meetingId || 'unknown';
		return `notify:${userId}:${meetingId}`;
	},
	message: {
		message: 'Demasiadas notificaciones para esta reunión. Espera 1 hora.',
		error: 'NOTIFY_RATE_LIMIT_EXCEEDED',
	},
	handler: (req: Request, res: Response) => {
		console.warn(
			`⚠️  Rate limit - Notify: user=${(req as any).user?.id} meeting=${req.params.meetingId}`,
		);
		res.status(429).json({
			message: 'Demasiadas notificaciones para esta reunión. Espera 1 hora.',
			error: 'NOTIFY_RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Limiter del análisis de foto de grupo (POST .../face-match): cada llamada consume cuota del
 * modelo de visión (costo) y manda hasta 5 MB. Por usuario, no por IP.
 */
export const faceMatchLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: 6,
	keyGenerator: (req: Request) => `face-match:${(req as any).user?.id || req.ip || 'unknown'}`,
	handler: (req: Request, res: Response) => {
		console.warn(`Rate limit - FaceMatch: user=${(req as any).user?.id}`);
		res.status(429).json({
			message: 'Demasiados análisis de fotos. Espera un minuto.',
			error: 'FACE_MATCH_RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/** Limiter por IP del álbum público (sin sesión): frena el sondeo de tokens. */
export const publicAlbumLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: 60,
	keyGenerator: (req: Request) => `public-album:${req.ip || 'unknown'}`,
	message: { message: 'Demasiadas solicitudes. Espera un momento.' },
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Limiter del upload PÚBLICO de comprobantes (link de capacidad por
 * participante): el token ES la capability, pero el endpoint acepta uploads —
 * 10/h por IP frena un abuso sin estorbar a una familia real (un envío por
 * transferencia, con margen para reintentos).
 */
export const receiptUploadLimiter = rateLimit({
	windowMs: 60 * 60 * 1000,
	max: 10,
	keyGenerator: (req: Request) => `receipt-upload:${req.ip || 'unknown'}`,
	message: { message: 'Demasiados envíos desde esta conexión. Intenta más tarde.' },
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Limiter del webhook de cartas (Cloudflare Email Worker → API). Por IP: los
 * workers de Cloudflare comparten IPs de egreso, así que el techo es generoso
 * (el volumen real de cartas por minuto es bajísimo) y el secret hace el
 * trabajo de autenticación. 60/min frena un secret filtrado sin cortar el
 * tráfico legítimo de una ráfaga de reintentos de Cloudflare.
 */
export const letterWebhookLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: 60,
	keyGenerator: (req: Request) => `letter-webhook:${req.ip || 'unknown'}`,
	message: { message: 'Demasiadas solicitudes. Espera un momento.' },
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Limiter para el alta manual de miembro (POST /communities/:id/members/create).
 * El endpoint responde 409 con NOMBRES de personas globales cuando el
 * teléfono/email matchea — sin esto, un admin puede scriptear probetas de
 * teléfonos y cosechar identidades. 30/min sobra para el uso manual real
 * (una persona por submit, fases de confirmación incluidas). Key por userId,
 * no por IP: varios admins del mismo equipo pueden salir tras el mismo CGNAT.
 */
export const memberCreateLimiter = rateLimit({
	windowMs: 60 * 1000,
	max: 30,
	keyGenerator: (req: Request) => {
		return `member-create:${(req as any).user?.id || req.ip || 'unknown'}`;
	},
	message: {
		message: 'Demasiados intentos de alta. Espera un minuto.',
		error: 'MEMBER_CREATE_RATE_LIMIT_EXCEEDED',
	},
	handler: (req: Request, res: Response) => {
		console.warn(
			`⚠️  Rate limit - MemberCreate: user=${(req as any).user?.id} community=${req.params.id}`,
		);
		res.status(429).json({
			message: 'Demasiados intentos de alta. Espera un minuto.',
			error: 'MEMBER_CREATE_RATE_LIMIT_EXCEEDED',
		});
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Newsletter subscribe/unsubscribe rate limiter (prevent email bombing)
 */
export const newsletterLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hour
	max: 5, // Max 5 requests per IP per hour
	keyGenerator: (req: Request) => req.ip || 'unknown',
	message: {
		message: 'Demasiadas solicitudes de suscripción. Inténtalo en 1 hora.',
		error: 'NEWSLETTER_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Email check rate limiter (prevent email enumeration)
 */
export const emailCheckLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 15, // Max 15 checks per IP per 15 min
	keyGenerator: (req: Request) => req.ip || 'unknown',
	message: {
		message: 'Demasiadas consultas. Inténtalo en 15 minutos.',
		error: 'EMAIL_CHECK_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

const EMAIL_PROOF_LIMITED = {
	message: 'Demasiadas solicitudes de código. Inténtalo más tarde.',
	error: 'EMAIL_PROOF_RATE_LIMIT_EXCEEDED',
};

const skipInDevelopment = (req: Request) =>
	process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';

/**
 * Round 5, B1: mailing the code that proves an email is one's own. Two budgets.
 *
 * Per mailbox: the code is only ever mailed to the address of an existing
 * record, which anyone can type, so without this the endpoint is a pipe into
 * that mailbox. Per connection: the answer tells whether an address has a
 * record, so a script walking addresses is an enumeration attack. It is loose
 * on purpose — a family or a parish office registering several people behind
 * one address must not run out.
 */
export const emailProofRequestLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hora
	max: 20, // 20 códigos por conexión y hora
	keyGenerator: (req: Request) => `email-proof-request:${req.ip || 'unknown'}`,
	message: EMAIL_PROOF_LIMITED,
	skip: skipInDevelopment,
});

export const emailProofEmailLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutos: lo que vive un código
	max: 6, // 6 códigos por correo
	keyGenerator: (req: Request) => `email-proof-email:${loginAccountKey(req)}`,
	message: EMAIL_PROOF_LIMITED,
	skip: skipInDevelopment,
});

export const emailProofVerifyLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutos
	max: 30, // 30 intentos por IP (el código admite 5 intentos por código)
	keyGenerator: (req: Request) => `email-proof-verify:${req.ip || 'unknown'}`,
	message: EMAIL_PROOF_LIMITED,
	skip: skipInDevelopment,
});

/**
 * Text-to-speech: every call renders audio through an outside service. Per
 * signed-in user, so one account cannot turn the endpoint into a generator.
 */
export const ttsLimiter = rateLimit({
	windowMs: 1 * 60 * 1000, // 1 minuto
	max: 30, // 30 reproducciones por minuto por usuario
	keyGenerator: (req: Request) => `tts:${(req as any).user?.id || req.ip || 'unknown'}`,
	message: {
		message: 'Demasiadas solicitudes de audio. Espera un momento.',
		error: 'TTS_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Solicitud pública para unirse a una comunidad (sin sesión). Sin techo propio
 * solo la frenaba el limitador global; además el 409 «ya eres miembro» sirve de
 * oráculo de membresía si se puede probar un correo tras otro.
 */
export const publicJoinLimiter = rateLimit({
	windowMs: 60 * 60 * 1000, // 1 hora
	max: 10, // 10 solicitudes por IP por hora
	keyGenerator: (req: Request) => req.ip || 'unknown',
	message: {
		message: 'Demasiadas solicitudes. Inténtalo más tarde.',
		error: 'COMMUNITY_JOIN_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * Rate limit para el chat de IA (endpoint caro: cada request consume tokens del
 * proveedor = costo). Por USUARIO autenticado (no solo IP), ya que el costo se
 * imputa al usuario y varias sesiones pueden compartir IP.
 */
export const aiChatLimiter = rateLimit({
	windowMs: 1 * 60 * 1000, // 1 minuto
	max: 20, // 20 mensajes por minuto por usuario
	keyGenerator: (req: Request) => (req.user as any)?.id || req.ip || 'unknown',
	message: {
		message: 'Demasiadas solicitudes al asistente. Espera un momento.',
		error: 'AI_CHAT_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});

/**
 * MCP transport (specs/mcp-server R17): 60 tool calls per user per minute.
 * Bearer requests share the loopback IP, so the limiter keys on the
 * authenticated user.
 */
export const mcpLimiter = rateLimit({
	windowMs: 1 * 60 * 1000,
	max: 60,
	keyGenerator: (req: Request) => (req.user as any)?.id || req.ip || 'unknown',
	message: {
		message: 'Demasiadas llamadas al MCP. Espera un momento.',
		error: 'MCP_RATE_LIMIT_EXCEEDED',
	},
	skip: (req: Request) => {
		return process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';
	},
});
