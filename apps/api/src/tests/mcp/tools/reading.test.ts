/**
 * Contract tests for the reading tools against the fake ApiClient: the
 * request each tool makes and how it maps the answer. The routes themselves
 * are exercised end to end in harness.setup.test.ts.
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
import '../../../mcp/tools/whatsapp';
import { fakeApiClient } from '../helpers/fakeApiClient';
import { ApiError, createApiClient } from '../../../mcp/apiClient';
import { messageFor } from '../../../mcp/errors';

const byName = (name: string) => {
	const def = allTools().find((t: any) => t.name === name);
	if (!def) throw new Error(`tool ${name} not registered`);
	return def;
};

const calls = (api: ReturnType<typeof fakeApiClient>) => api.calls.map((call) => `${call.method} ${call.path}`);

describe('reading tools', () => {
	it('registers the 18 reading tools with unique names', () => {
		const names = allTools().filter((t: any) => !t.write).map((t: any) => t.name);
		expect(names.sort()).toEqual(
			[
				'whoami', 'list_my_retreats', 'get_retreat',
				'list_participants', 'search_participants', 'get_participant', 'get_shirt_report',
				'get_table_assignments', 'list_beds',
				'get_payment_summary', 'list_payments', 'list_debts',
				'get_inventory', 'list_responsibilities', 'get_schedule', 'list_pre_retreat_tasks',
				'list_service_teams', 'list_message_templates',
			].sort(),
		);
	});

	it('get_retreat keeps parish, dates, house and type', async () => {
		const api = fakeApiClient({
			'/retreats/r-1': { id: 'r-1', parish: 'Buen Despacho', startDate: '2026-10-02', house: { id: 'h-1', name: 'Casa' }, retreat_type: 'varones', contactPhones: 'x', createdBy: 'u-1' },
		});
		expect(await byName('get_retreat').handler({ retreatId: 'r-1' }, api)).toEqual({
			id: 'r-1', parish: 'Buen Despacho', startDate: '2026-10-02', endDate: undefined,
			house: { id: 'h-1', name: 'Casa' }, communityId: null, retreatType: 'varones',
			// A8: how many people of the retreat refused the assistant.
			aiAssistantRefusals: 0,
		});
		expect(calls(api)).toEqual(['GET /retreats/r-1']);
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
		expect(result[0].walkersCount).toBe(1); // cancelled walkers are not counted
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
					medicationDetails: 'secreto', dataDeleteToken: 'credencial', street: 'Calle 1', tableMesa: { id: 't1', name: 'Mesa 1' }, retreatId: 'r-1',
				},
			],
		});
		const result = (await byName('list_participants').handler({ retreatId: 'r-1', type: 'walker' }, api)) as any[];
		expect(api.calls[0].query).toEqual({ retreatId: 'r-1', type: 'walker' });
		expect(result[0]).toEqual({
			id: 'p1', idOnRetreat: null, name: 'Ana Ruiz', nickname: null, type: 'walker', cellPhone: '5511', email: null,
			isCancelled: false, retreatId: 'r-1', table: { id: 't1', name: 'Mesa 1' },
		});
	});

	it('list_participants paginates in the tool (limit, offset)', async () => {
		const api = fakeApiClient({ '/participants': Array.from({ length: 5 }, (_, i) => ({ id: `p${i}` })) });
		const page = (await byName('list_participants').handler({ retreatId: 'r-1', limit: 2, offset: 2 }, api)) as any[];
		expect(page.map((row) => row.id)).toEqual(['p2', 'p3']);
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

	it('get_participant asks for the payments and, when given, the retreat context', async () => {
		const api = fakeApiClient({
			'/participants/p-1': {
				id: 'p-1', firstName: 'Ana', lastName: 'Ruiz', paymentStatus: 'al día', totalPaid: 500,
				paymentRemaining: 0, tableMesa: { id: 't1', name: 'Mesa 1' }, retreatBed: { id: 'b1', roomNumber: '101' },
				medicationDetails: 'x', dataDeleteToken: 'credencial', emergencyContact1Name: 'Madre',
			},
		});
		const result = (await byName('get_participant').handler({ participantId: 'p-1', retreatId: 'r-1' }, api)) as any;
		expect(api.calls[0].query).toEqual({ includePayments: 'true', retreatId: 'r-1' });
		expect(result).toMatchObject({ paymentStatus: 'al día', totalPaid: 500, table: { name: 'Mesa 1' }, bed: { room: '101' } });
		expect(JSON.stringify(result)).not.toMatch(/x"|secreto|credencial|Madre/); // ni salud ni credenciales
		await byName('get_participant').handler({ participantId: 'p-1' }, api);
		expect(api.calls[1].query).toEqual({ includePayments: 'true' });
	});

	it('get_shirt_report keeps the order data and drops what the report is not about', async () => {
		const api = fakeApiClient({
			'/retreats/r-1/shirt-report': {
				shirtTypes: [{ id: 'st-1', name: 'Playera', color: null, sortOrder: 0, price: 250, sizePrices: [], availableSizes: null, requiredForWalkers: false }],
				participants: [{ participantId: 'p1', firstName: 'Ana', lastName: 'Ruiz', type: 'walker', shirts: [], shirtCharge: 250, shirtOrderConfirmedAt: null, cellPhone: '5511', country: 'Mexico' }],
				totalCharge: 250, walkerCount: 3, walkerShirts: [{ size: 'M', count: 1 }], estimate: null,
			},
		});
		const report = (await byName('get_shirt_report').handler({ retreatId: 'r-1' }, api)) as any;
		expect(report).toEqual({
			shirtTypes: [{ id: 'st-1', name: 'Playera', color: null, price: 250, availableSizes: null }],
			walkerCount: 3,
			walkerShirts: [{ size: 'M', count: 1 }],
			totalCharge: 250,
			estimate: null,
			participants: [{ id: 'p1', name: 'Ana Ruiz', type: 'walker', shirts: [], shirtCharge: 250, shirtOrderConfirmedAt: null }],
		});
	});

	it('get_payment_summary keeps the totals and what each payer paid, never the ficha', async () => {
		const api = fakeApiClient({
			'/payments/retreat/r-1/summary': {
				retreatId: 'r-1', totalPaid: 700, totalPayments: 2, participantsWithPayments: 1, totalParticipants: 5,
				totalExpected: 2950, totalRemaining: 2250, pazYSalvoCount: 0,
				participantPayments: [{
					participant: { id: 'p1', firstName: 'Ana', lastName: 'Ruiz', street: 'Calle 1', cellPhone: '5511', dataDeleteToken: 'credencial', totalPaid: 0, paymentStatus: 'unpaid' },
					payments: [{ paymentDate: '2026-11-01' }, { paymentDate: '2026-11-20' }],
					totalPaid: 700,
				}],
			},
		});
		const summary = (await byName('get_payment_summary').handler({ retreatId: 'r-1' }, api)) as any;
		expect(summary).toEqual({
			retreatId: 'r-1', totalExpected: 2950, totalPaid: 700, totalPayments: 2, totalRemaining: 2250,
			totalParticipants: 5, participantsWithPayments: 1, pazYSalvoCount: 0,
			participants: [{ id: 'p1', name: 'Ana Ruiz', totalPaid: 700, lastPaymentDate: '2026-11-20' }],
		});
	});

	it('list_payments works by retreat and by participant', async () => {
		const byRetreat = fakeApiClient({
			'/payments/retreat/r-1': [{ id: 'pay1', amount: 500, participant: { id: 'p1', firstName: 'A', lastName: 'B' }, recordedByUser: { displayName: 'Leo' }, receiptS3Key: 'privado' }],
		});
		const r1 = (await byName('list_payments').handler({ retreatId: 'r-1' }, byRetreat)) as any[];
		expect(byRetreat.calls[0]).toMatchObject({ method: 'GET', path: '/payments/retreat/r-1' });
		expect(r1[0]).toEqual(expect.objectContaining({ amount: 500, recordedBy: 'Leo' }));
		expect(JSON.stringify(r1)).not.toContain('privado');

		const byParticipant = fakeApiClient({
			'/payments/participant/p-9': [{ id: 'pay2', amount: 100, participantId: 'p-9' }],
		});
		const r2 = (await byName('list_payments').handler({ participantId: 'p-9' }, byParticipant)) as any[];
		expect(byParticipant.calls[0]).toMatchObject({ method: 'GET', path: '/payments/participant/p-9' });
		expect(r2[0].id).toBe('pay2');
	});

	it('get_inventory maps the full listing and the shortfalls list', async () => {
		const api = fakeApiClient({
			'/inventory/retreat/r-1': [{
				id: 'i-1', retreatId: 'r-1', inventoryItemId: 'cat-1',
				inventoryItem: { name: 'Sábanas', category: { name: 'Ropa' }, team: { name: 'Cuartos' }, unit: 'piezas', isActive: true },
				requiredQuantity: 10, currentQuantity: 4, isSufficient: false, status: 'pending', boxLabel: 'Caja 3', createdAt: 'x',
			}],
			'/inventory/retreat/r-1/alerts': [{ id: 'i-1', itemName: 'Sábanas', categoryName: 'Ropa', requiredQuantity: 10, currentQuantity: 4, deficit: 6, unit: 'piezas', boxLabel: null }],
		});
		const all = (await byName('get_inventory').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(all).toEqual([{
			id: 'i-1', name: 'Sábanas', category: 'Ropa', unit: 'piezas', requiredQuantity: 10, currentQuantity: 4,
			isSufficient: false, status: 'pending', boxLabel: 'Caja 3',
		}]);
		const alerts = (await byName('get_inventory').handler({ retreatId: 'r-1', onlyAlerts: true }, api)) as any[];
		expect(api.calls[1].path).toBe('/inventory/retreat/r-1/alerts');
		expect(alerts).toEqual([{ id: 'i-1', name: 'Sábanas', category: 'Ropa', unit: 'piezas', requiredQuantity: 10, currentQuantity: 4, missing: 6, boxLabel: null }]);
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
		expect(api.calls[0].query).toEqual({ retreatId: 'r-1' });
		const unassigned = (await byName('list_responsibilities').handler({ retreatId: 'r-1', onlyUnassigned: true }, api)) as any[];
		expect(unassigned.map((r) => r.id)).toEqual(['r2']);
	});

	it('get_schedule maps the responsibility and the responsables of each item', async () => {
		const api = fakeApiClient({
			'/schedule/retreats/r-1/items': [
				{ id: 's1', name: 'Bienvenida', day: 1, startTime: '2027-02-05T21:00:00.000Z', responsability: { id: 'resp-1', name: 'Charla 1', participantId: 'p9' }, responsables: [] },
				{ id: 's2', name: 'Misa', day: 2, startTime: '2027-02-06T21:00:00.000Z', responsability: null, responsables: [{ participant: { id: 'p1', firstName: 'A', lastName: 'B' }, role: 'maestro' }] },
			],
		});
		const result = (await byName('get_schedule').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(result[0]).toMatchObject({
			name: 'Bienvenida', day: 1, startTime: '2027-02-05T21:00:00.000Z',
			responsibility: { id: 'resp-1', name: 'Charla 1', holderId: 'p9' }, responsables: [],
		});
		expect(result[1]).toMatchObject({ day: 2, responsibility: null, responsables: [{ id: 'p1', name: 'A B', role: 'maestro' }] });
		const secondDay = (await byName('get_schedule').handler({ retreatId: 'r-1', day: 2 }, api)) as any[];
		expect(secondDay.map((item) => item.id)).toEqual(['s2']);
	});

	it('list_pre_retreat_tasks flattens roots and children with the right assignee', async () => {
		const api = fakeApiClient({
			'/pre-retreat-tasks/retreats/r-1/tasks': [
				{ id: 't1', name: 'Confirmar la casa', status: 'pending', dueDate: '2027-01-20', responsibleText: 'Leo', children: [
					{ id: 't2', name: 'Pagar el anticipo', status: 'in_progress', responsible: { id: 'p1', firstName: 'Lucía', lastName: 'Líder' } },
				] },
				{ id: 't3', name: 'Sin responsable', status: 'done', responsible: null },
			],
		});
		const result = (await byName('list_pre_retreat_tasks').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(result).toEqual([
			expect.objectContaining({ id: 't1', name: 'Confirmar la casa', status: 'pending', responsible: { id: null, name: 'Leo' }, parent: null }),
			expect.objectContaining({ id: 't2', status: 'in_progress', responsible: { id: 'p1', name: 'Lucía Líder' }, parent: 'Confirmar la casa' }),
			expect.objectContaining({ id: 't3', status: 'done', responsible: null, parent: null }),
		]);
		const pending = (await byName('list_pre_retreat_tasks').handler({ retreatId: 'r-1', onlyPending: true }, api)) as any[];
		expect(pending.map((task) => task.id)).toEqual(['t1']);
	});

	it('list_service_teams maps the leader and the members', async () => {
		const api = fakeApiClient({
			'/service-teams/retreat/r-1': [{ id: 'st-1', name: 'Cocina', teamType: 'cocina', leader: { id: 'p1', firstName: 'Lucía', lastName: 'Líder' }, members: [{ participantId: 'p1', role: 'cocinera' }] }],
		});
		expect(await byName('list_service_teams').handler({ retreatId: 'r-1' }, api)).toEqual([
			{ id: 'st-1', name: 'Cocina', type: 'cocina', leader: { id: 'p1', name: 'Lucía Líder' }, members: [{ id: 'p1', role: 'cocinera' }] },
		]);
	});

	it('list_message_templates sends the retreat the API requires and returns only the listing fields', async () => {
		const api = fakeApiClient({
			'/message-templates': [{ id: 'mt-1', name: 'Bienvenida', type: 'GENERAL', isDefault: true, message: '<p>x</p>', retreatId: 'r-1', scope: 'retreat' }],
		});
		expect(await byName('list_message_templates').handler({ retreatId: 'r-1' }, api)).toEqual([
			{ id: 'mt-1', name: 'Bienvenida', type: 'GENERAL', isDefault: true },
		]);
		expect(api.calls[0].query).toEqual({ retreatId: 'r-1' });
	});

	it('a denied read becomes a Spanish tool error', () => {
		expect(messageFor(new ApiError(403, 'No tienes acceso a este retiro'))).toBe(
			'No tienes permiso para esto en este retiro. No tienes acceso a este retiro',
		);
		expect(messageFor(new ApiError(429, 'Too many requests'))).toContain('Demasiadas solicitudes');
	});
});

describe('apiClient path guard', () => {
	const client = createApiClient('emaus_pat_test');

	it('rejects non-relative or traversal paths before any fetch', async () => {
		for (const bad of ['https://evil.test/steal', 'participants/../admin/secret', 'x', '']) {
			await expect((client as any).get(bad)).rejects.toThrow('Ruta de API inválida');
		}
	});
});
