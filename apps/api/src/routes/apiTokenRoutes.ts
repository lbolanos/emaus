import { Request, Response, NextFunction, Router } from 'express';
import { isAuthenticated } from '../middleware/isAuthenticated';
import { config } from '../config';
import {
	ApiTokenError,
	createToken,
	isEligible,
	listTokens,
	revokeToken,
} from '../services/apiTokenService';
import { authorizationService } from '../middleware/authorization';

export const MAX_TOKEN_NAME = 100;

/**
 * Personal access tokens for the MCP server (specs/mcp-server, D3-a).
 *
 * The whole router answers 404 when MCP_ENABLED is off, except `GET /status`:
 * the settings view is listed for every admin whatever the flag says, and it
 * needs the status to say "not enabled yet" instead of failing to load. Bearer
 * tokens reach ONLY `GET /whoami` (bearerAuth refuses them everywhere else
 * and on every other route of this router); that endpoint has its own gate:
 * an authenticated session OR a verified bearer token.
 */
export const apiTokenController = {
	status: async (_req: Request, res: Response) => {
		const userId = (_req.user as any)?.id;
		res.json({
			enabled: config.mcp.enabled,
			// A1, read from the tables on purpose: a token is only as valid as
			// this says on the same request (see isEligible).
			eligible: userId ? await isEligible(userId) : false,
			mcpUrl: config.mcp.publicUrl,
		});
	},

	list: async (req: Request, res: Response, next: NextFunction) => {
		try {
			res.json(await listTokens((req.user as any).id));
		} catch (error) {
			next(error);
		}
	},

	create: async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { name, write, days, acceptedUsageRule } = req.body ?? {};
			// Shown in the list and in prompts: bounded, and never blank.
			const label = typeof name === 'string' ? name.trim() : '';
			if (!label) {
				return res.status(400).json({ message: 'El nombre es requerido' });
			}
			if (label.length > MAX_TOKEN_NAME) {
				return res.status(400).json({ message: `El nombre no puede pasar de ${MAX_TOKEN_NAME} caracteres` });
			}
			const validDays = days === 90 ? 90 : 30;
			const { token, record } = await createToken((req.user as any).id, {
				name: label,
				write: write === true,
				days: validDays as 30 | 90,
				acceptedUsageRule: acceptedUsageRule === true,
			});
			res.status(201).json({ token, record });
		} catch (error) {
			if (error instanceof ApiTokenError) {
				return res.status(error.httpStatus).json({ message: error.message });
			}
			next(error);
		}
	},

	revoke: async (req: Request, res: Response, next: NextFunction) => {
		try {
			const revoked = await revokeToken((req.user as any).id, req.params.id);
			if (!revoked) {
				return res.status(404).json({ message: 'Token no encontrado' });
			}
			res.status(204).send();
		} catch (error) {
			next(error);
		}
	},

	/**
	 * whoami for the `whoami` MCP tool: identity, global roles and — per
	 * retreat — role and effective permissions, so Claude knows what it may do
	 * before trying (spec R9).
	 */
	whoami: async (req: Request, res: Response) => {
		const userId = (req.user as any)?.id;
		if (!userId) {
			return res.status(401).json({ message: 'No autorizado' });
		}
		const permissions = await authorizationService.getUserPermissions(userId);
		res.json({
			user: { id: userId, displayName: (req.user as any).displayName ?? null, email: (req.user as any).email ?? null },
			globalRoles: permissions.roles,
			retreats: permissions.retreats,
			permissions: permissions.permissions,
		});
	},
};

const router = Router();

router.use((req: Request, res: Response, next: NextFunction) => {
	const isStatus = req.method === 'GET' && req.path === '/status';
	if (!config.mcp.enabled && !isStatus) {
		return res.status(404).json({ message: 'Not found' });
	}
	// Bearer reaches only /whoami (bearerAuth refuses it everywhere else);
	// the rest demands a session. POST/DELETE/GET-list are CSRF-protected by
	// the normal mount for cookie callers.
	const isWhoami = req.method === 'GET' && req.path === '/whoami';
	if (isWhoami && (req as any).mcpAuth) {
		return next();
	}
	return isAuthenticated(req, res, next);
});

router.get('/status', apiTokenController.status);
router.get('/whoami', apiTokenController.whoami);
router.get('/', apiTokenController.list);
router.post('/', apiTokenController.create);
router.delete('/:id', apiTokenController.revoke);

export default router;
