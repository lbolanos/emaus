/**
 * Round 5 (2026-12-14): the Google sign-in had no `state`. Without it a
 * victim's browser can be walked through the attacker's own sign-in (login
 * CSRF), and nothing tied the callback to the browser that started the flow.
 *
 * State and the PKCE verifier travel in a dedicated cookie: the session cookie
 * is SameSite=Strict and the browser withholds it on Google's redirect back.
 *
 * The real router, passport, strategy and state store; only the token exchange
 * and the profile lookup at Google are replaced.
 */
import express from 'express';
import http from 'http';
import crypto from 'node:crypto';
import session from 'express-session';
import request from 'supertest';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { listenForTests } from '../test-utils/testServer';
import { User } from '@/entities/user.entity';

const PROFILE = {
	provider: 'google',
	id: 'round-five-google-id',
	displayName: 'Round Five Google User',
	emails: [{ value: 'r5-google-user@example.com', verified: true }],
	_json: {},
	_raw: '{}',
};

type Auth = typeof import('@/services/authService');

const freshApp = async () => {
	let auth!: Auth;
	let routes!: { default: express.Router };
	const previous = {
		id: process.env.GOOGLE_CLIENT_ID,
		secret: process.env.GOOGLE_CLIENT_SECRET,
	};
	process.env.GOOGLE_CLIENT_ID = 'round-five-oauth-client-id';
	process.env.GOOGLE_CLIENT_SECRET = 'round-five-oauth-client-value';
	try {
		jest.isolateModules(() => {
			auth = require('@/services/authService');
			routes = require('@/routes/authRoutes');
		});
	} finally {
		process.env.GOOGLE_CLIENT_ID = previous.id;
		process.env.GOOGLE_CLIENT_SECRET = previous.secret;
	}

	auth.configurePassportStrategies(auth.passport, TestDataFactory['testDataSource']);
	const strategy = auth.passport._strategy('google') as any;
	const exchanges: Array<{ code: string; params: Record<string, unknown> }> = [];
	strategy._oauth2.getOAuthAccessToken = (code: string, params: Record<string, unknown>, done: Function) => {
		exchanges.push({ code, params });
		done(null, 'round-five-access-token', undefined, {});
	};
	strategy.userProfile = (_token: string, done: Function) => done(null, PROFILE);

	const app = express();
	app.use(
		session({
			secret: 'round-five-session-secret',
			resave: false,
			saveUninitialized: false,
			cookie: { secure: false },
		}),
	);
	app.use(auth.passport.initialize());
	app.use(auth.passport.session());
	app.use('/api/auth', routes.default);
	return { server: await listenForTests(app), exchanges };
};

const STATE_COOKIE = 'emaus.oauth_state=';

const cookieValue = (setCookies: string[] = [], prefix: string) => {
	const line = setCookies.find((cookie) => cookie.startsWith(prefix));
	if (!line) return undefined;
	return decodeURIComponent(line.slice(prefix.length, line.indexOf(';')));
};

const verifierOf = (stateCookie: string) => {
	const payload = stateCookie.slice(0, stateCookie.lastIndexOf('.'));
	return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).code_verifier as string;
};

describe('Google sign-in carries state and PKCE bound to the browser (round 5)', () => {
	let server: http.Server;
	let exchanges: Array<{ code: string; params: Record<string, unknown> }>;

	const startFlow = async (browser: request.SuperTest<TestAgent>) => {
		const res = await browser.get('/api/auth/google').redirects(0);
		const location = new URL(res.headers.location as string);
		const setCookies = (res.headers['set-cookie'] as string[]) ?? [];
		const stateCookie = cookieValue(setCookies, STATE_COOKIE);
		return { res, location, setCookies, stateCookie };
	};

	const callback = (browser: request.SuperTest<TestAgent>, state: string) =>
		browser.get('/api/auth/google/callback').query({ code: 'round-five-code', state }).redirects(0);

	beforeAll(async () => {
		await setupTestDatabase();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		({ server, exchanges } = await freshApp());
	});

	afterEach(async () => {
		await new Promise((done) => server.close(done));
	});

	it('starts the flow with a state, a PKCE challenge and a dedicated Lax cookie', async () => {
		const browser = request.agent(server);
		const { location, setCookies, stateCookie } = await startFlow(browser);

		expect(location.origin).toBe('https://accounts.google.com');
		expect(location.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{20,}$/);
		expect(location.searchParams.get('code_challenge_method')).toBe('S256');
		// The challenge is the SHA-256 of the verifier that stays in the cookie.
		const challenge = crypto
			.createHash('sha256')
			.update(verifierOf(stateCookie!))
			.digest('base64url');
		expect(location.searchParams.get('code_challenge')).toBe(challenge);

		const line = setCookies.find((cookie) => cookie.startsWith(STATE_COOKIE))!;
		expect(line).toMatch(/;\s*Path=\/api\/auth\/google/);
		expect(line).toMatch(/;\s*HttpOnly/);
		expect(line).toMatch(/;\s*SameSite=Lax/i);
		// The verifier itself never appears in the URL the browser is sent to.
		expect(location.toString()).not.toContain(verifierOf(stateCookie!));
	});

	it('completes the sign-in with that cookie and sends the verifier in the exchange', async () => {
		const browser = request.agent(server);
		const { location, stateCookie } = await startFlow(browser);
		const state = location.searchParams.get('state')!;

		const res = await callback(browser, state);

		expect(res.status).toBe(302);
		expect(res.headers.location).toMatch(/\/app$/);
		expect(exchanges).toHaveLength(1);
		expect(exchanges[0].params.code_verifier).toBe(verifierOf(stateCookie!));
		const user = await TestDataFactory.getDataSource().getRepository(User).findOneBy({
			email: PROFILE.emails[0].value,
		});
		expect(user).toMatchObject({ googleId: PROFILE.id, emailVerified: true });
	});

	it('refuses the callback in a browser that did not start the flow', async () => {
		const attacker = request.agent(server);
		const { location } = await startFlow(attacker);
		const victim = request.agent(server);

		const res = await callback(victim, location.searchParams.get('state')!);

		expect(res.status).toBe(302);
		expect(res.headers.location).toBe('/login');
		expect(exchanges).toHaveLength(0);
	});

	it('refuses a state cookie that was altered', async () => {
		const browser = request.agent(server);
		const { location, stateCookie } = await startFlow(browser);
		// A forgery that keeps everything the parser checks — a valid JSON body,
		// the same handle, a later expiry — with the original signature attached.
		// Only the signature can tell it apart.
		const dot = stateCookie!.lastIndexOf('.');
		const payload = stateCookie!.slice(0, dot);
		const signature = stateCookie!.slice(dot + 1);
		const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
		data.exp += 365 * 24 * 60 * 60 * 1000;
		const forged = `${Buffer.from(JSON.stringify(data), 'utf8').toString('base64url')}.${signature}`;

		const res = await request(server)
			.get('/api/auth/google/callback')
			.query({ code: 'round-five-code', state: location.searchParams.get('state')! })
			.set('Cookie', `${STATE_COOKIE}${encodeURIComponent(forged)}`)
			.redirects(0);

		expect(res.headers.location).toBe('/login');
		expect(exchanges).toHaveLength(0);
	});

	it('refuses a state in the URL other than the one in the cookie', async () => {
		const browser = request.agent(server);
		const { location } = await startFlow(browser);

		const res = await callback(browser, `${location.searchParams.get('state')}0`);

		expect(res.headers.location).toBe('/login');
		expect(exchanges).toHaveLength(0);
	});

	it('is single use: a replayed callback is refused', async () => {
		const browser = request.agent(server);
		const { location } = await startFlow(browser);
		const state = location.searchParams.get('state')!;
		expect((await callback(browser, state)).headers.location).toMatch(/\/app$/);

		const replay = await callback(browser, state);

		expect(replay.headers.location).toBe('/login');
		expect(exchanges).toHaveLength(1);
	});

	it('refuses a flow that sat for too long', async () => {
		const browser = request.agent(server);
		const { location } = await startFlow(browser);
		const realNow = Date.now.bind(Date);
		const clock = jest.spyOn(Date, 'now').mockReturnValue(realNow() + 11 * 60 * 1000);
		try {
			const res = await callback(browser, location.searchParams.get('state')!);
			expect(res.headers.location).toBe('/login');
		} finally {
			clock.mockRestore();
		}
		expect(exchanges).toHaveLength(0);
	});
});
