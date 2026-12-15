/**
 * Contract tests for the core write tools against the fake ApiClient: the
 * exact request each tool makes and what it answers. The routes themselves
 * are exercised end to end in harness.setup.test.ts.
 */
import { allTools } from '../../../mcp/toolRegistry';
import '../../../mcp/tools';
import { todayIn } from '../../../mcp/tools/payments';
import { fakeApiClient } from '../helpers/fakeApiClient';
import { ApiError } from '../../../mcp/apiClient';
import { messageFor } from '../../../mcp/errors';

const byName = (name: string) => {
	const def = allTools().find((t: any) => t.name === name);
	if (!def) throw new Error(`tool ${name} not registered`);
	return def;
};

const writes = (api: ReturnType<typeof fakeApiClient>) =>
	api.calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`);

const TABLE = { id: 't-1', name: 'Mesa 1', retreatId: 'r-1' };
const participantInRetreat = (extra: Record<string, unknown> = {}) => ({
	id: 'p1', firstName: 'Ana', lastName: 'Ruiz', type: 'walker', isCancelled: false, tableMesa: null, ...extra,
});

describe('write tools', () => {
	it('registers the 21 write tools with unique names', () => {
		expect(allTools().filter((t: any) => t.write).map((t: any) => t.name).sort()).toEqual(
			[
				'assign_walker_to_table', 'unassign_walker_from_table', 'move_walker_to_table',
				'set_table_leader', 'remove_table_leader',
				'assign_bed', 'unassign_bed',
				'record_payment', 'update_payment',
				'update_participant', 'check_in_participant',
				'update_inventory_quantity',
				'assign_responsibility', 'unassign_responsibility',
				'update_schedule_item', 'shift_schedule_item',
				'set_pre_retreat_task_status', 'create_pre_retreat_task',
				'add_team_member', 'remove_team_member',
				'prepare_whatsapp_message',
			].sort(),
		);
	});

	it('every write tool declares a permission', () => {
		for (const tool of allTools()) {
			if (tool.write) expect(tool.permission).toBeTruthy();
		}
	});

	it('assign_walker_to_table checks the walker in the table retreat, then posts', async () => {
		const api = fakeApiClient({
			'/tables/t-1': TABLE,
			'/participants/p1': participantInRetreat(),
			'/tables/t-1/walkers': { id: 't-1', name: 'Mesa 1', walkers: [{ id: 'p1', isCancelled: false }, { id: 'p2', isCancelled: true }] },
		});
		const result = (await byName('assign_walker_to_table').handler({ tableId: 't-1', participantId: 'p1' }, api)) as any;
		expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
			'GET /tables/t-1', 'GET /participants/p1', 'POST /tables/t-1/walkers',
		]);
		expect(api.calls[1].query).toEqual({ retreatId: 'r-1' });
		expect(api.calls[2].body).toEqual({ participantId: 'p1' });
		expect(result).toEqual({ ok: true, table: { id: 't-1', name: 'Mesa 1' }, walkersCount: 1 });
	});

	it('a participant who cannot sit at a table is refused before anything is written', async () => {
		// The API answers these with a bare 500: the rule is checked first.
		for (const [participant, status, fragment] of [
			[{ ...participantInRetreat({ type: 'server' }) }, 400, 'Solo los caminantes'],
			[{ ...participantInRetreat({ type: 'server' }) }, 400, 'no es caminante'],
			[{ ...participantInRetreat({ isCancelled: true }) }, 409, 'está cancelado'],
		] as const) {
			const api = fakeApiClient({ '/tables/t-1': TABLE, '/participants/p1': participant });
			await expect(byName('assign_walker_to_table').handler({ tableId: 't-1', participantId: 'p1' }, api)).rejects.toMatchObject({
				name: 'ApiError', status, message: expect.stringContaining(fragment),
			});
			expect(writes(api)).toEqual([]);
		}
	});

	it('move_walker_to_table is one write: assigning to the new table already moves the walker', async () => {
		const api = fakeApiClient({
			'/tables/t-2': { id: 't-2', name: 'Mesa 2', retreatId: 'r-1' },
			'/participants/p1': participantInRetreat({ tableMesa: { id: 't-1', name: 'Mesa 1' } }),
			'/tables/t-2/walkers': { id: 't-2', name: 'Mesa 2', walkers: [{ id: 'p1', isCancelled: false }] },
		});
		const result = (await byName('move_walker_to_table').handler({ participantId: 'p1', toTableId: 't-2' }, api)) as any;
		expect(result).toEqual({ ok: true, table: { id: 't-2', name: 'Mesa 2' }, walkersCount: 1, fromTableId: 't-1' });
		// The origin is read in the DESTINATION table's retreat, never on the ficha's primary one.
		expect(api.calls[1].query).toEqual({ retreatId: 'r-1' });
		expect(writes(api)).toEqual(['POST /tables/t-2/walkers']);
	});

	it('move_walker_to_table: when the new table refuses the walker, nothing else was touched', async () => {
		const api = fakeApiClient({
			'/tables/t-2': { id: 't-2', name: 'Mesa 2', retreatId: 'r-1' },
			'/participants/p1': participantInRetreat({ tableMesa: { id: 't-1', name: 'Mesa 1' } }),
		});
		api.failWithRoute('/tables/t-2/walkers', () => {
			throw new ApiError(500, 'Internal Server Error');
		});
		await expect(byName('move_walker_to_table').handler({ participantId: 'p1', toTableId: 't-2' }, api)).rejects.toMatchObject({ status: 500 });
		// No removal from the old table, so there is nothing to roll back.
		expect(writes(api)).toEqual(['POST /tables/t-2/walkers']);
	});

	it('unassign_walker_from_table deletes and returns the table', async () => {
		const api = fakeApiClient({ '/tables/t-1/walkers/p1': { id: 't-1', name: 'Mesa 1', walkers: [] } });
		const result = (await byName('unassign_walker_from_table').handler({ tableId: 't-1', walkerId: 'p1' }, api)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'DELETE', path: '/tables/t-1/walkers/p1' });
		expect(result).toEqual({ ok: true, table: { id: 't-1', name: 'Mesa 1' }, walkersCount: 0 });
	});

	it('set_table_leader only takes a server of the table retreat', async () => {
		const api = fakeApiClient({
			'/tables/t-1': TABLE,
			'/participants/l1': { id: 'l1', firstName: 'Lucía', lastName: 'Líder', type: 'server', isCancelled: false },
			'/tables/t-1/leader/colider1': { id: 't-1', name: 'Mesa 1', colider1: { firstName: 'Lucía', lastName: 'Líder' } },
		});
		const result = (await byName('set_table_leader').handler({ tableId: 't-1', role: 'colider1', participantId: 'l1' }, api)) as any;
		expect(api.calls[2]).toMatchObject({ method: 'POST', path: '/tables/t-1/leader/colider1', body: { participantId: 'l1' } });
		expect(result).toEqual({ ok: true, table: { id: 't-1', name: 'Mesa 1' }, role: 'colider1', leader: 'Lucía Líder' });

		const walkerApi = fakeApiClient({ '/tables/t-1': TABLE, '/participants/p1': participantInRetreat() });
		await expect(byName('set_table_leader').handler({ tableId: 't-1', role: 'lider', participantId: 'p1' }, walkerApi)).rejects.toMatchObject({
			status: 400, message: 'Solo los servidores pueden ser líder o colíder de mesa y Ana Ruiz (caminante) no es servidor en ese retiro.',
		});
		expect(writes(walkerApi)).toEqual([]);
	});

	it('remove_table_leader deletes the role and returns the table', async () => {
		const api = fakeApiClient({ '/tables/t-1/leader/lider': { id: 't-1', name: 'Mesa 1', lider: null } });
		const result = (await byName('remove_table_leader').handler({ tableId: 't-1', role: 'lider' }, api)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'DELETE', path: '/tables/t-1/leader/lider' });
		expect(result).toEqual({ ok: true, table: { id: 't-1', name: 'Mesa 1' }, role: 'lider' });
	});

	it('assign_bed puts and returns the bed with occupant', async () => {
		const api = fakeApiClient({
			'/retreat-beds/b-1/assign': { id: 'b-1', roomNumber: '101', bedNumber: '1', participant: { id: 'p1', firstName: 'Ana', lastName: 'R' } },
		});
		const result = (await byName('assign_bed').handler({ bedId: 'b-1', participantId: 'p1' }, api)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PUT', path: '/retreat-beds/b-1/assign', body: { participantId: 'p1' } });
		expect(result.bed.occupant.name).toBe('Ana R');
	});

	it('unassign_bed sends the null the API expects', async () => {
		const api = fakeApiClient({ '/retreat-beds/b-1/assign': { id: 'b-1', roomNumber: '101', bedNumber: '1', participant: null } });
		const result = (await byName('unassign_bed').handler({ bedId: 'b-1' }, api)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PUT', path: '/retreat-beds/b-1/assign', body: { participantId: null } });
		expect(result.bed.occupant).toBeNull();
	});

	// Not idempotent, on purpose: a key made up per call protected nothing (a
	// resend got a new one), and a stateless server has no call id a key could
	// be derived from without risking a replay of a legitimate second payment.
	it('record_payment posts the date as local noon, with no idempotency key', async () => {
		const api = fakeApiClient({
			'/payments': { id: 'pay-9', amount: 500, paymentMethod: 'cash' },
		});
		const result = (await byName('record_payment').handler(
			{ retreatId: 'r-1', participantId: 'p-1', amount: 500, paymentMethod: 'cash', paymentDate: '2026-11-01', notes: 'puntual' }, api,
		)) as any;
		expect(api.calls[0]).toEqual({
			method: 'POST', path: '/payments',
			body: { participantId: 'p-1', retreatId: 'r-1', amount: 500, paymentMethod: 'cash', paymentDate: '2026-11-01T12:00:00', notes: 'puntual' },
		});
		expect(result).toMatchObject({ ok: true, payment: { id: 'pay-9', amount: 500 } });
	});

	// The API requires a date: sent without one the payment was never stored,
	// and the tool only answered "Validation error".
	it('record_payment without a date reads "today" in the zone of the retreat', async () => {
		jest.useFakeTimers().setSystemTime(new Date('2026-12-15T03:30:00Z'));
		try {
			const api = fakeApiClient({
				'/retreats/r-1': { timezone: 'America/Bogota', house: { timezone: 'America/Mexico_City' } },
				'/payments': { id: 'pay-10', amount: 10, paymentMethod: 'cash' },
			});
			const result = (await byName('record_payment').handler(
				{ retreatId: 'r-1', participantId: 'p-1', amount: 10, paymentMethod: 'cash' }, api,
			)) as any;
			expect(api.calls).toEqual([
				{ method: 'GET', path: '/retreats/r-1' },
				{
					method: 'POST', path: '/payments',
					body: { participantId: 'p-1', retreatId: 'r-1', amount: 10, paymentMethod: 'cash', paymentDate: '2026-12-14T12:00:00' },
				},
			]);
			expect(result.payment.paymentDate).toBe('2026-12-14');
		} finally {
			jest.useRealTimers();
		}
		// With no zone of its own, the house's; with none there either, the default.
		const zones = fakeApiClient({ '/retreats/r-1': { house: { timezone: 'America/Bogota' } }, '/retreats/r-2': {} });
		await byName('record_payment').handler({ retreatId: 'r-1', participantId: 'p-1', amount: 1, paymentMethod: 'cash' }, zones);
		await byName('record_payment').handler({ retreatId: 'r-2', participantId: 'p-1', amount: 1, paymentMethod: 'cash' }, zones);
		expect(zones.calls.filter((c) => c.method === 'POST').map((c) => c.body.paymentDate)).toEqual([
			`${todayIn('America/Bogota')}T12:00:00`,
			`${todayIn('America/Mexico_City')}T12:00:00`,
		]);
	});

	it('todayIn is the day a timezone means, whatever UTC says; an unknown zone falls back', () => {
		const at = new Date('2026-12-15T03:30:00Z');
		expect(todayIn('UTC', at)).toBe('2026-12-15');
		expect(todayIn('America/Mexico_City', at)).toBe('2026-12-14');
		expect(todayIn('America/Bogota', at)).toBe('2026-12-14');
		expect(todayIn('Mars/Olympus', at)).toBe('2026-12-14');
		// Noon in CDMX is the 15th in UTC: the zone keeps the 14th.
		expect(todayIn('America/Mexico_City', new Date('2026-12-14T18:30:00Z'))).toBe('2026-12-14');
	});

	it('record_payment refuses anything but a calendar date', () => {
		const input = byName('record_payment').input;
		const base = { retreatId: 'r-1', participantId: 'p-1', amount: 500, paymentMethod: 'cash' };
		expect(input.safeParse({ ...base, paymentDate: '2026-11-01' }).success).toBe(true);
		const full = input.safeParse({ ...base, paymentDate: '2026-11-01T15:30:00Z' });
		expect(full.success).toBe(false);
		if (!full.success) expect(full.error.issues[0].message).toBe('Debe ir como AAAA-MM-DD');
		expect(input.safeParse({ ...base, amount: -1 }).success).toBe(false);
	});

	it('update_payment sends only provided fields, the date as local noon', async () => {
		const api = fakeApiClient({ '/payments/pay-9': { id: 'pay-9', amount: 150, paymentMethod: 'cash' } });
		const result = (await byName('update_payment').handler({ paymentId: 'pay-9', amount: 150, paymentDate: '2026-12-02' }, api)) as any;
		expect(api.calls[0]).toMatchObject({
			method: 'PUT', path: '/payments/pay-9', body: { amount: 150, paymentDate: '2026-12-02T12:00:00' },
		});
		expect(result).toMatchObject({ ok: true, payment: { id: 'pay-9', amount: 150 } });
	});

	it('update_participant sends only provided fields, and the retreat as context', async () => {
		const api = fakeApiClient({
			'/participants/p-1': { id: 'p-1', firstName: 'Ana María', lastName: 'Ruiz', isCancelled: false, cellPhone: '5599', type: 'waiting' },
		});
		const result = (await byName('update_participant').handler(
			{ participantId: 'p-1', retreatId: 'r-2', firstName: 'Ana María', type: 'waiting' }, api,
		)) as any;
		expect(api.calls[0].body).toEqual({ firstName: 'Ana María', type: 'waiting', contextRetreatId: 'r-2' });
		expect(result).toMatchObject({ ok: true, participant: { id: 'p-1', type: 'waiting' }, updatedFields: ['firstName', 'type'] });

		const noContext = fakeApiClient({ '/participants/p-1': { id: 'p-1', firstName: 'Ana', lastName: 'Ruiz' } });
		await byName('update_participant').handler({ participantId: 'p-1', cellPhone: '5511' }, noContext);
		expect(noContext.calls[0].body).toEqual({ cellPhone: '5511' });
	});

	it('check_in_participant sends checkedIn explicitly and reports what the API stored', async () => {
		const api = fakeApiClient({
			'/participants/p-1/checkin': { id: 'p-1', checkedIn: true, checkedInAt: '2027-02-05T12:00:00.000Z' },
		});
		const result = (await byName('check_in_participant').handler(
			{ participantId: 'p-1', retreatId: 'r-1', occurredAt: '2027-02-05T12:00:00.000Z' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PUT', path: '/participants/p-1/checkin' });
		expect(api.calls[0].body).toEqual({ retreatId: 'r-1', checkedIn: true, occurredAt: '2027-02-05T12:00:00.000Z' });
		expect(result).toEqual({
			ok: true, participant: { id: 'p-1', checkedIn: true, checkedInAt: '2027-02-05T12:00:00.000Z' },
		});
	});

	it('check_in_participant with checkOut sends false', async () => {
		const api = fakeApiClient({ '/participants/p-1/checkin': { id: 'p-1', checkedIn: false, checkedInAt: null } });
		const result = (await byName('check_in_participant').handler(
			{ participantId: 'p-1', retreatId: 'r-1', checkOut: true }, api,
		)) as any;
		expect(api.calls[0].body).toEqual({ retreatId: 'r-1', checkedIn: false });
		expect(result.participant).toEqual({ id: 'p-1', checkedIn: false, checkedInAt: null });
	});

	it('check_in_participant never claims an arrival the API did not store', async () => {
		// The API treats a MISSING checkedIn as false: the answer comes from it, never assumed.
		const api = fakeApiClient({ '/participants/p-1/checkin': { checkedIn: false, checkedInAt: null } });
		const result = (await byName('check_in_participant').handler({ participantId: 'p-1', retreatId: 'r-1' }, api)) as any;
		expect(result.participant.checkedIn).toBe(false);
	});

	it('update_inventory_quantity puts the new quantity and names the item', async () => {
		const api = fakeApiClient({
			'/inventory/retreat/r-1/i-1': { id: 'i-1', inventoryItem: { name: 'Sábanas' }, currentQuantity: 4 },
		});
		const result = (await byName('update_inventory_quantity').handler(
			{ retreatId: 'r-1', itemId: 'i-1', currentQuantity: 4, notes: 'traídas' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({
			method: 'PUT', path: '/inventory/retreat/r-1/i-1',
			body: { currentQuantity: 4, notes: 'traídas' },
		});
		expect(result).toEqual({ ok: true, item: { id: 'i-1', name: 'Sábanas', currentQuantity: 4 } });
	});

	it('denied writes become Spanish tool errors, not crashes', async () => {
		const api = fakeApiClient({});
		api.failWithRoute('/payments', () => {
			throw new ApiError(403, 'No tienes acceso a este retiro');
		});
		await expect(
			byName('record_payment').handler({ retreatId: 'r-9', participantId: 'p-9', amount: 1, paymentMethod: 'cash' }, api),
		).rejects.toThrow(ApiError);
		expect(messageFor(new ApiError(403, 'No tienes acceso a este retiro'))).toContain('No tienes permiso');
		expect(messageFor(new ApiError(500, 'Internal Server Error'))).toBe('Error del servidor.');
	});
});
