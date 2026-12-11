/**
 * One listener per suite for supertest, below the ephemeral port range.
 *
 * `request(app)` from supertest opens a new ephemeral listener for EVERY
 * request. On macOS the ephemeral allocator can hand out a port that another
 * process on the machine is already listening on — seen 2026-12-11: a
 * supertest request was answered by an unrelated application's loopback
 * server — and the suite then fails at random with a 404, a 400, a 501 or a
 * connection reset that nothing under test produced. One listener per suite,
 * outside that range, removes both the churn and the collision.
 *
 *   server = await listenForTests(app);          // once (beforeAll / beforeEach)
 *   const res = await request(server).get(...);  // supertest reuses it
 *   await new Promise((done) => server.close(done)); // when the suite ends
 *
 * Rebuilds `app` per test? Keep the server and swap what it serves, or
 * restart it per test — never go back to `request(app)` inside a loop.
 */
import type { Express } from 'express';
import http from 'http';

export function listenForTests(app: Express): Promise<http.Server> {
	// Spread parallel jest workers over 25000-28998; retry upwards on EADDRINUSE.
	const firstPort = 25000 + (process.pid % 2000) * 2;
	return new Promise((resolve, reject) => {
		const attempt = (offset: number) => {
			const server = app.listen(firstPort + offset, '127.0.0.1');
			server.once('error', (error: NodeJS.ErrnoException) => {
				if (error.code === 'EADDRINUSE' && offset < 40) return attempt(offset + 1);
				reject(error);
			});
			server.once('listening', () => resolve(server));
		};
		attempt(0);
	});
}
