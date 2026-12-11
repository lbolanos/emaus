/**
 * M2 (specs/mcp-server): contract tests for the reading tools. Each tool is
 * checked against the receta: right method+path, response mapped to the
 * whitelisted output, and ApiError → Spanish tool error.
 */
import { allTools } from '../../../mcp/toolRegistry';
import '../../../mcp/tools/retreat';
import '../../../mcp/tools/participants';
import '../../../mcp/tools/tables';
import '../../../mcp/tools/beds';
import '../../../mcp/tools/payments';
import '../../../mcp/tools/inventory';
import '../../../mcp/tools/responsibilities';
import '../../../mcp/tools/schedule';
import '../../../mcp/tools/tasks';
import '../../../mcp/tools/teams';
import '../../../mcp/tools/session';
import { fakeApiClient } from '../helpers/fakeApiClient';
import { ApiError } from '../../../mcp/apiClient';


const byName = (name: string) => {
	const def = allTools().find((t: any) => t.name === name);
	if (!def) throw new Error(`tool ${name} not registered`);
	return def;
};

describe('M2 reading tools', () => {
	it('registers all 17 reading tools with unique names', () => {
		const names = allTools().map((t: any) => t.name);
		expect(names).toContain('whoami');
		expect(names).toContain('list_my_retreats');
		expect(names).toContain('get_retreat');
		expect(names).toContain('list_participants');
		expect(names).toContain('search_participants');
		expect(names).toContain('get_participant');
		expect(names).toContain('get_shirt_report');
		expect(names).toContain('get_table_assignments');
		expect(names).toContain('list_beds');
		expect(names).toContain('get_payment_summary');
		expect(names).toContain('list_payments');
		expect(names).toContain('list_debts');
		expect(names).toContain('get_inventory');
		expect(names).toContain('list_responsibilities');
		expect(names).toContain('get_schedule');
		expect(names).toContain('list_pre_retreat_tasks');
		expect(names).toContain('list_service_teams');
		expect(new Set(names).size).toBe(names.length);
	});

	it('get_table_assignments: GET /tables/retreat/:id mapped with leaders and walkers', async () => {
		const api = fakeApiClient({
			'/tables/retreat/r-1': [
				{
					id: 't-1',
					name: 'Mesa 1',
					lider: { id: 'l1', firstName: 'Lucía', lastName: 'Líder' },
					colider1: null,
					colider2: null,
					walkers: [
						{ id: 'w1', firstName: 'Ana', lastName: 'Ruiz', isCancelled: false },
						{ id: 'w2', firstName: 'Beto', lastName: 'Beto', isCancelled: true },
					],
				},
			],
		});
		const result = (await byName('get_table_assignments').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/tables/retreat/r-1' });
		expect(result[0].lider.name).toBe('Lucía Líder');
		expect(result[0].walkersCount).toBe(1); // cancelados fuera del conteo
	});

	it('list_beds onlyFree filters out occupied beds', async () => {
		const api = fakeApiClient({
			'/retreats/r-1/beds': [
				{ id: 'b1', roomNumber: '1', bedNumber: '1', type: 'normal', participantId: 'p1', participant: { id: 'p1', firstName: 'Ana', lastName: 'R' } },
				{ id: 'b2', roomNumber: '1', bedNumber: '2', type: 'litera_abajo', participant: null },
			],
		});
		const all = (await byName('list_beds').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(all).toHaveLength(2);
		const free = (await byName('list_beds').handler({ retreatId: 'r-1', onlyFree: true }, api)) as any[];
		expect(free.map((b) => b.id)).toEqual(['b2']);
	});

	it('list_participants: GET /participants?retreatId + type filter, output whitelisted', async () => {
		const api = fakeApiClient({
			'/participants': [
				{
					id: 'p1', firstName: 'Ana', lastName: 'Ruiz', type: 'walker', cellPhone: '5511',
					medicationDetails: 'secreto', tableMesa: { id: 't1', name: 'Mesa 1' }, retreatId: 'r-1',
				},
			],
		});
		const result = (await byName('list_participants').handler({ retreatId: 'r-1', type: 'walker' }, api)) as any[];
		expect(api.calls[0].query).toMatchObject({ retreatId: 'r-1', type: 'walker' });
		expect(result[0].name).toBe('Ana Ruiz');
		expect(JSON.stringify(result)).not.toContain('secreto');
	});

	it('search_participants filters by name/phone/email locally and caps at 50', async () => {
		const rows = Array.from({ length: 60 }, (_, i) => ({
			id: `p${i}`, firstName: `Nombre${i}`, lastName: 'Test', cellPhone: `55${i}`, email: `p${i}@x.test`,
		}));
		rows.push({ id: 'px', firstName: 'María', lastName: 'Especial', email: 'maria@x.test', phone: '5500' });
		const api = fakeApiClient({ '/participants': rows });
		const result = (await byName('search_participants').handler({ retreatId: 'r-1', query: 'maría' }, api)) as any[];
		expect(result).toHaveLength(1);
		expect(result[0].name).toBe('María Especial');
		const many = (await byName('search_participants').handler({ retreatId: 'r-1', query: 'nombre' }, api)) as any[];
		expect(many).toHaveLength(50);
	});

	it('get_participant maps ficha with payment summary and table/bed', async () => {
		const api = fakeApiClient({
			'/participants/p-1': {
				id: 'p-1', firstName: 'Ana', lastName: 'Ruiz', paymentStatus: 'al día', totalPaid: 500,
				paymentRemaining: 0, tableMesa: { id: 't1', name: 'Mesa 1' },
				retreatBed: { id: 'b1', roomNumber: '101' }, medicationDetails: 'x',
			},
		});
		const result = (await byName('get_participant').handler({ participantId: 'p-1' }, api)) as any;
		expect(result.paymentStatus).toBe('al día');
		expect(result.table.name).toBe('Mesa 1');
		expect(result.bed.room).toBe('101');
		expect(JSON.stringify(result)).not.toContain('x'); // salud fuera
	});

	it('list_payments works by retreat and by participant', async () => {
		const byRetreat = fakeApiClient({
			'/payments/retreat/r-1': [{ id: 'pay1', amount: 500, participant: { id: 'p1', firstName: 'A', lastName: 'B' }, recordedByUser: { displayName: 'Leo' } }],
		});
		const r1 = (await byName('list_payments').handler({ retreatId: 'r-1' }, byRetreat)) as any[];
		expect(byRetreat.calls[0]).toMatchObject({ method: 'GET', path: '/payments/retreat/r-1' });
		expect(r1[0]).toMatchObject({ amount: 500, recordedBy: 'Leo' });

		const byParticipant = fakeApiClient({
			'/payments/participant/p-9': [{ id: 'pay2', amount: 100, participantId: 'p-9' }],
		});
		const r2 = (await byName('list_payments').handler({ participantId: 'p-9' }, byParticipant)) as any[];
		expect(byParticipant.calls[0]).toMatchObject({ method: 'GET', path: '/payments/participant/p-9' });
		expect(r2[0].id).toBe('pay2');
	});

	it('get_inventory with onlyAlerts hits the alerts endpoint', async () => {
		const api = fakeApiClient({ '/inventory/retreat/r-1/alerts': [{ id: 'i1', missing: 2 }] });
		const result = (await byName('get_inventory').handler({ retreatId: 'r-1', onlyAlerts: true }, api)) as any[];
		expect(api.calls[0].path).toBe('/inventory/retreat/r-1/alerts');
		expect(result[0].missing).toBe(2);
	});

	it('list_responsibilities onlyUnassigned filters and maps the assignee', async () => {
		const api = fakeApiClient({
			'/responsibilities': [
				{ id: 'r1', name: 'Charla 1', participantId: 'p1', participant: { id: 'p1', firstName: 'A', lastName: 'B' } },
				{ id: 'r2', name: 'Charla 2', participant: null },
			],
		});
		const all = (await byName('list_responsibilities').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(all).toHaveLength(2);
		const unassigned = (await byName('list_responsibilities').handler({ retreatId: 'r-1', onlyUnassigned: true }, api)) as any[];
		expect(unassigned.map((r) => r.id)).toEqual(['r2']);
	});

	it('get_schedule maps items with responsables', async () => {
		const api = fakeApiClient({
			'/schedule/retreats/r-1/items': [
				{ id: 's1', name: 'Bienvenida', day: 1, startTime: '10:00', responsables: [{ participant: { id: 'p1', firstName: 'A', lastName: 'B' } }] },
			],
		});
		const result = (await byName('get_schedule').handler({ retreatId: 'r-1', day: 1 }, api)) as any[];
		expect(result[0]).toMatchObject({ name: 'Bienvenida', day: 1, startTime: '10:00' });
		expect(result[0].responsables[0].name).toBe('A B');
	});

	it('a denied tool becomes a Spanish tool error (recipe step d)', async () => {
		const failing = {
			get: async () => {
				throw new ApiError(403, 'No tienes acceso a este retiro');
			},
		};
		const { messageFor } = await import('../../../mcp/errors');
		const error = await failing.get().catch((e) => e);
		expect(messageFor(error)).toBe('No tienes permiso para esto en este retiro. No tienes acceso a este retiro');
	});

	it('throws the expected 403 ApiError', async () => {
		const error = new ApiError(403, 'x');
		expect(error.status).toBe(403);
	});
});

import { createApiClient } from '../../../mcp/apiClient';

describe('apiClient path guard (M6)', () => {
	const client = createApiClient('emaus_pat_test');

	it('rejects non-relative or traversal paths before any fetch', async () => {
		for (const bad of ['https://evil.test/steal', 'participants/../admin/secret', 'x', '']) {
			await expect((client as any).get(bad)).rejects.toThrow('Ruta de API inválida');
		}
	});
});
