/**
 * M1.4 / M6.1 (specs/mcp-server): bearer auth middleware + the request chain.
 *
 * verifyToken and the User repository are mocked; what's under test is the
 * middleware contract: WHERE a personal token is worth something (R5), the
 * scope gate, and the chain the app mounts it in. The two "assumption" tests
 * pin behaviours the whole design rests on (research.md §9). The same
 * boundary, against the REAL bundle, is in mcp/boundary.setup.test.ts.
 */
import express from 'express';
import request from 'supertest';
import * as apiTokenService from '../../services/apiTokenService';

jest.mock('../../services/apiTokenService', () => ({
	...jest.requireActual('../../services/apiTokenService'),
	verifyToken: jest.fn(),
}));
jest.mock('../../data-source', () => ({
	AppDataSource: {
		getRepository: () => ({ findOne: jest.fn().mockResolvedValue({ id: 'u-1', isPending: false }) }),
	},
}));

import {
	bearerAuth,
	hasBearer,
	skipForBearer,
	BEARER_BLOCKED_PREFIXES,
} from '../../middleware/bearerAuth';
import { LOOPBACK_HEADER, loopbackProof } from '../../mcp/loopback';
import { isAuthenticated } from '../../middleware/isAuthenticated';
import { csrfMiddleware } from '../../middleware/csrfAlternative';
import { config } from '../../config';

const mockedVerify = apiTokenService.verifyToken as jest.Mock;
const TOKEN = 'emaus_pat_unit-test';
const FORGED = '1.' + 'a'.repeat(43);

/**
 * A bearer request as bearerAuth sees it. `mounted` mimics `app.use('/api',
 * bearerAuth)`: there Express hands over `req.path` WITHOUT the prefix and
 * `req.baseUrl` with it — the middleware once read the full path off the
 * wrong one, and `/api-tokens` did not match its own blocklist entry.
 */
function bearerReq(
	method: string,
	fullPath: string,
	opts: { mounted?: boolean; proof?: boolean; token?: string } = {},
): any {
	const [pathname] = fullPath.split('?');
	const req: any = {
		method,
		headers: { authorization: `Bearer ${opts.token ?? TOKEN}` },
		originalUrl: fullPath,
	};
	if (opts.mounted) {
		req.baseUrl = '/api';
		req.path = pathname.slice('/api'.length);
	} else {
		req.baseUrl = '';
		req.path = pathname;
	}
	if (opts.proof) req.headers[LOOPBACK_HEADER] = loopbackProof(`${method} ${fullPath}`);
	return req;
}

function resStub() {
	const res: any = { statusCode: 200, body: undefined, headers: {} };
	res.status = (code: number) => {
		res.statusCode = code;
		return res;
	};
	res.set = (name: string, value: string) => {
		res.headers[name] = value;
		return res;
	};
	res.json = (body: unknown) => {
		res.body = body;
		return res;
	};
	return res;
}

/** Runs the middleware on a request; returns what the caller would see. */
async function run(req: any) {
	const res = resStub();
	const next = jest.fn();
	await bearerAuth(req, res, next);
	return { status: res.statusCode, body: res.body, headers: res.headers ?? {}, next, req };
}

describe('bearer auth (M1.4, M6.1)', () => {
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
		const app = express();
		app.use(skipForBearer(inner));
		app.use('/api', bearerAuth);
		app.all('/api/mcp', (_req, res) => res.json({ ok: true }));
		const res = await request(app).get('/api/mcp').set('Authorization', `Bearer ${TOKEN}`);
		expect(res.status).toBe(200);
		expect(res.headers['set-cookie']).toBeUndefined();
	});

	// ---- The header ----
	it('no Authorization header → untouched (next without side effects)', async () => {
		const req: any = { headers: {} };
		const next = jest.fn();
		await bearerAuth(req, {} as any, next);
		expect(next).toHaveBeenCalled();
		expect((req as any).mcpAuth).toBeUndefined();
	});

	it('hasBearer is a pure header check, whatever the case of the scheme', () => {
		expect(hasBearer({ headers: { authorization: 'Bearer x' } } as any)).toBe(true);
		expect(hasBearer({ headers: { authorization: 'bearer x' } } as any)).toBe(true);
		expect(hasBearer({ headers: { authorization: 'BEARER   x' } } as any)).toBe(true);
		expect(hasBearer({ headers: { authorization: 'Basic x' } } as any)).toBe(false);
		expect(hasBearer({ headers: {} } as any)).toBe(false);
	});

	it('MCP_ENABLED off → 401 even with a token, before it is looked up', async () => {
		config.mcp.enabled = false;
		try {
			const outcome = await run(bearerReq('GET', '/api/mcp'));
			expect(outcome.status).toBe(401);
			expect(outcome.next).not.toHaveBeenCalled();
			expect(mockedVerify).not.toHaveBeenCalled();
		} finally {
			config.mcp.enabled = true;
		}
	});

	// ---- R5: the token is not a session ----
	it('outside the MCP surface the token is refused before it is looked up', async () => {
		for (const [method, path] of [
			['GET', '/api/participants?retreatId=r-1'],
			['DELETE', '/api/participants/p-1'],
			['POST', '/api/payments'],
			['GET', '/api/api-tokens'],
			['GET', '/api/user-management'],
		]) {
			const outcome = await run(bearerReq(method, path));
			expect({ path, status: outcome.status, body: outcome.body }).toEqual({
				path,
				status: 403,
				body: { message: 'El token solo sirve para conectarse al MCP' },
			});
			expect(outcome.next).not.toHaveBeenCalled();
		}
		// Not one database read for all of the above.
		expect(mockedVerify).not.toHaveBeenCalled();
	});

	it('a proof from outside is worth nothing', async () => {
		for (const proof of [FORGED, '', 'x', 'a'.repeat(64)]) {
			const req = bearerReq('GET', '/api/participants');
			req.headers[LOOPBACK_HEADER] = proof;
			const outcome = await run(req);
			expect({ proof, status: outcome.status }).toEqual({ proof, status: 403 });
		}
		expect(mockedVerify).not.toHaveBeenCalled();
	});

	it('the surface: /api/mcp by any method, and GET whoami, take a token with no proof', async () => {
		for (const [method, path] of [
			['POST', '/api/mcp'],
			['GET', '/api/mcp'],
			['POST', '/api/mcp/'],
			['GET', '/api/api-tokens/whoami'],
		]) {
			expect((await run(bearerReq(method, path))).next).toHaveBeenCalled();
		}
		// whoami is a GET; as a write it is token management, out of reach.
		expect((await run(bearerReq('POST', '/api/api-tokens/whoami'))).status).toBe(403);
	});

	it('mounted under /api, the surface and the blocklist are read off the full path', async () => {
		// With the bare `req.path` ("/api-tokens/…") the `/api-tokens` entry
		// never matched, and a write token could list, mint and revoke tokens.
		expect((await run(bearerReq('GET', '/api/api-tokens/whoami', { mounted: true }))).next).toHaveBeenCalled();
		const lookups = mockedVerify.mock.calls.length;
		const list = await run(bearerReq('GET', '/api/api-tokens', { mounted: true }));
		expect(list.status).toBe(403);
		// Refused before the token was even looked up.
		expect(mockedVerify.mock.calls.length).toBe(lookups);
		const mint = await run(bearerReq('POST', '/api/api-tokens', { mounted: true, proof: true }));
		expect({ status: mint.status, body: mint.body }).toEqual({ status: 403, body: { message: 'El token no alcanza esta ruta' } });
		expect((await run(bearerReq('POST', '/api/mcp', { mounted: true }))).next).toHaveBeenCalled();
	});

	it('the tools reach the REST routes with their proof, but never the blocked ones', async () => {
		const tools = await run(bearerReq('GET', '/api/participants?retreatId=r-1', { proof: true }));
		expect(tools.next).toHaveBeenCalled();
		expect(tools.req.mcpAuth).toMatchObject({ tokenId: 't-1' });
		expect((await run(bearerReq('GET', '/api/auth/me', { proof: true }))).status).toBe(403);
		expect((await run(bearerReq('GET', '/api/api-tokens', { proof: true }))).status).toBe(403);
	});

	it(`every blocked prefix → 403, tools' calls included (${BEARER_BLOCKED_PREFIXES.length} of them)`, async () => {
		for (const prefix of BEARER_BLOCKED_PREFIXES) {
			const outcome = await run(bearerReq('GET', `/api${prefix}/sub`, { proof: true }));
			expect({ prefix, status: outcome.status }).toEqual({ prefix, status: 403 });
		}
	});

	it('a proof is bound to the one call it was made for', async () => {
		const elsewhere = bearerReq('GET', '/api/payments');
		elsewhere.headers[LOOPBACK_HEADER] = loopbackProof('GET /api/participants');
		expect((await run(elsewhere)).status).toBe(403);
		const stale = bearerReq('GET', '/api/participants');
		stale.headers[LOOPBACK_HEADER] = loopbackProof('GET /api/participants', Date.now() - 10 * 60_000);
		expect((await run(stale)).status).toBe(403);
		// A minute on either side of a window edge is still the same call.
		const now = Date.now();
		const edges = bearerReq('GET', '/api/participants');
		edges.headers[LOOPBACK_HEADER] = loopbackProof('GET /api/participants', now - 59_000);
		expect((await run(edges)).next).toHaveBeenCalled();
		expect(mockedVerify).toHaveBeenCalledTimes(1);
	});

	// ---- Token and scope ----
	it('bad token on the surface → 401 with WWW-Authenticate', async () => {
		mockedVerify.mockResolvedValue(null);
		const outcome = await run(bearerReq('GET', '/api/mcp'));
		expect(outcome.status).toBe(401);
		expect(outcome.headers['WWW-Authenticate']).toBe('Bearer');
	});

	it('good token → req.user and req.mcpAuth set', async () => {
		const outcome = await run(bearerReq('GET', '/api/things', { proof: true }));
		expect(outcome.next).toHaveBeenCalled();
		expect(outcome.req.user).toMatchObject({ id: 'u-1' });
		expect(outcome.req.mcpAuth).toMatchObject({ tokenId: 't-1', rawToken: TOKEN });
		expect(outcome.req.isAuthenticated()).toBe(true);
	});

	it('read token: POST → 403, from the tools too; GET → passes; POST /mcp (transport) → passes', async () => {
		for (const proof of [false, true]) {
			expect((await run(bearerReq('POST', '/api/payments', { proof }))).status).toBe(403);
		}
		expect((await run(bearerReq('GET', '/api/payments', { proof: true }))).next).toHaveBeenCalled();
		expect((await run(bearerReq('POST', '/api/mcp'))).next).toHaveBeenCalled();
		// A write token may write through the tools.
		mockedVerify.mockResolvedValue({ tokenId: 't-2', userId: 'u-1', scopes: ['emaus:read', 'emaus:write'] });
		expect((await run(bearerReq('POST', '/api/payments', { proof: true }))).next).toHaveBeenCalled();
	});

	it('invalid bearer with a valid session cookie → refused (the cookie does not rescue)', async () => {
		mockedVerify.mockResolvedValue(null);
		const app = express();
		// Simulate an authenticated cookie session BEFORE bearerAuth.
		app.use((req: any, _res: any, next: any) => {
			req.isAuthenticated = () => true;
			req.user = { id: 'cookie-user' };
			next();
		});
		app.use('/api', bearerAuth);
		app.post('/api/mcp', (_req, res) => res.json({ ok: true }));
		app.post('/api/payments', (_req, res) => res.json({ ok: true }));
		// On the transport it is a bad credential; on a REST route it is not even looked at.
		expect(
			(await request(app).post('/api/mcp').set('Authorization', 'Bearer emaus_pat_stale').set('Cookie', 'emaus.sid=valid-session')).status,
		).toBe(401);
		expect(
			(await request(app).post('/api/payments').set('Authorization', 'Bearer emaus_pat_stale').set('Cookie', 'emaus.sid=valid-session')).status,
		).toBe(403);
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
});
