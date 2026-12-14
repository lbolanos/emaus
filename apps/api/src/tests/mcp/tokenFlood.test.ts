/**
 * The bound on unverified tokens (middleware/tokenFlood.ts): a flood of
 * made-up tokens costs at most the ceiling in database lookups per address
 * and minute. The rest of bearerAuth is covered in
 * tests/middleware/bearerAuth.test.ts.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import * as apiTokenService from '../../services/apiTokenService';
import { config } from '../../config';

jest.mock('../../services/apiTokenService', () => ({
	...jest.requireActual('../../services/apiTokenService'),
	verifyToken: jest.fn(),
}));
jest.mock('../../data-source', () => ({
	AppDataSource: {
		getRepository: () => ({ findOne: jest.fn().mockResolvedValue({ id: 'u-1', isPending: false }) }),
	},
}));

import { bearerAuth } from '../../middleware/bearerAuth';
import { addressSpentItsTokens, forgetTokenFailures, noteTokenFailure, tokenFailures } from '../../middleware/tokenFlood';
import { listenForTests } from '../test-utils/testServer';

const mockedVerify = apiTokenService.verifyToken as jest.Mock;
const GOOD = 'emaus_pat_good';
const CEILING = 300;

const call = (server: http.Server, token: string) =>
	request(server).post('/api/mcp').set('Authorization', `Bearer ${token}`).send({});

describe('token flood', () => {
	const wasEnabled = config.mcp.enabled;

	beforeEach(() => {
		// Set on purpose: the developer's apps/api/.env may say MCP_ENABLED=true,
		// and CI has no such variable — with the switch off every bearer
		// request answers 401 and the middleware under test is never reached.
		config.mcp.enabled = true;
		forgetTokenFailures();
		mockedVerify.mockReset();
		mockedVerify.mockImplementation(async (raw: string) => (raw === GOOD ? { tokenId: 't-1', userId: 'u-1', scopes: ['emaus:read'] } : null));
	});

	afterEach(() => {
		config.mcp.enabled = wasEnabled;
	});

	it('counts only failures, and only for the last minute', () => {
		const now = Date.now();
		for (let i = 0; i < CEILING - 1; i++) noteTokenFailure('a', now);
		expect(tokenFailures('a', now)).toBe(CEILING - 1);
		expect(addressSpentItsTokens('a', now)).toBe(false);
		noteTokenFailure('a', now);
		expect(addressSpentItsTokens('a', now)).toBe(true);
		// Another address owes nothing.
		expect(tokenFailures('b', now)).toBe(0);
		// A minute on, they are all gone.
		expect(tokenFailures('a', now + 60_001)).toBe(0);
	});

	it('is off where the API limiters are off', () => {
		const { NODE_ENV, SKIP_RATE_LIMIT } = process.env;
		try {
			process.env.NODE_ENV = 'development';
			process.env.SKIP_RATE_LIMIT = 'true';
			for (let i = 0; i < CEILING; i++) noteTokenFailure('a');
			expect(tokenFailures('a')).toBe(0);
			expect(addressSpentItsTokens('a')).toBe(false);
		} finally {
			process.env.NODE_ENV = NODE_ENV;
			process.env.SKIP_RATE_LIMIT = SKIP_RATE_LIMIT;
		}
	});

	it('through the middleware: the ceiling in lookups, then refusals without one', async () => {
		const app = express();
		app.use('/api', bearerAuth);
		app.post('/api/mcp', (_req, res) => {
			res.json({ ok: true });
		});
		const server = await listenForTests(app);
		try {
			// A verified token is never counted: far past the ceiling already.
			for (let i = 0; i < CEILING + 10; i++) {
				expect((await call(server, GOOD)).status).toBe(200);
			}
			for (let i = 0; i < CEILING; i++) {
				expect((await call(server, `emaus_pat_made-up-${i}`)).status).toBe(401);
			}
			const lookups = mockedVerify.mock.calls.length;
			const refused = await call(server, 'emaus_pat_made-up-again');
			expect({ status: refused.status, body: refused.body }).toEqual({
				status: 429,
				body: { message: 'Demasiadas solicitudes. Reduce la velocidad.', error: 'BEARER_RATE_LIMIT_EXCEEDED' },
			});
			// That refusal cost no lookup.
			expect(mockedVerify.mock.calls.length).toBe(lookups);

			// The trade-off, on purpose: past the ceiling the address is not
			// looked up at all, so a GOOD token from it waits too (429), until
			// its failures age out. Bounding the flood is worth a minute of
			// that for whoever shares an address with a flood.
			expect((await call(server, GOOD)).status).toBe(429);
			expect(mockedVerify.mock.calls.length).toBe(lookups);
			forgetTokenFailures();
			expect((await call(server, GOOD)).status).toBe(200);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
