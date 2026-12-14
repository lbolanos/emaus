/**
 * Round 5 (2026-12-14): two routes had no limiter of their own — the public
 * request to join a community (an unauthenticated write, and its 409 "already a
 * member" works as a membership oracle) and text-to-speech (every call renders
 * audio through an outside service). The real limiters on throwaway apps.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { listenForTests } from '../test-utils/testServer';

type Limiters = typeof import('../../middleware/rateLimiting');

const freshLimiters = (): Limiters => {
	let mod: Limiters | undefined;
	jest.isolateModules(() => {
		mod = require('../../middleware/rateLimiting');
	});
	return mod as Limiters;
};

describe('limiters of the public join request and of text-to-speech (round 5)', () => {
	let server: http.Server;

	const serve = async (limiter: keyof Limiters, path: string, prepare: (req: express.Request) => void) => {
		const app = express();
		app.use(express.json());
		app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
			prepare(req);
			next();
		});
		app.post(path, (freshLimiters()[limiter] as any), (_req, res) => res.status(201).end());
		server = await listenForTests(app);
	};

	afterEach(async () => {
		await new Promise((done) => server.close(done));
	});

	it('closes the public join request after ten tries from one address in an hour', async () => {
		await serve('publicJoinLimiter', '/api/communities/c1/join-public', () => undefined);

		for (let i = 0; i < 10; i += 1) {
			expect((await request(server).post('/api/communities/c1/join-public').send({})).status).toBe(201);
		}
		expect((await request(server).post('/api/communities/c1/join-public').send({})).status).toBe(429);
	});

	it('counts text-to-speech per signed-in user, not per address', async () => {
		await serve('ttsLimiter', '/api/tts/speak', (req) => {
			req.user = { id: (req.body as { user: string }).user };
		});
		const speak = (user: string) =>
			request(server).post('/api/tts/speak').send({ user, text: 'hola' });

		for (let i = 0; i < 30; i += 1) {
			expect((await speak('alice')).status).toBe(201);
		}
		expect((await speak('alice')).status).toBe(429);
		// Another account on the same address keeps its own budget.
		expect((await speak('bob')).status).toBe(201);
	});
});
