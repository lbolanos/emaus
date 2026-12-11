/**
 * MCP transport limit (specs/mcp-server R17): 60 tool calls per user a
 * minute. Every bearer request arrives from the loopback address, so the
 * limit is keyed on the authenticated user.
 */
import express from 'express';
import request from 'supertest';
import { mcpLimiter } from '../../middleware/rateLimiting';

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

const burst = (user: string, count: number) =>
	Promise.all(Array.from({ length: count }, () => request(app).post('/api/mcp').set('x-user', user)));

describe('mcpLimiter (R17)', () => {
	it('lets a user make 60 calls and answers the next one with 429', async () => {
		const results = await burst('u-limit', LIMIT + 1);
		expect(results.filter((res) => res.status === 200)).toHaveLength(LIMIT);
		const refused = results.filter((res) => res.status === 429);
		expect(refused).toHaveLength(1);
		expect(refused[0].body).toEqual({
			message: 'Demasiadas llamadas al MCP. Espera un momento.',
			error: 'MCP_RATE_LIMIT_EXCEEDED',
		});
	});

	it('counts per user, not per address', async () => {
		await burst('u-shared-address', LIMIT);
		expect((await request(app).post('/api/mcp').set('x-user', 'u-shared-address')).status).toBe(429);
		// Another user from the very same address starts with a clean budget.
		expect((await request(app).post('/api/mcp').set('x-user', 'u-other')).status).toBe(200);
	});
});
