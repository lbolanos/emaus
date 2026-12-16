/**
 * Session tools against the fake ApiClient: the requests each tool makes and
 * how it shapes the answer. The routes themselves are exercised end to end in
 * harness.setup.test.ts.
 */
import { whoami, listMyRetreats } from '../../../../src/mcp/tools/session';
import { fakeApiClient } from '../helpers/fakeApiClient';

const routes = (api: ReturnType<typeof fakeApiClient>) =>
	api.calls.map((call) => `${call.method} ${call.path}`).sort();

describe('session tools', () => {
	it('whoami calls GET /api-tokens/whoami and returns the payload as-is', async () => {
		const payload = {
			user: { id: 'u-1', displayName: 'Leo' },
			globalRoles: ['superadmin'],
			retreats: [],
			permissions: ['retreat:read'],
		};
		const api = fakeApiClient({ '/api-tokens/whoami': payload });
		expect(await whoami.handler({}, api)).toBe(payload);
		expect(routes(api)).toEqual(['GET /api-tokens/whoami']);
	});

	it('list_my_retreats reads the operable set (GET /retreats) and takes the role from whoami', async () => {
		const api = fakeApiClient({
			'/retreats': [
				// A8: the count of people who refused the assistant travels with the retreat.
				{ id: 'r-1', parish: 'Buen Despacho', startDate: '2026-10-02', endDate: '2026-10-04', house: { id: 'h-1', name: 'Casa' }, aiAssistantRefusals: 2 },
				{ id: 'r-2', parish: 'Creado por él', startDate: '2026-11-02', endDate: '2026-11-04', house: null },
			],
			'/api-tokens/whoami': { globalRoles: ['regular'], retreats: [{ retreatId: 'r-1', role: 'admin' }] },
		});
		const result = await listMyRetreats.handler({}, api);
		expect(routes(api)).toEqual(['GET /api-tokens/whoami', 'GET /retreats']);
		expect(result).toEqual([
			{ id: 'r-1', parish: 'Buen Despacho', startDate: '2026-10-02', endDate: '2026-10-04', house: 'Casa', role: 'admin', aiAssistantRefusals: 2 },
			{ id: 'r-2', parish: 'Creado por él', startDate: '2026-11-02', endDate: '2026-11-04', house: null, role: null, aiAssistantRefusals: 0 },
		]);
	});

	it('list_my_retreats never reads the attended history: attendance carries no role', async () => {
		const api = fakeApiClient({
			'/retreats': [],
			'/retreats/attended': [{ retreatId: 'r-old', parish: 'Asistió como caminante', roleInRetreat: 'walker' }],
			'/api-tokens/whoami': { globalRoles: ['admin'], retreats: [] },
		});
		expect(await listMyRetreats.handler({}, api)).toEqual([]);
		expect(routes(api)).not.toContain('GET /retreats/attended');
	});

	it('list_my_retreats labels every retreat as superadmin for a superadmin', async () => {
		const api = fakeApiClient({
			'/retreats': [{ id: 'r-9', parish: 'Ajena' }],
			'/api-tokens/whoami': { globalRoles: ['superadmin'], retreats: [] },
		});
		expect(await listMyRetreats.handler({}, api)).toEqual([
			expect.objectContaining({ id: 'r-9', parish: 'Ajena', role: 'superadmin' }),
		]);
	});

	it('a failed lookup propagates as the ApiError it is', async () => {
		const api = fakeApiClient({});
		api.failWithRoute('/retreats', () => {
			throw Object.assign(new Error('No tienes acceso a este retiro'), { name: 'ApiError', status: 403 });
		});
		await expect(listMyRetreats.handler({}, api)).rejects.toMatchObject({ status: 403 });
	});
});
