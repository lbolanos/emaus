import { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppDataSource } from '../data-source';
import { User } from '../entities/user.entity';
import { verifyToken } from '../services/apiTokenService';
import { config } from '../config';

/**
 * MCP personal-token auth (specs/mcp-server, D3-a + D4). Requests bearing
 * `Authorization: Bearer emaus_pat_…` authenticate as the token's user;
 * everything else falls through untouched and the cookie flow works exactly
 * as before.
 *
 * Scope gate: a read-only token may only GET/HEAD/OPTIONS — except the MCP
 * endpoint itself (the transport POST). Bearer requests never see the admin
 * routes (BEARER_BLOCKED_PREFIXES) and never hit CSRF (no cookie).
 */

/** Routes a bearer token may never reach, even with write scope (R5). */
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

/** GET /api-tokens/whoami is the one blocked-prefix exception (plan §3.6). */
const BEARER_ALLOWED_EXACT = ['/api-tokens/whoami'];

export function hasBearer(req: Request): boolean {
	const header = req.headers.authorization;
	return typeof header === 'string' && header.startsWith('Bearer ');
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
	const raw = req.headers.authorization!.slice('Bearer '.length).trim();
	const verified = await verifyToken(raw);
	if (!verified) {
		res.status(401).set('WWW-Authenticate', 'Bearer').json({
			message: 'Token inválido, vencido o revocado',
		});
		return;
	}
	const user = await AppDataSource.getRepository(User).findOne({ where: { id: verified.userId } });
	if (!user) {
		res.status(401).set('WWW-Authenticate', 'Bearer').json({ message: 'Token inválido' });
		return;
	}

	const path = req.path.startsWith('/api') ? req.path.slice(4) : req.path;
	if (
		!BEARER_ALLOWED_EXACT.includes(path) &&
		BEARER_BLOCKED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
	) {
		res.status(403).json({ message: 'El token no alcanza esta ruta' });
		return;
	}

	const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
	const isMcpTransport = path === '/mcp';
	if (!safeMethod && !isMcpTransport && !verified.scopes.includes('emaus:write')) {
		res.status(403).json({ message: 'Este token es de solo lectura' });
		return;
	}

	req.user = user;
	// passport.session usually attaches this; for bearer requests it never ran
	// (skipForBearer), but route guards downstream call req.isAuthenticated().
	(req as any).isAuthenticated = () => true;
	(req as any).mcpAuth = { tokenId: verified.tokenId, scopes: verified.scopes, rawToken: raw };
	next();
}

export const mcpAuthOf = (req: Request): { tokenId: string; scopes: string[]; rawToken: string } | null =>
	(req as any).mcpAuth ?? null;
