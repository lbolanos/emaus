/**
 * M1.7: the two session tools against the fake ApiClient. The route contract
 * follows the REST surface: whoami → GET /api-tokens/whoami (the bearer
 * exception), list_my_retreats → GET /retreats/attended (the caller's
 * retreat history).
 */
import { whoami, listMyRetreats } from '../../../../src/mcp/tools/session';
import { fakeApiClient } from '../helpers/fakeApiClient';

describe('session tools (M1.7)', () => {
	it('whoami calls GET /api-tokens/whoami and returns the payload as-is', async () => {
		const payload = {
			user: { id: 'u-1', displayName: 'Leo' },
			globalRoles: ['superadmin'],
			retreats: [{ retreatId: 'r-1', role: 'admin' }],
			permissions: ['retreat:read'],
		};
		const api = fakeApiClient({ '/api-tokens/whoami': payload });
		const result = await whoami.handler({}, api);
		expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/api-tokens/whoami' });
		expect(result).toBe(payload);
	});

	it('list_my_retreats maps the attended history to id/parish/role', async () => {
		const api = fakeApiClient({
			'/retreats/attended': [
				{ retreatId: 'r-1', parish: 'Buen Despacho', roleInRetreat: 'admin', startDate: '2026-10-02', endDate: '2026-10-04' },
			],
		});
		const result = (await listMyRetreats.handler({}, api)) as any[];
		expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/retreats/attended' });
		expect(result[0]).toMatchObject({ id: 'r-1', parish: 'Buen Despacho', role: 'admin' });
	});
});
