/**
 * The general API limiter (specs/mcp-server R17). Requests that come with an
 * MCP token are counted per user: the tools call the REST from the server
 * itself, all from the loopback address, and keyed by IP they shared one
 * budget — a single user could spend it for everybody.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { createApiLimiter } from '../../middleware/rateLimiting';
import { listenForTests } from '../test-utils/testServer';

const WEB = 3;
const MCP = 5;

const app = express();
// bearerAuth attaches these before the limiter runs in the real app.
app.use((req, _res, next) => {
	const user = req.get('x-mcp-user');
	if (user) {
		(req as any).mcpAuth = { tokenId: 't', scopes: [], rawToken: 'x' };
		(req as any).user = { id: user };
	}
	next();
});
app.use('/api', createApiLimiter(WEB, MCP));
app.get('/api/things', (_req, res) => {
	res.json({ ok: true });
});

let server: http.Server;
const call = (mcpUser?: string) =>
	mcpUser ? request(server).get('/api/things').set('x-mcp-user', mcpUser) : request(server).get('/api/things');

beforeAll(async () => {
	server = await listenForTests(app);
});
afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
});

describe('apiLimiter', () => {
	it('web requests: the ceiling per address', async () => {
		const statuses: number[] = [];
		for (let i = 0; i < WEB + 1; i++) {
			statuses.push((await call()).status);
		}
		expect(statuses.filter((status) => status === 200)).toHaveLength(WEB);
		expect(statuses.filter((status) => status === 429)).toHaveLength(1);
		expect((await call()).body.error).toBe('API_RATE_LIMIT_EXCEEDED');
	});

	it('MCP users over the same address each keep a budget of their own, with room for their tool calls', async () => {
		// The address is over ITS ceiling (the test above): the users are not
		// touched by it.
		for (let i = 0; i < MCP; i++) {
			expect((await call('user-a')).status).toBe(200);
		}
		expect((await call('user-a')).status).toBe(429);
		// Another user from the very same address starts with a clean budget.
		expect((await call('user-b')).status).toBe(200);
	});
});
