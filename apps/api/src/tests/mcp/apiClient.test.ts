/**
 * The loopback client of the MCP tools (plan §4.3): the exact request it
 * makes, and the path guard that keeps a tool on its own route. `fetch` is
 * replaced; the REST side is exercised in harness.setup.test.ts.
 */
import { createApiClient } from '../../mcp/apiClient';
import { LOOPBACK_HEADER, isLoopbackProof } from '../../mcp/loopback';

const fetchMock = jest.fn();
const answer = (status: number, body: unknown) => {
	const text = typeof body === 'string' ? body : JSON.stringify(body);
	return { ok: status < 400, status, text: async () => text };
};

beforeEach(() => {
	fetchMock.mockReset();
	(global as any).fetch = fetchMock;
});

describe('apiClient', () => {
	it('sends the caller token and a proof bound to the exact request', async () => {
		fetchMock.mockResolvedValue(answer(200, []));
		await createApiClient('emaus_pat_unit').get('/participants', { retreatId: 'r 1', includePayments: 'true', skipped: undefined });

		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const parsed = new URL(url);
		expect(`${parsed.pathname}${parsed.search}`).toBe('/api/participants?retreatId=r+1&includePayments=true');
		expect(init.headers).toMatchObject({ Authorization: 'Bearer emaus_pat_unit', Accept: 'application/json' });
		expect(isLoopbackProof((init.headers as Record<string, string>)[LOOPBACK_HEADER], `GET ${parsed.pathname}${parsed.search}`)).toBe(true);
	});

	it('every verb sends its method, its body and a proof of that call', async () => {
		fetchMock.mockResolvedValue(answer(200, { ok: true }));
		const api = createApiClient('emaus_pat_unit');
		await api.post('/payments', { amount: 1 });
		await api.put('/participants/p-1', { firstName: 'Ana' });
		await api.patch('/schedule/items/i-1', { name: 'Misa' });
		await api.delete('/tables/t-1/walkers/p-1');
		expect(fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit).method} ${new URL(url as string).pathname}`)).toEqual([
			'POST /api/payments',
			'PUT /api/participants/p-1',
			'PATCH /api/schedule/items/i-1',
			'DELETE /api/tables/t-1/walkers/p-1',
		]);
		expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ amount: 1 });
		for (const [url, init] of fetchMock.mock.calls as Array<[string, RequestInit]>) {
			const parsed = new URL(url);
			expect(isLoopbackProof((init.headers as Record<string, string>)[LOOPBACK_HEADER], `${init.method} ${parsed.pathname}${parsed.search}`)).toBe(true);
		}
	});

	it('refuses a path that could reach another route, before any request is made', async () => {
		const api = createApiClient('emaus_pat_unit');
		for (const path of [
			'participants',
			'/../auth/me',
			'/participants/%2e%2e',
			'/participants/a\\b',
			'/participants/a.b',
			'/participants/a?b=1',
			'/participants/a#b',
			'/participants/a b',
			'/participants/' + 'x'.repeat(600),
		]) {
			await expect(api.get(path)).rejects.toMatchObject({ name: 'ApiError', status: 400 });
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('turns a REST error into an ApiError carrying the server message', async () => {
		fetchMock.mockResolvedValue(answer(403, { message: 'No tienes permiso' }));
		await expect(createApiClient('emaus_pat_unit').get('/participants')).rejects.toMatchObject({
			name: 'ApiError',
			status: 403,
			message: 'No tienes permiso',
		});
		// Not JSON: the text itself is the message; nothing to read: the status.
		fetchMock.mockResolvedValue(answer(500, 'Internal Server Error'));
		await expect(createApiClient('emaus_pat_unit').get('/participants')).rejects.toMatchObject({ status: 500, message: 'Internal Server Error' });
		fetchMock.mockResolvedValue(answer(502, ''));
		await expect(createApiClient('emaus_pat_unit').get('/participants')).rejects.toMatchObject({ status: 502, message: 'Error 502' });
	});

	it('honours an explicit base url', async () => {
		fetchMock.mockResolvedValue(answer(200, { ok: true }));
		await createApiClient('emaus_pat_unit', { baseUrl: 'http://127.0.0.1:25001/api' }).get('/retreats');
		expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:25001/api/retreats');
	});

	it('gives up after 15 seconds instead of holding the call open', async () => {
		// Every request goes out with a deadline on it.
		fetchMock.mockResolvedValue(answer(200, { ok: true }));
		await createApiClient('emaus_pat_unit').get('/retreats');
		const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal as AbortSignal;
		expect(signal).toBeInstanceOf(AbortSignal);

		// When it fires, the tool hears that the server took too long.
		const timeout = new Error('The operation was aborted due to timeout');
		timeout.name = 'TimeoutError';
		fetchMock.mockRejectedValue(timeout);
		await expect(createApiClient('emaus_pat_unit').get('/retreats')).rejects.toMatchObject({
			name: 'ApiError',
			status: 504,
			message: 'El API tardó demasiado en responder',
		});

		// Any other failure of the call is not dressed up as one.
		fetchMock.mockRejectedValue(new TypeError('fetch failed'));
		await expect(createApiClient('emaus_pat_unit').get('/retreats')).rejects.toMatchObject({ name: 'TypeError' });
	});
});
