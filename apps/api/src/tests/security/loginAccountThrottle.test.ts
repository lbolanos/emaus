/**
 * Round 5 (M1): the login limiters counted per address and per address +
 * account, so guesses at ONE account spread over many addresses met no ceiling.
 * The route now also counts failures per account from any address.
 *
 * The real auth router, mounted as production mounts it (`trust proxy` 1, so
 * the address is the last `X-Forwarded-For` hop nginx appends), with the
 * controllers replaced by a handler that answers 401 for a wrong password and
 * 200 for the right one. Mounting the router, not the limiters by hand, is what
 * makes this fail if the limiter is dropped from the route.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { listenForTests } from '../test-utils/testServer';

const RIGHT_PASSWORD = 'a long and correct password';

jest.mock('../../services/authService', () => ({
	passport: { authenticate: () => (_req: unknown, _res: unknown, next: () => void) => next() },
}));
jest.mock('../../middleware/authentication', () => ({
	isAuthenticated: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../controllers/authController', () => {
	const ok = (_req: any, res: any) => res.status(200).end();
	return {
		googleCallback: ok,
		getAuthStatus: ok,
		logout: ok,
		register: ok,
		// As the real handler: 400 when reCAPTCHA fails (before any password check),
		// 401 for a refused password.
		login: (req: any, res: any) =>
			req.body.recaptchaToken === 'junk'
				? res.status(400).end()
				: res.status(req.body.password === RIGHT_PASSWORD ? 200 : 401).end(),
		requestPasswordReset: ok,
		resetPassword: ok,
		changePassword: ok,
		verifyEmail: ok,
		resendVerification: ok,
	};
});

describe('login: failures per account from any address (round 5, M1)', () => {
	let server: http.Server;
	let address = 0;

	// Every attempt from a fresh address: only a per-account count can stop them.
	const attempt = (email: string, password = 'a wrong password', from = `10.0.${++address >> 8}.${address & 255}`) =>
		request(server).post('/api/auth/login').set('X-Forwarded-For', from).send({ email, password });

	beforeEach(async () => {
		let router: express.Router | undefined;
		// The limiter stores live with the module: a fresh copy per test.
		jest.isolateModules(() => {
			router = require('../../routes/authRoutes').default;
		});
		const app = express();
		app.set('trust proxy', 1);
		app.use(express.json());
		app.use('/api/auth', router as express.Router);
		server = await listenForTests(app);
	});

	afterEach(async () => {
		await new Promise((done) => server.close(done));
	});

	it('stops the 21st failure at one account even when each comes from another address', async () => {
		for (let i = 0; i < 20; i += 1) {
			expect((await attempt('walker@example.com')).status).toBe(401);
		}
		const blocked = await attempt('walker@example.com');
		expect(blocked.status).toBe(429);
		expect(blocked.body.error).toBe('LOGIN_RATE_LIMIT_EXCEEDED');
	});

	it('counts the account however its email is spelled', async () => {
		const spellings = ['Walker@Example.com', ' walker@example.com ', 'WALKER@EXAMPLE.COM', 'walker@example.com'];
		for (let i = 0; i < 20; i += 1) {
			expect((await attempt(spellings[i % spellings.length])).status).toBe(401);
		}
		expect((await attempt('wAlKeR@example.com')).status).toBe(429);
	});

	it('leaves other accounts alone', async () => {
		for (let i = 0; i < 20; i += 1) {
			await attempt('walker@example.com');
		}
		expect((await attempt('walker@example.com')).status).toBe(429);
		expect((await attempt('server@example.com')).status).toBe(401);
		expect((await attempt('server@example.com', RIGHT_PASSWORD)).status).toBe(200);
	});

	it('does not count successful sign-ins against the account', async () => {
		for (let i = 0; i < 30; i += 1) {
			expect((await attempt('walker@example.com', RIGHT_PASSWORD)).status).toBe(200);
		}
		expect((await attempt('walker@example.com')).status).toBe(401);
	});

	it('does not count failed reCAPTCHA checks: junk tokens cannot lock someone else out', async () => {
		for (let i = 0; i < 25; i += 1) {
			const res = await request(server)
				.post('/api/auth/login')
				.set('X-Forwarded-For', `10.9.${i >> 8}.${i & 255}`)
				.send({ email: 'leader@example.com', password: 'whatever', recaptchaToken: 'junk' });
			expect(res.status).toBe(400);
		}
		expect((await attempt('leader@example.com', RIGHT_PASSWORD)).status).toBe(200);
		expect((await attempt('leader@example.com')).status).toBe(401);
	});
});
