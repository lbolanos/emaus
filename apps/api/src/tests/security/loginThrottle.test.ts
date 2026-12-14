/**
 * Round 5 (2026-12-14): the login limiter was keyed by the raw email string,
 * while the strategy looks the account up lower-cased and trimmed — every
 * casing or spacing variant of one email got its own budget. And it was the
 * only limiter on the route, so guessing one password across thousands of
 * accounts was bounded only by the global API limiter.
 *
 * The real limiters on a throwaway app whose handler answers 401 for a wrong
 * password and 200 for the right one.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { listenForTests } from '../test-utils/testServer';

type Limiters = typeof import('../../middleware/rateLimiting');

// The limiter store is in-memory and lives with the module: a fresh copy per
// test keeps the counts from leaking between cases.
const freshLimiters = (): Limiters => {
	let mod: Limiters | undefined;
	jest.isolateModules(() => {
		mod = require('../../middleware/rateLimiting');
	});
	return mod as Limiters;
};

const RIGHT_PASSWORD = 'a long and correct password';

describe('login throttling (round 5)', () => {
	let server: http.Server;

	const attempt = (email: string, password = 'a wrong password') =>
		request(server).post('/login').send({ email, password });

	beforeEach(async () => {
		const limiters = freshLimiters();
		const app = express();
		app.use(express.json());
		app.post(
			'/login',
			limiters.loginIpLimiter,
			limiters.loginLimiter,
			(req: express.Request, res: express.Response) =>
				res.status(req.body.password === RIGHT_PASSWORD ? 200 : 401).end(),
		);
		server = await listenForTests(app);
	});

	afterEach(async () => {
		await new Promise((done) => server.close(done));
	});

	it('gives one account ten tries per window, however its email is spelled', async () => {
		const spellings = [
			'Walker@Example.com',
			' walker@example.com ',
			'WALKER@EXAMPLE.COM',
			'walker@Example.com',
			'Walker@example.COM',
		];
		for (let i = 0; i < 10; i += 1) {
			expect((await attempt(spellings[i % spellings.length])).status).toBe(401);
		}
		// The eleventh attempt, under yet another spelling, is the one that used
		// to be evaluated: the strategy would have checked the password.
		expect((await attempt('wAlKeR@example.com')).status).toBe(429);
	});

	it('keeps the budget per account: another account from the same address is still evaluated', async () => {
		for (let i = 0; i < 10; i += 1) {
			expect((await attempt('walker@example.com')).status).toBe(401);
		}
		expect((await attempt('walker@example.com')).status).toBe(429);
		expect((await attempt('server@example.com')).status).toBe(401);
	});

	it('does not spend the address budget on successful sign-ins', async () => {
		for (let i = 0; i < 40; i += 1) {
			expect((await attempt(`server${i}@example.com`, RIGHT_PASSWORD)).status).toBe(200);
		}
		// A wrong password still gets its full ten tries afterwards.
		for (let i = 0; i < 10; i += 1) {
			expect((await attempt('walker@example.com')).status).toBe(401);
		}
	});

	it('closes the window after fifty failures from one address, across any accounts', async () => {
		for (let i = 0; i < 50; i += 1) {
			expect((await attempt(`account${i}@example.com`)).status).toBe(401);
		}
		// Password spraying: account 51 is a new one, with a fresh per-account budget.
		expect((await attempt('account50@example.com')).status).toBe(429);
	});
});
