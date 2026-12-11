/**
 * MCP transport limit (specs/mcp-server R17): 60 tool calls per user a
 * minute. Every bearer request arrives from the loopback address, so the
 * limit is keyed on the authenticated user.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { mcpLimiter } from '../../middleware/rateLimiting';
import { listenForTests } from '../test-utils/testServer';

const LIMIT = 60;

// bearerAuth attaches req.user before the limiter runs in the real app.
const app = express();
app.use((req, _res, next) => {
	(req as any).user = { id: req.get('x-user') };
	next();
});
app.post('/api/mcp', mcpLimiter, (_req, res) => {
	res.json({ ok: true });
});

let server: http.Server;
const call = (user: string) => request(server).post('/api/mcp').set('x-user', user);

// One listener for the suite: `request(app)` opens a listener per request on
// an ephemeral port, where another process's loopback server can answer
// instead (see test-utils/testServer.ts).
beforeAll(async () => {
	server = await listenForTests(app);
});
afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
});

describe('mcpLimiter (R17)', () => {
	it('lets a user make 60 calls and answers the next one with 429', async () => {
		const statuses: number[] = [];
		for (let i = 0; i < LIMIT + 1; i++) {
			statuses.push((await call('u-limit')).status);
		}
		expect(statuses.filter((status) => status === 200)).toHaveLength(LIMIT);
		const refused = statuses.filter((status) => status === 429);
		expect(refused).toHaveLength(1);
		expect((await call('u-limit')).body).toEqual({
			message: 'Demasiadas llamadas al MCP. Espera un momento.',
			error: 'MCP_RATE_LIMIT_EXCEEDED',
		});
	});

	it('counts per user, not per address', async () => {
		for (let i = 0; i < LIMIT; i++) {
			expect((await call('u-shared-address')).status).toBe(200);
		}
		expect((await call('u-shared-address')).status).toBe(429);
		// Another user from the very same address starts with a clean budget.
		expect((await call('u-other')).status).toBe(200);
	});
});
