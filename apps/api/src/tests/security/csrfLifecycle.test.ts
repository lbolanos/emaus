/**
 * Round 5 (2026-12-14), CSRF middleware on a real router. It replaces
 * csrfRotation.test.ts, which tested a copy of the logic written inside the
 * test — and so never saw that the rotation could not be reached, and asserted
 * that the token was read from the query string.
 *
 *  - Every anonymous request used to mint a token, and with it a session row.
 *  - The rotation after high-value operations compared `req.path` against
 *    `/api/...` prefixes from inside the router mounted at `/api`, so it never
 *    matched and never ran.
 *  - The token was also read from the query string, where it lands in logs.
 *  - A `null` JSON body crashed the validator (500).
 */
import express, { Router } from 'express';
import http from 'http';
import session from 'express-session';
import request from 'supertest';
import { applyCsrfProtectionExcept } from '../../middleware/routeCsrf';
import { csrfMiddleware, ensureCsrfToken } from '../../middleware/csrfAlternative';
import { errorHandler } from '../../middleware/errorHandler';
import { listenForTests } from '../test-utils/testServer';

// Counts the sessions that were actually persisted.
class CountingStore extends session.Store {
	saved = 0;
	private rows = new Map<string, Express.SessionData>();
	override set(sid: string, data: Express.SessionData, done: (err: null) => void) {
		this.saved += 1;
		this.rows.set(sid, data);
		done(null);
	}
	override get(sid: string, done: (err: null, data?: Express.SessionData) => void) {
		done(null, this.rows.get(sid));
	}
	override destroy(sid: string, done: (err: null) => void) {
		this.rows.delete(sid);
		done(null);
	}
}

describe('CSRF middleware on a router mounted at /api (round 5)', () => {
	let server: http.Server;
	let store: CountingStore;

	const token = async (browser: request.SuperTest<TestAgent>) => {
		const res = await browser.get('/api/csrf-token');
		return res.body.csrfToken as string;
	};

	beforeEach(async () => {
		store = new CountingStore();
		const app = express();
		app.use(express.json());
		app.use(
			session({ store, secret: 'round-five-csrf-session-secret', resave: false, saveUninitialized: false }),
		);
		// Same wiring as index.ts.
		app.use(csrfMiddleware.generateToken);
		app.get('/api/csrf-token', (req, res) => {
			const csrfToken = ensureCsrfToken(req);
			res.setHeader('X-CSRF-Token', csrfToken);
			res.json({ csrfToken });
		});
		const router = Router();
		applyCsrfProtectionExcept(router, ['/public-form']);
		router.get('/things', (_req, res) => res.json({ ok: true }));
		router.post('/public-form', (_req, res) => res.status(201).json({ ok: true }));
		router.post('/things', (_req, res) => res.json({ ok: true }));
		router.post('/retreat-roles/assign', (_req, res) => res.json({ ok: true }));
		app.use('/api', router);
		app.use(errorHandler);
		server = await listenForTests(app);
	});

	afterEach(async () => {
		await new Promise((done) => server.close(done));
	});

	it('an anonymous read leaves no session behind', async () => {
		const res = await request.agent(server).get('/api/things');

		expect(res.status).toBe(200);
		expect(res.headers['set-cookie']).toBeUndefined();
		expect(store.saved).toBe(0);
	});

	it('a public form (exempt from CSRF) leaves no session behind either', async () => {
		const res = await request.agent(server).post('/api/public-form').send({});

		expect(res.status).toBe(201);
		expect(res.headers['set-cookie']).toBeUndefined();
		expect(store.saved).toBe(0);
	});

	it('asking for the token is what opens the session', async () => {
		const res = await request.agent(server).get('/api/csrf-token');

		expect(res.body.csrfToken).toMatch(/^[0-9a-f]{64}$/);
		expect(res.headers['x-csrf-token']).toBe(res.body.csrfToken);
		expect(store.saved).toBe(1);
		expect(res.headers['set-cookie']).toBeDefined();
	});

	it('reads the token from the header or the body, never from the query string', async () => {
		const browser = request.agent(server);
		const csrfToken = await token(browser);

		const byQuery = await browser.post('/api/things').query({ _csrf: csrfToken }).send({});
		expect(byQuery.status).toBe(403);
		expect(byQuery.body.error).toBe('CSRF_TOKEN_REQUIRED');

		const byHeader = await browser.post('/api/things').set('X-CSRF-Token', csrfToken).send({});
		expect(byHeader.status).toBe(200);

		const byBody = await browser.post('/api/things').send({ _csrf: csrfToken });
		expect(byBody.status).toBe(200);
	});

	it('a token of another length is refused, not crashed on', async () => {
		const browser = request.agent(server);
		await token(browser);

		// A timing-safe comparison throws on buffers of different lengths.
		const short = await browser.post('/api/things').set('X-CSRF-Token', 'abc').send({});
		expect(short.status).toBe(403);
		expect(short.body.error).toBe('CSRF_TOKEN_INVALID');

		const empty = await browser.post('/api/things').set('X-CSRF-Token', '').send({});
		expect(empty.status).toBe(403);
	});

	it('refuses the token of another session', async () => {
		const alice = request.agent(server);
		const mallory = request.agent(server);
		const aliceToken = await token(alice);
		await token(mallory);

		const res = await mallory.post('/api/things').set('X-CSRF-Token', aliceToken).send({});

		expect(res.status).toBe(403);
		expect(res.body.error).toBe('CSRF_TOKEN_INVALID');
	});

	it('a write from a session that never asked for a token is refused', async () => {
		const res = await request.agent(server).post('/api/things').set('X-CSRF-Token', 'a'.repeat(64)).send({});

		expect(res.status).toBe(403);
		expect(res.body.error).toBe('CSRF_TOKEN_INVALID');
	});

	it('rotates the token after a high-value operation', async () => {
		const browser = request.agent(server);
		const before = await token(browser);

		const res = await browser.post('/api/retreat-roles/assign').set('X-CSRF-Token', before).send({});

		expect(res.status).toBe(200);
		const after = res.headers['x-csrf-token-new'] as string;
		expect(after).toMatch(/^[0-9a-f]{64}$/);
		expect(after).not.toBe(before);

		const withOld = await browser.post('/api/things').set('X-CSRF-Token', before).send({});
		expect(withOld.status).toBe(403);
		const withNew = await browser.post('/api/things').set('X-CSRF-Token', after).send({});
		expect(withNew.status).toBe(200);
	});

	it('an ordinary write keeps the token', async () => {
		const browser = request.agent(server);
		const csrfToken = await token(browser);

		const first = await browser.post('/api/things').set('X-CSRF-Token', csrfToken).send({});
		const second = await browser.post('/api/things').set('X-CSRF-Token', csrfToken).send({});

		expect(first.headers['x-csrf-token-new']).toBeUndefined();
		expect(second.status).toBe(200);
	});

	it('a JSON body that is not an object answers 400, not 500', async () => {
		// body-parser only accepts objects and arrays at the top level.
		const res = await request(server)
			.post('/api/things')
			.type('application/json')
			.send('null');

		expect(res.status).toBe(400);
	});

	it('a body that is not JSON answers 400', async () => {
		const browser = request.agent(server);
		const csrfToken = await token(browser);

		const res = await browser
			.post('/api/things')
			.set('X-CSRF-Token', csrfToken)
			.type('application/json')
			.send('{"broken": ');

		expect(res.status).toBe(400);
		expect(res.body.message).toBe('El cuerpo de la petición no es JSON válido');
	});
});
