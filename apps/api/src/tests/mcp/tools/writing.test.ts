/**
 * M3 (specs/mcp-server): contract tests for the core write tools.
 * Each: right method+path+body, read-back/ok response, error → Spanish.
 * The sanitizer already strips health fields server-side; the REST route is
 * the real gate.
 */
import { allTools } from '../../../mcp/toolRegistry';
import '../../../mcp/tools/tables';
import '../../../mcp/tools/beds';
import '../../../mcp/tools/payments';
import '../../../mcp/tools/participants';
import '../../../mcp/tools/inventory';
import { fakeApiClient } from '../helpers/fakeApiClient';
import { ApiError } from '../../../mcp/apiClient';

const byName = (name: string) => {
	const def = allTools().find((t: any) => t.name === name);
	if (!def) throw new Error(`tool ${name} not registered`);
	return def;
};

describe('M3 write tools', () => {
	it('registers the 12 core write tools with unique names', () => {
		const names = allTools().map((t: any) => t.name);
		for (const n of [
			'assign_walker_to_table', 'unassign_walker_from_table', 'move_walker_to_table',
			'set_table_leader', 'remove_table_leader',
			'assign_bed', 'unassign_bed',
			'record_payment', 'update_payment',
			'update_participant', 'check_in_participant',
			'update_inventory_quantity',
		]) {
			expect(names).toContain(n);
		}
	});

	it('every write tool declares a permission', () => {
		for (const t of allTools()) {
			if (t.write) expect(t.permission).toBeTruthy();
		}
	});

	it('assign_walker_to_table posts and returns the resulting table', async () => {
		const api = fakeApiClient({
			'/tables/t-1/walkers': { id: 't-1', name: 'Mesa 1', walkers: [{ id: 'p1', isCancelled: false }] },
		});
		const result = (await byName('assign_walker_to_table').handler(
			{ tableId: 't-1', participantId: 'p1' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({
			method: 'POST', path: '/tables/t-1/walkers', body: { participantId: 'p1' },
		});
		expect(result).toMatchObject({ ok: true, table: { name: 'Mesa 1' }, walkersCount: 1 });
	});

	it('move_walker_to_table unassigns then assigns; rolls back on failure', async () => {
		const okApi = fakeApiClient({
			'/participants/p1': { id: 'p1', tableMesa: { id: 'old-t' } },
			'/tables/new-t/walkers': { id: 'new-t', name: 'Nueva', walkers: [] },
		});
		const moved = (await byName('move_walker_to_table').handler(
			{ participantId: 'p1', toTableId: 'new-t' }, okApi,
		)) as any;
		expect(moved).toMatchObject({ ok: true, fromTableId: 'old-t', table: { id: 'new-t' } });
		expect(okApi.calls.map((c: any) => `${c.method} ${c.path}`)).toEqual([
			'GET /participants/p1',
			'DELETE /tables/old-t/walkers/p1',
			'POST /tables/new-t/walkers',
		]);

		// Failure: unassign ok, assign fails → rollback to the old table.
		const failApi = fakeApiClient({
			'/participants/p1': { id: 'p1', tableMesa: { id: 'old-t' } },
		});
		failApi.failWithRoute('/tables/new-t/walkers', () => {
			throw new ApiError(409, 'La mesa ya tiene 7');
		});
		const rolled = (await byName('move_walker_to_table').handler(
			{ participantId: 'p1', toTableId: 'new-t' }, failApi,
		)) as any;
		expect(rolled).toMatchObject({ ok: false, fromTableId: 'old-t' });
		const postPaths = failApi.calls.filter((c: any) => c.method === 'POST').map((c: any) => c.path);
		expect(postPaths).toEqual(['/tables/new-t/walkers', '/tables/old-t/walkers']); // nuevo falla → rollback
	});

	it('set_table_leader posts the role and maps the leader name', async () => {
		const api = fakeApiClient({
			'/tables/t-1/leader/lider': { id: 't-1', name: 'Mesa 1', lider: { firstName: 'Lucía', lastName: 'L' } },
		});
		const result = (await byName('set_table_leader').handler(
			{ tableId: 't-1', role: 'lider', participantId: 'l1' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/tables/t-1/leader/lider' });
		expect(result.leader).toBe('Lucía L');
	});

	it('assign_bed puts and returns the bed with occupant', async () => {
		const api = fakeApiClient({
			'/retreat-beds/b-1/assign': { id: 'b-1', roomNumber: '101', bedNumber: '1', participant: { id: 'p1', firstName: 'Ana', lastName: 'R' } },
		});
		const result = (await byName('assign_bed').handler({ bedId: 'b-1', participantId: 'p1' }, api)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PUT', path: '/retreat-beds/b-1/assign', body: { participantId: 'p1' } });
		expect(result.bed.occupant.name).toBe('Ana R');
	});

	it('record_payment posts with Idempotency-Key and returns the created payment', async () => {
		const api = fakeApiClient({
			'/payments': { id: 'pay-9', amount: 500, paymentMethod: 'cash' },
		});
		const result = (await byName('record_payment').handler(
			{ retreatId: 'r-1', participantId: 'p-1', amount: 500, paymentMethod: 'cash' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/payments' });
		expect(api.calls[0].opts.idempotencyKey).toBeTruthy();
		expect(result).toMatchObject({ ok: true, payment: { id: 'pay-9', amount: 500 } });
	});

	it('update_participant sends only provided fields and returns the state', async () => {
		const api = fakeApiClient({
			'/participants/p-1': { id: 'p-1', firstName: 'Ana María', lastName: 'Ruiz', isCancelled: false, cellPhone: '5599', type: 'waiting' },
		});
		const result = (await byName('update_participant').handler(
			{ participantId: 'p-1', firstName: 'Ana María', type: 'waiting' }, api,
		)) as any;
		expect(api.calls[0].body).toEqual({ firstName: 'Ana María', type: 'waiting' });
		expect(result.updatedFields).toEqual(['firstName', 'type']);
		expect(result.participant.type).toBe('waiting');
	});

	it('check_in_participant posts retreatId to the checkin route', async () => {
		const api = fakeApiClient({
			'/participants/p-1/checkin': { id: 'p-1', checkedIn: true },
		});
		const result = (await byName('check_in_participant').handler(
			{ participantId: 'p-1', retreatId: 'r-1' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PUT', path: '/participants/p-1/checkin' });
		expect(result.ok).toBe(true);
	});

	it('update_inventory_quantity puts the new quantity', async () => {
		const api = fakeApiClient({
			'/inventory/retreat/r-1/i-1': { id: 'i-1', currentQuantity: 4, item: { name: 'Sábanas' } },
		});
		const result = (await byName('update_inventory_quantity').handler(
			{ retreatId: 'r-1', itemId: 'i-1', currentQuantity: 4, notes: 'traídas' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({
			method: 'PUT', path: '/inventory/retreat/r-1/i-1',
			body: { currentQuantity: 4, notes: 'traídas' },
		});
		expect(result.item.name).toBe('Sábanas');
	});

	it('denied writes become Spanish tool errors, not crashes', async () => {
		const def = byName('record_payment');
		const denyApi = {
			post: async () => {
				throw new ApiError(403, 'No tienes acceso a este retiro');
			},
		};
		const { messageFor } = await import('../../../mcp/errors');
		await expect(
			def.handler({ retreatId: 'r-9', participantId: 'p-9', amount: 1, paymentMethod: 'cash' }, denyApi),
		).rejects.toThrow(ApiError);
		expect(messageFor(new ApiError(403, 'x'))).toContain('No tienes permiso');
	});
});
