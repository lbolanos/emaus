/**
 * Round 5 (2026-12-14): after a high-value operation the API rotates the CSRF
 * token and returns the new one in `X-CSRF-Token-New`. The interceptor has to
 * adopt it into the cache the request interceptor reads — storing it anywhere
 * else left the next write rejected once.
 *
 * The real interceptors, driven by hand through the handlers they register.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('axios', () => ({
	default: {
		defaults: { baseURL: '', withCredentials: false },
		get: mocks.get,
		interceptors: {
			request: { use: vi.fn() },
			response: { use: vi.fn() },
		},
	},
}));

vi.mock('@/config/runtimeConfig', () => ({
	getApiUrl: () => 'http://localhost:3001/api',
}));

const TOKEN_FROM_SERVER = 'a'.repeat(64);
const ROTATED = 'b'.repeat(64);

describe('csrf — the rotated token is adopted (round 5)', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		mocks.get.mockResolvedValue({
			headers: { 'x-csrf-token': TOKEN_FROM_SERVER },
			data: { csrfToken: TOKEN_FROM_SERVER },
		});
	});

	it('sends the token the server just rotated on the very next write', async () => {
		const { setupCsrfInterceptor } = await import('@/utils/csrf');
		const instance = { interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } };
		setupCsrfInterceptor(instance);
		const [onRequest] = instance.interceptors.request.use.mock.calls[0];
		const [onFulfilled] = instance.interceptors.response.use.mock.calls[0];

		const first = await onRequest({ method: 'post', url: '/retreat-roles/assign', headers: {} });
		expect(first.headers['X-CSRF-Token']).toBe(TOKEN_FROM_SERVER);

		// The high-value operation answers with the rotated token.
		onFulfilled({ status: 200, headers: { 'x-csrf-token-new': ROTATED }, data: {} });

		const next = await onRequest({ method: 'put', url: '/social/profile', headers: {} });
		expect(next.headers['X-CSRF-Token']).toBe(ROTATED);
	});

	it('adopts it from a high-value operation whose own handler rejected it', async () => {
		const { setupCsrfInterceptor } = await import('@/utils/csrf');
		const instance = { interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } };
		setupCsrfInterceptor(instance);
		const [onRequest] = instance.interceptors.request.use.mock.calls[0];
		const [, onRejected] = instance.interceptors.response.use.mock.calls[0];

		await onRequest({ method: 'post', url: '/retreat-roles/assign', headers: {} });
		// A 400 of the route itself (validation): not a CSRF error, so it is passed through.
		const failure = { response: { status: 400, headers: { 'x-csrf-token-new': ROTATED }, data: { message: 'bad' } } };
		const outcome = onRejected(failure);
		expect(outcome).toBeInstanceOf(Promise);
		await expect(outcome).rejects.toBe(failure);
		expect(mocks.get).toHaveBeenCalledTimes(1);

		const next = await onRequest({ method: 'put', url: '/social/profile', headers: {} });
		expect(next.headers['X-CSRF-Token']).toBe(ROTATED);
	});

	it('keeps the current token when the response carries no rotated one', async () => {
		const { setupCsrfInterceptor } = await import('@/utils/csrf');
		const instance = { interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } };
		setupCsrfInterceptor(instance);
		const [onRequest] = instance.interceptors.request.use.mock.calls[0];
		const [onFulfilled] = instance.interceptors.response.use.mock.calls[0];

		await onRequest({ method: 'post', url: '/things', headers: {} });
		onFulfilled({ status: 200, headers: { 'x-csrf-token': TOKEN_FROM_SERVER }, data: {} });

		const next = await onRequest({ method: 'post', url: '/things', headers: {} });
		expect(next.headers['X-CSRF-Token']).toBe(TOKEN_FROM_SERVER);
		// The rotated token was never fetched again: no extra round trip.
		expect(mocks.get).toHaveBeenCalledTimes(1);
	});

	it('a write queued for the offline sync still goes out without a token', async () => {
		const { setupCsrfInterceptor } = await import('@/utils/csrf');
		const instance = { interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } };
		setupCsrfInterceptor(instance);
		const [onRequest] = instance.interceptors.request.use.mock.calls[0];

		const queued = await onRequest({ method: 'post', url: '/things', headers: {}, offlineQueued: true });

		expect(queued.headers['X-CSRF-Token']).toBeUndefined();
	});
});
