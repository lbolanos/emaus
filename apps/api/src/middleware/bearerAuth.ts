import { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppDataSource } from '../data-source';
import { User } from '../entities/user.entity';
import { verifyToken } from '../services/apiTokenService';
import { config } from '../config';
import { LOOPBACK_HEADER, isLoopbackProof } from '../mcp/loopback';
import { addressSpentItsTokens, noteTokenFailure } from './tokenFlood';

/**
 * MCP personal-token auth (specs/mcp-server, D3-a + D4). Requests bearing
 * `Authorization: Bearer emaus_pat_…` authenticate as the token's user;
 * everything else falls through untouched and the cookie flow works exactly
 * as before.
 *
 * Where a token is worth something (R5):
 *
 *   - `/api/mcp`, and `GET /api/api-tokens/whoami`: from any client;
 *   - the REST routes the tools call: only from this process, with the
 *     loopback proof (mcp/loopback.ts). Anywhere else the token is refused
 *     before it is even looked up, so it can never serve as a session.
 *
 * Scope gate: a read-only token may only GET/HEAD/OPTIONS — except the MCP
 * endpoint itself (the transport POST). Bearer requests never hit CSRF (no
 * cookie).
 */

/**
 * Routes no tool calls: the account and the administration. Closed to every
 * bearer request, the tools' loopback included (R5).
 */
export const BEARER_BLOCKED_PREFIXES: readonly string[] = [
	'/auth',
	'/api-tokens',
	'/user-management',
	'/retreat-roles',
	'/role-requests',
	'/permission-overrides',
	'/permission-inheritance',
	'/invitations',
	'/audit',
	'/domain-audit',
	'/telemetry',
	'/ai-chat',
	'/csrf-token',
];

export function hasBearer(req: Request): boolean {
	return /^bearer\s/i.test(req.headers.authorization ?? '');
}

/** Runs `mw` only for requests WITHOUT a bearer token. */
export function skipForBearer(mw: RequestHandler): RequestHandler {
	return (req: Request, res: Response, next: NextFunction) => {
		if (hasBearer(req)) {
			return next();
		}
		return mw(req, res, next);
	};
}

export async function bearerAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
	if (!hasBearer(req)) {
		return next();
	}
	if (!config.mcp.enabled) {
		res.status(401).json({ message: 'MCP deshabilitado' });
		return;
	}

	// The path from the root of the app, however this middleware is mounted:
	// under `/api` Express hands over `req.path` WITHOUT that prefix.
	const path = `${req.baseUrl ?? ''}${req.path}`.replace(/\/+$/, '');
	const isTransport = path === '/api/mcp';
	const isWhoami = req.method === 'GET' && path === '/api/api-tokens/whoami';
	const fromTools = isLoopbackProof(req.headers[LOOPBACK_HEADER], `${req.method} ${req.originalUrl}`);
	if (!isTransport && !isWhoami && !fromTools) {
		res.status(403).json({ message: 'El token solo sirve para conectarse al MCP' });
		return;
	}
	if (!isWhoami && BEARER_BLOCKED_PREFIXES.some((p) => path === `/api${p}` || path.startsWith(`/api${p}/`))) {
		res.status(403).json({ message: 'El token no alcanza esta ruta' });
		return;
	}

	// This runs ahead of the API's general limiter, so the flood of made-up
	// tokens is bounded here (tokenFlood.ts).
	const address = req.ip || 'unknown';
	if (addressSpentItsTokens(address)) {
		res.status(429).json({
			message: 'Demasiadas solicitudes. Reduce la velocidad.',
			error: 'BEARER_RATE_LIMIT_EXCEEDED',
		});
		return;
	}

	const raw = req.headers.authorization!.replace(/^bearer\s+/i, '').trim();
	const verified = await verifyToken(raw);
	if (!verified) {
		noteTokenFailure(address);
		res.status(401).set('WWW-Authenticate', 'Bearer').json({
			message: 'Token inválido, vencido o revocado',
		});
		return;
	}
	const user = await AppDataSource.getRepository(User).findOne({ where: { id: verified.userId } });
	if (!user) {
		noteTokenFailure(address);
		res.status(401).set('WWW-Authenticate', 'Bearer').json({ message: 'Token inválido' });
		return;
	}

	const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
	if (!safeMethod && !isTransport && !verified.scopes.includes('emaus:write')) {
		res.status(403).json({ message: 'Este token es de solo lectura' });
		return;
	}

	req.user = user;
	// passport.session usually attaches this; for bearer requests it never ran
	// (skipForBearer), but route guards downstream call req.isAuthenticated().
	(req as any).isAuthenticated = () => true;
	// `fromTools`: the call came from an MCP tool of this process. The routes
	// the tools use read it to enforce refusals (services/aiAssistantService).
	(req as any).mcpAuth = { tokenId: verified.tokenId, scopes: verified.scopes, rawToken: raw, fromTools };
	next();
}

export const mcpAuthOf = (req: Request): { tokenId: string; scopes: string[]; rawToken: string } | null =>
	(req as any).mcpAuth ?? null;
