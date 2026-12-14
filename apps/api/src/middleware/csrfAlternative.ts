import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Operations whose token is rotated after use, spelled as the request reaches
 * this middleware: `req.baseUrl` (the `/api` the router is mounted at) plus
 * `req.path`. Comparing `req.path` alone against these full paths never
 * matched, so the rotation never ran.
 */
const HIGH_VALUE_OPERATIONS = ['/api/retreat-roles', '/api/permission-overrides', '/api/user-management'];

function generateCsrfToken(): string {
	return crypto.randomBytes(32).toString('hex');
}

/**
 * The session's CSRF token, creating it if the session does not have one yet.
 */
export function ensureCsrfToken(req: Request): string {
	if (!req.session.csrfToken) {
		req.session.csrfToken = generateCsrfToken();
	}
	return req.session.csrfToken;
}

/**
 * Hands out the session's CSRF token when the session already has one.
 *
 * Nothing is minted here. A token is created when the client asks for it
 * (`GET /api/csrf-token`) or when a protected write arrives — not on every
 * anonymous request, which used to leave a session row behind for each one.
 */
export function csrfTokenMiddleware(req: Request, res: Response, next: NextFunction) {
	const token = req.session?.csrfToken;
	if (token) {
		res.setHeader('X-CSRF-Token', token);
		res.locals.csrfToken = token;
	}
	next();
}

/**
 * Middleware para validar token CSRF
 */
export function csrfValidationMiddleware(req: Request, res: Response, next: NextFunction) {
	// Métodos seguros no requieren validación CSRF
	if (SAFE_METHODS.includes(req.method)) {
		return next();
	}

	// The token to compare against. A session that never fetched one gets a
	// fresh, unknown value: no request token can match it.
	const sessionToken = ensureCsrfToken(req);

	// The token travels in a header or in the body. It is not read from the
	// query string: URLs end up in access logs.
	const bodyToken = req.body && typeof req.body === 'object' ? req.body._csrf : undefined;
	const requestToken = req.headers['x-csrf-token'] || bodyToken;

	if (typeof requestToken !== 'string' || !requestToken) {
		return res.status(403).json({
			message: 'Token CSRF requerido',
			error: 'CSRF_TOKEN_REQUIRED',
		});
	}

	// Validar token usando timing-safe comparison
	let matches = false;
	try {
		matches = crypto.timingSafeEqual(Buffer.from(requestToken), Buffer.from(sessionToken));
	} catch (error) {
		// timingSafeEqual throws if buffer lengths don't match
	}
	if (!matches) {
		return res.status(403).json({
			message: 'Token CSRF inválido',
			error: 'CSRF_TOKEN_INVALID',
		});
	}

	// Rotate token for high-value operations
	const fullPath = `${req.baseUrl}${req.path}`;
	const isHighValue = HIGH_VALUE_OPERATIONS.some((path) => fullPath.startsWith(path));
	if (isHighValue) {
		const newToken = generateCsrfToken();
		req.session.csrfToken = newToken;
		res.setHeader('X-CSRF-Token-New', newToken);
	}

	next();
}

/**
 * Exportar middleware CSRF
 */
export const csrfMiddleware = {
	generateToken: csrfTokenMiddleware,
	validate: csrfValidationMiddleware,
};
