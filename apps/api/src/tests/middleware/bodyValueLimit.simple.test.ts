import fs from 'fs';
import path from 'path';
import express from 'express';
import http from 'http';
import request from 'supertest';
import { z } from 'zod';
import { errorHandler } from '@/middleware/errorHandler';
import { bodyValueLimit, exceedsValueLimit, MAX_BODY_VALUES } from '@/middleware/bodyValueLimit';
import { MAX_REPORTED_ERRORS, validateRequest } from '@/middleware/validateRequest';
import { listenForTests } from '../test-utils/testServer';

const items = (n: number) => Array.from({ length: n }, () => 1);

describe('exceedsValueLimit', () => {
	it('counts list items and object properties at any depth', () => {
		// a, b, two items, c, d = 6 values
		const body = { a: 1, b: [1, { c: { d: 1 } }] };
		expect(exceedsValueLimit(body, 6)).toBe(false);
		expect(exceedsValueLimit(body, 5)).toBe(true);
	});

	it('adds up many small lists, not only one long list', () => {
		const body = Array.from({ length: 100 }, () => items(200));
		expect(exceedsValueLimit(body)).toBe(true);
	});

	it('counts the properties of one wide object', () => {
		const wide = Object.fromEntries(items(MAX_BODY_VALUES + 1).map((v, i) => [`k${i}`, v]));
		expect(exceedsValueLimit(wide)).toBe(true);
	});

	it('does not count the length of a string (images travel as base64)', () => {
		expect(exceedsValueLimit({ image: 'x'.repeat(3_000_000) })).toBe(false);
	});

	it('survives a deeply nested body', () => {
		const depth = MAX_BODY_VALUES - 1;
		const nested = JSON.parse('['.repeat(depth) + ']'.repeat(depth));
		expect(exceedsValueLimit(nested)).toBe(false);
	});

	it.each([undefined, null, '', 'text', 0, {}, []])('accepts %p', (body) => {
		expect(exceedsValueLimit(body)).toBe(false);
	});

	it('leaves room for the largest legitimate request, a participant import batch', () => {
		const row = Object.fromEntries(items(71).map((_, i) => [`column${i}`, 'value']));
		const batch = { participants: Array.from({ length: 50 }, () => ({ ...row })) };
		expect(exceedsValueLimit(batch, MAX_BODY_VALUES / 2)).toBe(false);
	});
});

describe('an oversized body over HTTP', () => {
	let server: http.Server;
	const handler = jest.fn((_req: express.Request, res: express.Response) => res.json({ ok: true }));
	const validated = jest.fn();

	beforeAll(async () => {
		const schema = z.object({
			body: z.object({ list: z.array(z.string()).max(10) }).superRefine(() => validated()),
		});
		const app = express();
		app.use(express.json({ limit: '5mb' }));
		app.use(bodyValueLimit);
		app.post('/list', validateRequest(schema), handler);
		const unbounded = z.object({ body: z.object({ list: z.array(z.string()) }) });
		app.post('/unbounded', validateRequest(unbounded), handler);
		app.use(errorHandler);
		server = await listenForTests(app);
	});
	afterAll(() => new Promise((resolve) => server.close(resolve)));
	beforeEach(() => {
		jest.clearAllMocks();
		jest.spyOn(console, 'warn').mockImplementation(() => undefined);
	});

	it('answers 413 without validating it', async () => {
		const res = await request(server).post('/list').send({ list: items(MAX_BODY_VALUES + 1) });
		expect(res.status).toBe(413);
		expect(res.text.length).toBeLessThan(200);
		expect(handler).not.toHaveBeenCalled();
	});

	it('reports a bounded number of errors for an invalid body below the limit', async () => {
		const list = items(MAX_BODY_VALUES - 1);
		const res = await request(server).post('/unbounded').send({ list });
		expect(res.status).toBe(400);
		expect(res.body.errors).toHaveLength(MAX_REPORTED_ERRORS);
	});

	// GHSA-mrhx-c7xc-m3w5: zod 3 validated every item of a list that was already too long.
	it('stops at the size of a list that is over its own limit', async () => {
		const list = items(MAX_BODY_VALUES - 1);
		const res = await request(server).post('/list').send({ list });
		expect(res.status).toBe(400);
		expect(res.body.errors).toEqual([expect.objectContaining({ code: 'too_big', path: ['body', 'list'] })]);
	});

	it('still accepts a valid body', async () => {
		const res = await request(server).post('/list').send({ list: ['a', 'b'] });
		expect(res.status).toBe(200);
		expect(validated).toHaveBeenCalled();
	});
});

describe('wiring in the API', () => {
	it('runs after every global JSON parser and before the session and the routes', () => {
		const source = fs.readFileSync(path.resolve(process.cwd(), 'src/index.ts'), 'utf8');
		const guard = source.indexOf('app.use(bodyValueLimit)');
		expect(guard).toBeGreaterThan(source.lastIndexOf('express.json('));
		expect(guard).toBeLessThan(source.indexOf('app.use(skipForBearer(sessionMiddleware))'));
		expect(guard).toBeLessThan(source.indexOf("app.use('/api', mainRouter)"));
	});
});
