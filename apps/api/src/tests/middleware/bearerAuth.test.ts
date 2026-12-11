/**
 * M1.4 (specs/mcp-server): bearer auth middleware + the request chain.
 *
 * verifyToken and the User repository are mocked; what's under test is the
 * middleware contract. The two "assumption" tests at the top pin behaviours
 * the whole design rests on (research.md §9).
 */
import express from 'express';
import request from 'supertest';
import * as apiTokenService from '../../services/apiTokenService';
import { authorizationService } from '../../middleware/authorization';

jest.mock('../../services/apiTokenService', () => ({
	...jest.requireActual('../../services/apiTokenService'),
	verifyToken: jest.fn(),
}));
jest.mock('../../data-source', () => ({
	AppDataSource: {
		getRepository: () => ({ findOne: jest.fn().mockResolvedValue({ id: 'u-1', isPending: false }) }),
	},
}));

import { bearerAuth, hasBearer, skipForBearer, BEARER_BLOCKED_PREFIXES } from '../../middleware/bearerAuth';
import { isAuthenticated } from '../../middleware/isAuthenticated';
import { csrfMiddleware } from '../../middleware/csrfAlternative';
import { config } from '../../config';

const mockedVerify = apiTokenService.verifyToken as jest.Mock;
const TOKEN = 'emaus_pat_abcdefg';

function mwApp(mw: any, method = 'get', path = '/') {
	const app = express();
	(app as any)[method](path, (req: any, res: any, next: any) => mw(req, res, next), (_r: any, res: any) =>
		res.json({ reached: true }),
	);
	return app;
}

describe('bearer auth (M1.4)', () => {
	beforeEach(async () => {
		mockedVerify.mockReset();
		mockedVerify.mockResolvedValue({ tokenId: 't-1', userId: 'u-1', scopes: ['emaus:read'] });
		// The contract tests don't exercise the switch (only its own case does).
		config.mcp.enabled = true;
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	// ---- Assumption tests: the design rests on these two ----
	it('ASSUMPTION: assigning req.user makes isAuthenticated pass', () => {
		const req: any = {
			user: { id: 'u-1' },
			isAuthenticated: () => true,
		};
		const next = jest.fn();
		isAuthenticated(req, {} as any, next);
		expect(next).toHaveBeenCalled();
	});

	it('ASSUMPTION: skipForBearer lets a bearer request through without running the session', async () => {
		const inner = jest.fn((_req: any, res: any, next: any) => {
			res.set('Set-Cookie', 'emaus.sid=injected');
			next();
		});
		const chained = skipForBearer(inner);
		const app = express();
		app.use(chained);
		app.use(bearerAuth);
		app.get('/api/things', (_r, res) => res.json({ ok: true }));
		const res = await request(app).get('/api/things').set('Authorization', `Bearer ${TOKEN}`);
		expect(res.status).toBe(200);
		expect(res.headers['set-cookie']).toBeUndefined();
	});

	// ---- Contract ----
	it('no Authorization header → untouched (next without side effects)', async () => {
		const next = jest.fn();
		const req: any = { headers: {} };
		await bearerAuth(req, {} as any, next);
		expect(next).toHaveBeenCalled();
		expect((req as any).mcpAuth).toBeUndefined();
	});

	it('MCP_ENABLED off → 401 even with a token', async () => {
		config.mcp.enabled = false;
		try {
			const req: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: '/api/things', method: 'GET' };
			const res: any = {};
			res.status = jest.fn().mockReturnThis();
			res.json = jest.fn().mockReturnThis();
			const next = jest.fn();
			await bearerAuth(req, res, next);
			expect(res.status).toHaveBeenCalledWith(401);
			expect(next).not.toHaveBeenCalled();
		} finally {
			config.mcp.enabled = true;
		}
	});

	it('bad token → 401 with WWW-Authenticate', async () => {
		mockedVerify.mockResolvedValue(null);
		const res = await request(mwApp(bearerAuth, 'get', '/api/things'))
			.get('/api/things')
			.set('Authorization', `Bearer emaus_pat_bad`);
		expect(res.status).toBe(401);
		expect(res.headers['www-authenticate']).toBe('Bearer');
	});

	it('good token → req.user and req.mcpAuth set', async () => {
		const req: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: '/api/things', method: 'GET' };
		const next = jest.fn();
		await bearerAuth(req, {} as any, next);
		expect(next).toHaveBeenCalled();
		expect(req.user).toMatchObject({ id: 'u-1' });
		expect(req.mcpAuth).toMatchObject({ tokenId: 't-1' });
		expect(typeof (req as any).isAuthenticated).toBe('function');
		expect((req as any).isAuthenticated()).toBe(true);
	});

	it(`every blocked prefix → 403 (${BEARER_BLOCKED_PREFIXES.length} of them)`, async () => {
		for (const prefix of BEARER_BLOCKED_PREFIXES) {
			const req: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: `/api${prefix}/sub`, method: 'GET' };
			const res: any = { statusCode: 200, body: undefined };
			res.status = jest.fn((c: number) => {
				res.statusCode = c;
				return res;
			});
			res.json = jest.fn((b: any) => {
				res.body = b;
				return res;
			});
			const next = jest.fn();
			await bearerAuth(req, res, next);
			expect(res.statusCode).toBe(403);
		}
	});

	it('GET /api-tokens/whoami passes despite the /api-tokens prefix', async () => {
		const req: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: '/api/api-tokens/whoami', method: 'GET' };
		const next = jest.fn();
		await bearerAuth(req, {} as any, next);
		expect(next).toHaveBeenCalled();
	});

	it('read token: POST → 403; GET → passes; POST /mcp (transport) → passes', async () => {
		const deny: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: '/api/payments', method: 'POST' };
		const nextDeny = jest.fn();
		const resDeny: any = {};
		resDeny.status = jest.fn().mockReturnThis();
		resDeny.json = jest.fn().mockReturnThis();
		await bearerAuth(deny, resDeny, nextDeny);
		expect(nextDeny).not.toHaveBeenCalled();
		expect(resDeny.status).toHaveBeenCalledWith(403);

		const getReq: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: '/api/payments', method: 'GET' };
		const nextGet = jest.fn();
		await bearerAuth(getReq, {} as any, nextGet);
		expect(nextGet).toHaveBeenCalled();

		const mcpReq: any = { headers: { authorization: `Bearer ${TOKEN}` }, path: '/api/mcp', method: 'POST' };
		const nextMcp = jest.fn();
		await bearerAuth(mcpReq, {} as any, nextMcp);
		expect(nextMcp).toHaveBeenCalled();
	});

	it('invalid bearer header with a valid session cookie → 401 (the cookie does not rescue)', async () => {
		mockedVerify.mockResolvedValue(null);
		const app = express();
		// Simulate an authenticated cookie session BEFORE bearerAuth.
		app.use((req: any, _res: any, next: any) => {
			req.isAuthenticated = () => true;
			req.user = { id: 'cookie-user' };
			next();
		});
		app.use(bearerAuth);
		app.post('/api/payments', (_r, res) => res.json({ ok: true }));
		const res = await request(app)
			.post('/api/payments')
			.set('Authorization', 'Bearer emaus_pat_stale')
			.set('Cookie', 'emaus.sid=valid-session');
		expect(res.status).toBe(401);
	});

	it('criterion 13: a cookie session POST without a CSRF token still gets 403', async () => {
		const req: any = {
			headers: {},
			method: 'POST',
			session: {}, // no csrfToken inside
		};
		const res: any = {};
		res.status = jest.fn().mockReturnThis();
		res.json = jest.fn().mockReturnThis();
		const next = jest.fn();
		csrfMiddleware.validate(req, res, next);
		expect(res.status).toHaveBeenCalledWith(403);
		expect(next).not.toHaveBeenCalled();
	});

	it('hasBearer is a pure header check', () => {
		expect(hasBearer({ headers: { authorization: 'Bearer x' } } as any)).toBe(true);
		expect(hasBearer({ headers: { authorization: 'Basic x' } } as any)).toBe(false);
		expect(hasBearer({ headers: {} } as any)).toBe(false);
	});
});
