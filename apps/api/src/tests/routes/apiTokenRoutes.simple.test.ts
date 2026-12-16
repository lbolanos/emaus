/**
 * M1.6 (specs/mcp-server): the /api/api-tokens router.
 *
 * The session gate is mocked at the middleware layer like the other route
 * tests; the bearer path is exercised by setting req.mcpAuth through the same
 * mock (bearerAuth itself is covered in bearerAuth.test.ts). MCP_ENABLED is
 * flipped per test through the config object.
 */
import request from 'supertest';
import express from 'express';

const state = { enabled: false };

jest.mock('@/config', () => ({
	config: {
		env: 'test',
		mcp: {
			get enabled() {
				return state.enabled;
			},
			publicUrl: 'http://localhost:5173/api/mcp',
			tokenMaxDays: 90,
		},
	},
}));

let authenticated: boolean | null = true;
let bearerScope: string | null = null;

jest.mock('../../middleware/isAuthenticated', () => ({
	isAuthenticated: (req: any, res: any, next: any) => {
		if (authenticated !== null) {
			req.user = { id: 'u-1', displayName: 'Test', email: 't@test.local' };
			return next();
		}
		return res.status(401).json({ message: 'Unauthorized' });
	},
}));
jest.mock('../../middleware/authentication', () => ({
	isAuthenticated: (req: any, res: any, next: any) => {
		if (authenticated !== null) {
			req.user = { id: 'u-1', displayName: 'Test', email: 't@test.local' };
			return next();
		}
		return res.status(401).json({ message: 'Unauthorized' });
	},
}));
// bearerAuth ran earlier in the chain: a bearer request reaches the router
// with mcpAuth set and isAuthenticated mocked away.
jest.mock('../../middleware/authorization', () => {
	const actual = jest.requireActual('../../middleware/authorization');
	return {
		...actual,
		authorizationService: {
			...actual.authorizationService,
			getUserPermissions: jest.fn().mockResolvedValue({
				permissions: ['retreat:read'],
				roles: ['superadmin'],
				retreats: [{ retreatId: 'r-1', role: 'admin' }],
			}),
			hasRole: jest.fn().mockResolvedValue(true),
		},
	};
});

import apiTokenRoutes from '../../routes/apiTokenRoutes';
import {
	createToken,
	isEligible,
	revokeToken,
	listTokens,
} from '../../services/apiTokenService';
import { ApiTokenError } from '../../services/apiTokenService';
import { listenForTests } from '../test-utils/testServer';

jest.mock('../../services/apiTokenService', () => ({
	...jest.requireActual('../../services/apiTokenService'),
	createToken: jest.fn(),
	isEligible: jest.fn(),
	listTokens: jest.fn().mockResolvedValue([]),
	revokeToken: jest.fn(),
}));

const app = express();
app.use(express.json());
// Same chain shape as index.ts: session-like gate, bearer flag, then router.
app.use((req: any, _res: any, next: any) => {
	if (bearerScope) {
		(req as any).mcpAuth = { tokenId: 't-1', scopes: bearerScope.split(' '), rawToken: 'x' };
		(req as any).user = { id: 'u-1', displayName: 'Test', email: 't@test.local' };
	} else if (authenticated) {
		(req as any).user = { id: 'u-1', displayName: 'Test', email: 't@test.local' };
	}
	next();
});
app.use('/api/api-tokens', apiTokenRoutes);

// One listener for the suite: `request(server)` opens an ephemeral port per
// request, and on this Mac another application answers some of them.
let server: Awaited<ReturnType<typeof listenForTests>>;
beforeAll(async () => {
	server = await listenForTests(app);
});
afterAll(async () => {
	await new Promise((done) => server.close(done));
});

describe('api-tokens routes (M1.6)', () => {
	beforeEach(() => {
		authenticated = true;
		bearerScope = null;
		state.enabled = true;
		jest.clearAllMocks();
		(createToken as jest.Mock).mockReset();
		(revokeToken as jest.Mock).mockReset();
		(isEligible as jest.Mock).mockResolvedValue(true);
	});

	it('with MCP_ENABLED off only the status answers, and it says so', async () => {
		state.enabled = false;
		// The settings view needs this to say "not enabled yet" instead of
		// failing to load: it carries nothing but the flag and the eligibility.
		const status = await request(server).get('/api/api-tokens/status');
		expect(status.status).toBe(200);
		expect(status.body).toMatchObject({ enabled: false, eligible: true });

		// Everything that could create, list or use a token stays absent.
		expect((await request(server).get('/api/api-tokens')).status).toBe(404);
		expect((await request(server).post('/api/api-tokens')).status).toBe(404);
		expect((await request(server).get('/api/api-tokens/whoami')).status).toBe(404);
	});

	it('the status still demands a session when MCP_ENABLED is off', async () => {
		state.enabled = false;
		authenticated = null;
		expect((await request(server).get('/api/api-tokens/status')).status).toBe(401);
	});

	it('without session or bearer → 401', async () => {
		authenticated = null;
		expect((await request(server).get('/api/api-tokens')).status).toBe(401);
	});

	it('POST creates and returns the token once; GET / never returns it', async () => {
		(createToken as jest.Mock).mockResolvedValue({
			token: 'emaus_pat_shown-once',
			record: { id: 't-1', name: 'Claude', tokenPrefix: 'emaus_pat_ab', scopes: ['emaus:read'] },
		});
		const created = await request(server)
			.post('/api/api-tokens')
			.send({ name: 'Claude', write: false, days: 30 });
		expect(created.status).toBe(201);
		expect(created.body.token).toBe('emaus_pat_shown-once');

		(listTokens as jest.Mock).mockResolvedValue([{ id: 't-1', name: 'Claude' }]);
		const list = await request(server).get('/api/api-tokens');
		expect(JSON.stringify(list.body)).not.toContain('shown-once');
	});

	it('POST without eligibility → 403 with the service message', async () => {
		(createToken as jest.Mock).mockRejectedValue(
			new ApiTokenError(403, 'Solo superadmin y admin de retiro pueden crear tokens de acceso'),
		);
		const res = await request(server).post('/api/api-tokens').send({ name: 'x' });
		expect(res.status).toBe(403);
		expect(res.body.message).toContain('Solo superadmin');
	});

	it('DELETE of a foreign token → 404 and it stays active', async () => {
		(revokeToken as jest.Mock).mockResolvedValue(false);
		const res = await request(server).delete('/api/api-tokens/foreign-id');
		expect(res.status).toBe(404);
		expect(revokeToken).toHaveBeenCalledWith('u-1', 'foreign-id');
	});

	it('bearer reaches only /whoami; the rest is session-only', async () => {
		bearerScope = 'emaus:read';
		authenticated = null; // no session

		const who = await request(server).get('/api/api-tokens/whoami');
		expect(who.status).toBe(200);
		expect(who.body.globalRoles).toEqual(['superadmin']);
		expect(who.body.retreats[0]).toMatchObject({ retreatId: 'r-1', role: 'admin' });

		const list = await request(server).get('/api/api-tokens');
		expect(list.status).toBe(401);

		bearerScope = null;
		authenticated = true;
		const whoSession = await request(server).get('/api/api-tokens/whoami');
		expect(whoSession.status).toBe(200);
	});

	it('status reports enabled/eligible/mcpUrl', async () => {
		const res = await request(server).get('/api/api-tokens/status');
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ enabled: true, eligible: true, mcpUrl: 'http://localhost:5173/api/mcp' });
		// A1 is asked of the roles tables (isEligible), not of the permission cache.
		expect(isEligible).toHaveBeenCalledWith('u-1');
		(isEligible as jest.Mock).mockResolvedValue(false);
		expect((await request(server).get('/api/api-tokens/status')).body.eligible).toBe(false);
	});

	it('a token name is required, never blank, and bounded', async () => {
		for (const name of [undefined, '', '   ', 5, {}]) {
			const res = await request(server).post('/api/api-tokens').send({ name, write: false, days: 30 });
			expect({ name, status: res.status, message: res.body.message }).toEqual({
				name,
				status: 400,
				message: 'El nombre es requerido',
			});
		}
		const long = await request(server).post('/api/api-tokens').send({ name: 'n'.repeat(101), write: false, days: 30 });
		expect({ status: long.status, message: long.body.message }).toEqual({
			status: 400,
			message: 'El nombre no puede pasar de 100 caracteres',
		});
		expect(createToken).not.toHaveBeenCalled();

		// A well-formed name reaches the service trimmed.
		(createToken as jest.Mock).mockResolvedValue({ token: 'emaus_pat_x', record: { id: 't-1' } });
		const ok = await request(server).post('/api/api-tokens').send({ name: '  Claude  ', write: false, days: 30 });
		expect(ok.status).toBe(201);
		expect(createToken).toHaveBeenCalledWith('u-1', { name: 'Claude', write: false, days: 30, acceptedUsageRule: false });
	});

	// A9: only a real `true` counts as having accepted the usage rule.
	it('the usage rule acceptance reaches the service only as a real true', async () => {
		(createToken as jest.Mock).mockResolvedValue({ token: 'raw', record: { id: 't-1' } });
		await request(server).post('/api/api-tokens').send({ name: 'Claude', write: false, days: 30, acceptedUsageRule: 'yes' });
		expect(createToken).toHaveBeenLastCalledWith('u-1', { name: 'Claude', write: false, days: 30, acceptedUsageRule: false });

		await request(server).post('/api/api-tokens').send({ name: 'Claude', write: false, days: 30, acceptedUsageRule: true });
		expect(createToken).toHaveBeenLastCalledWith('u-1', { name: 'Claude', write: false, days: 30, acceptedUsageRule: true });
	});

	it('a POST without the usage rule acceptance answers 400 with the service message', async () => {
		(createToken as jest.Mock).mockRejectedValue(new ApiTokenError(400, 'Debes aceptar la regla de uso para crear un token'));
		const res = await request(server).post('/api/api-tokens').send({ name: 'Claude', write: false, days: 30 });
		expect(res.status).toBe(400);
		expect(res.body.message).toContain('regla de uso');
	});
});
