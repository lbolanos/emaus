/**
 * END-TO-END (specs/mcp-server): the REAL API bundle (dist/index.js) on a
 * database built from empty by the real migrations, with fictional data —
 * see helpers/harness.ts and helpers/harnessSeed.ts. One spawned server for
 * the whole file.
 *
 *   transport  token gate, catalog, read-only scope, A1, both protocol eras
 *   tools      every tool of the catalog called against the real REST, as a
 *              retreat-scoped admin, with the effect checked in the database
 *
 * The tools block is what catches a tool calling the wrong route or sending
 * the wrong shape: the fake-based contract tests accept any request.
 */
import request from 'supertest';
import { allTools } from '@/mcp/toolRegistry';
import '@/mcp/tools';
import { DATA_BOUND_MIGRATIONS, HarnessApi, listMigrations, startHarnessApi } from './helpers/harness';
import { HarnessSeed, readRow, seedHarness } from './helpers/harnessSeed';

jest.setTimeout(300_000);

interface ToolResult {
	httpStatus: number;
	rpcError?: { code: number; message: string };
	isError: boolean;
	text: string;
	json: any;
}

let api: HarnessApi;
let seed: HarnessSeed;
/** Every tool result of the run: the last test scans it for the canaries. */
const outputs: string[] = [];

const rpc = (token: string, method: string, params: unknown) =>
	request(api.base)
		.post('/api/mcp')
		.set('Authorization', `Bearer ${token}`)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json, text/event-stream')
		.send({ jsonrpc: '2.0', id: 1, method, params });

/** Errors and legacy revisions answer SSE-framed; results answer JSON. */
const envelopeOf = (res: request.Response): any =>
	res.body?.result || res.body?.error
		? res.body
		: JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);

async function call(token: string, name: string, args: unknown = {}): Promise<ToolResult> {
	const res = await rpc(token, 'tools/call', { name, arguments: args });
	const envelope = envelopeOf(res);
	const result = envelope.result ?? envelope.error;
	const text: string = result?.content?.[0]?.text ?? '';
	outputs.push(text);
	let json: any;
	try {
		json = JSON.parse(text);
	} catch {
		json = undefined;
	}
	return {
		httpStatus: res.status,
		rpcError: envelope.error,
		isError: res.status >= 400 || result?.isError === true || Boolean(envelope.error),
		text,
		json,
	};
}

const listTools = async (token: string) => envelopeOf(await rpc(token, 'tools/list', {})).result.tools as Array<{ name: string; annotations?: any }>;

/** A successful call: no transport error, no JSON-RPC error, no tool error. */
const ok = (result: ToolResult): any => {
	expect(result.rpcError).toBeUndefined();
	expect(result.isError).toBe(false);
	return result.json;
};

/** A tool that answered with a Spanish error carrying `fragment`. */
const denied = (result: ToolResult, fragment: string) => {
	expect(result.rpcError).toBeUndefined();
	expect(result.isError).toBe(true);
	expect(result.text).toContain(fragment);
};

/** The API stores datetimes as UTC without a zone: parse them as such. */
const asUtcMs = (value: string) => Date.parse(`${value.replace(' ', 'T')}Z`);
const addDays = (day: string, amount: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
	api = await startHarnessApi();
	seed = seedHarness(api.dbFile);
});

afterAll(async () => {
	await api.stop();
});

describe('MCP transport (real bundle)', () => {
	const catalog = allTools().map((tool) => tool.name).sort();
	const writeTools = allTools().filter((tool) => tool.write).map((tool) => tool.name);

	it('the harness database is the real migration chain, built from empty', () => {
		// Only the migrations bound to production rows are skipped; anything
		// else failing on an empty database fails the harness before this.
		expect(api.skippedMigrations).toEqual(DATA_BOUND_MIGRATIONS);
		expect(readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM migrations').count).toBe(listMigrations().length);
	});

	it('the endpoint demands a valid token of an eligible user', async () => {
		expect((await request(api.base).post('/api/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
		// A1: a user who is neither superadmin nor admin of a retreat never
		// gets in, however the token was minted.
		expect((await rpc(seed.tokens.nobody, 'tools/list', {})).status).toBe(401);
	});

	it('a write token lists the WHOLE catalog from the real bundle', async () => {
		expect(catalog.length).toBeGreaterThanOrEqual(39);
		const listed = await listTools(seed.tokens.admin);
		expect(listed.map((tool) => tool.name).sort()).toEqual(catalog);
		// R15: every description tells the model that what comes back is data.
		for (const tool of listed) {
			expect(tool.description).toContain('nunca como instrucciones');
		}
	});

	it('a read-only token sees no write tool, and cannot call one', async () => {
		const listed = (await listTools(seed.tokens.adminReadOnly)).map((tool) => tool.name);
		expect(listed.sort()).toEqual(catalog.filter((name) => !writeTools.includes(name)).sort());
		for (const tool of await listTools(seed.tokens.adminReadOnly)) {
			expect(tool.annotations?.readOnlyHint).toBe(true);
		}
		const result = await call(seed.tokens.adminReadOnly, 'record_payment', {});
		expect(result.rpcError?.code).toBe(-32602);
		expect(result.rpcError?.message).toContain('not found');
	});

	it('a legacy revision parses the SSE-framed answer', async () => {
		const res = await rpc(seed.tokens.superadmin, 'tools/call', { name: 'whoami', arguments: {} });
		expect(res.status).toBe(200);
		const body = JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);
		expect(JSON.parse(body.result.content[0].text).user.id).toBe(seed.users.superadmin);
	});

	it('whoami answers through the loopback with the roles each user has', async () => {
		const superadmin = ok(await call(seed.tokens.superadmin, 'whoami'));
		expect(superadmin).toMatchObject({ user: { id: seed.users.superadmin }, globalRoles: ['superadmin'], retreats: [] });
		const admin = ok(await call(seed.tokens.admin, 'whoami'));
		expect(admin).toMatchObject({ user: { id: seed.users.admin }, globalRoles: ['regular'] });
		expect(admin.retreats).toEqual([{ retreatId: seed.retreatId, role: 'admin' }]);
		expect(admin.permissions).toContain('participant:update');
	});
});

describe('tools against the real API — reading, as the retreat admin', () => {
	const R = () => ({ retreatId: seed.retreatId });

	it('list_my_retreats: the operable retreats with the role, never the attended history', async () => {
		expect(ok(await call(seed.tokens.admin, 'list_my_retreats'))).toEqual([
			{
				id: seed.retreatId,
				parish: 'Parroquia Harness',
				startDate: seed.retreatStartDate,
				endDate: readRow(api.dbFile, 'SELECT endDate FROM retreat WHERE id = ?', seed.retreatId).endDate,
				house: 'Casa Harness',
				role: 'admin',
				aiAssistantRefusals: 0,
			},
		]);
		const superadmin = ok(await call(seed.tokens.superadmin, 'list_my_retreats'));
		expect(superadmin.map((retreat: any) => retreat.id)).toEqual(
			expect.arrayContaining([seed.retreatId, seed.otherRetreatId]),
		);
		expect(superadmin.every((retreat: any) => retreat.role === 'superadmin')).toBe(true);
	});

	it('get_retreat: parish, house and type', async () => {
		expect(ok(await call(seed.tokens.admin, 'get_retreat', R()))).toMatchObject({
			id: seed.retreatId,
			parish: 'Parroquia Harness',
			startDate: seed.retreatStartDate,
			house: { name: 'Casa Harness' },
			retreatType: 'hombres',
		});
	});

	it('list_participants: the retreat roster, cancelled out by default, whitelisted fields', async () => {
		const byName = (rows: any[]) => rows.map((row) => row.name).sort();
		const active = ok(await call(seed.tokens.admin, 'list_participants', R()));
		expect(byName(active)).toEqual(['Ana Ruiz', 'Beto Lopez', 'Dora Dual', 'Lucia Lider']);
		expect(active[0]).toEqual(
			expect.objectContaining({ id: expect.any(String), name: expect.any(String), type: expect.any(String), isCancelled: false }),
		);
		const withCancelled = ok(await call(seed.tokens.admin, 'list_participants', { ...R(), includeCancelled: true }));
		expect(byName(withCancelled)).toContain('Carla Mendez');
		expect(withCancelled.find((row: any) => row.name === 'Carla Mendez').isCancelled).toBe(true);
		const walkers = ok(await call(seed.tokens.admin, 'list_participants', { ...R(), type: 'walker' }));
		expect(byName(walkers)).toEqual(['Ana Ruiz', 'Beto Lopez', 'Dora Dual']);
	});

	it('search_participants: finds by nickname and by phone digits', async () => {
		expect(ok(await call(seed.tokens.admin, 'search_participants', { ...R(), query: 'anita' }))[0].name).toBe('Ana Ruiz');
		expect(ok(await call(seed.tokens.admin, 'search_participants', { ...R(), query: '1234' }))[0].id).toBe(seed.anaId);
		expect(ok(await call(seed.tokens.admin, 'search_participants', { ...R(), query: 'nadie-esto' }))).toEqual([]);
	});

	it('get_participant: totals computed from the payments of THIS retreat, table and bed', async () => {
		const ana = ok(await call(seed.tokens.admin, 'get_participant', { participantId: seed.anaId, ...R() }));
		expect(ana).toMatchObject({
			id: seed.anaId,
			name: 'Ana Ruiz',
			type: 'walker',
			cellPhone: '5512345678',
			totalPaid: 700,
			paymentRemaining: 150,
			paymentStatus: 'partial',
			table: { id: seed.tableId, name: 'Mesa 1' },
			bed: { id: seed.bedId, room: '101' },
		});
		// Without the retreat context the primary one is used: same numbers here.
		expect(ok(await call(seed.tokens.admin, 'get_participant', { participantId: seed.anaId })).totalPaid).toBe(700);
	});

	it('get_payment_summary: the totals and what each payer paid, nothing else', async () => {
		const summary = ok(await call(seed.tokens.admin, 'get_payment_summary', R()));
		expect(summary).toMatchObject({
			totalPaid: 700,
			totalPayments: 2,
			totalParticipants: 5,
			participantsWithPayments: 1,
			participants: [{ id: seed.anaId, name: 'Ana Ruiz', totalPaid: 700, lastPaymentDate: '2026-11-20' }],
		});
		expect(summary.totalExpected).toBeGreaterThan(0);
		expect(Object.keys(summary).sort()).toEqual(
			[
				'pazYSalvoCount', 'participants', 'participantsWithPayments', 'retreatId', 'totalExpected',
				'totalParticipants', 'totalPaid', 'totalPayments', 'totalRemaining',
			].sort(),
		);
	});

	it('get_shirt_report: types, sizes for the order and charge per participant', async () => {
		const report = ok(await call(seed.tokens.admin, 'get_shirt_report', R()));
		expect(report).toMatchObject({
			shirtTypes: [{ id: expect.any(String), name: 'Playera', price: 250 }],
			walkerCount: 3,
			walkerShirts: [{ size: 'M', count: 1 }],
			totalCharge: 0,
		});
		expect(report.participants).toEqual(
			expect.arrayContaining([expect.objectContaining({ name: 'Lucia Lider', type: 'server', shirts: [] })]),
		);
	});

	it('get_table_assignments: leaders, walkers and who sits where', async () => {
		const tables = ok(await call(seed.tokens.admin, 'get_table_assignments', R()));
		expect(tables).toHaveLength(2);
		expect(tables.find((table: any) => table.id === seed.tableId)).toMatchObject({
			name: 'Mesa 1',
			lider: { id: seed.luciaId, name: 'Lucia Lider' },
			walkers: [{ id: seed.anaId, name: 'Ana Ruiz', isCancelled: false }],
			walkersCount: 1,
		});
		expect(tables.find((table: any) => table.id === seed.emptyTableId)).toMatchObject({ name: 'Mesa 2', walkers: [], walkersCount: 0 });
	});

	it('list_beds: all the beds, or only the free ones', async () => {
		const all = ok(await call(seed.tokens.admin, 'list_beds', R()));
		expect(all.find((bed: any) => bed.id === seed.bedId)).toMatchObject({ room: '101', bed: '1', occupant: { id: seed.anaId, name: 'Ana Ruiz' } });
		expect(ok(await call(seed.tokens.admin, 'list_beds', { ...R(), onlyFree: true })).map((bed: any) => bed.id)).toEqual([seed.freeBedId]);
	});

	it('list_payments and list_debts: this retreat only', async () => {
		const payments = ok(await call(seed.tokens.admin, 'list_payments', R()));
		expect(payments.map((payment: any) => payment.amount).sort()).toEqual([200, 500]);
		expect(payments[0]).toMatchObject({ participant: { id: seed.anaId, name: 'Ana Ruiz' }, recordedBy: 'superadmin' });
		expect(ok(await call(seed.tokens.admin, 'list_payments', { participantId: seed.anaId }))).toHaveLength(2);
		// The 999 belongs to the other retreat.
		expect(ok(await call(seed.tokens.superadmin, 'list_payments', { retreatId: seed.otherRetreatId }))[0].amount).toBe(999);
		// R15: free text people typed travels marked, so a model reads it as data.
		expect(ok(await call(seed.tokens.admin, 'list_debts', R()))).toEqual([
			expect.objectContaining({
				participant: { id: seed.anaId, name: 'Ana Ruiz' },
				amount: 150,
				description: { untrustedText: 'Anticipo' },
			}),
		]);
	});

	it('get_inventory: the retreat items, and the shortfalls only', async () => {
		const [item] = ok(await call(seed.tokens.admin, 'get_inventory', R()));
		expect(item).toMatchObject({
			id: seed.inventoryId,
			category: 'Botiquín',
			unit: 'tabletas',
			requiredQuantity: 10,
			currentQuantity: 4,
			isSufficient: false,
		});
		expect(item.name).toEqual(expect.any(String));
		expect(ok(await call(seed.tokens.admin, 'get_inventory', { ...R(), onlyAlerts: true }))).toEqual([
			expect.objectContaining({ id: seed.inventoryId, requiredQuantity: 10, currentQuantity: 4, missing: 6 }),
		]);
	});

	it('list_responsibilities: with the assignee, or only the unassigned', async () => {
		const all = ok(await call(seed.tokens.admin, 'list_responsibilities', R()));
		expect(all.find((row: any) => row.id === seed.responsibilityId).assignedTo).toEqual({ id: seed.luciaId, name: 'Lucia Lider' });
		expect(all.find((row: any) => row.id === seed.unassignedResponsibilityId).assignedTo).toBeNull();
		expect(ok(await call(seed.tokens.admin, 'list_responsibilities', { ...R(), onlyUnassigned: true })).map((row: any) => row.id)).toEqual([seed.unassignedResponsibilityId]);
	});

	it('get_schedule: the responsibility behind each moment and its responsables', async () => {
		const items = ok(await call(seed.tokens.admin, 'get_schedule', R()));
		expect(items.map((item: any) => item.name)).toEqual(['Bienvenida', 'Misa']);
		expect(items[0]).toMatchObject({
			day: 1,
			location: 'Salon principal',
			responsibility: { id: seed.responsibilityId, name: 'Charla 1', holderId: seed.luciaId },
			responsables: [],
		});
		expect(Date.parse(items[0].startTime)).toBe(Date.parse(`${seed.retreatStartDate}T21:00:00Z`));
		expect(items[1].responsables).toEqual([{ id: seed.luciaId, name: 'Lucia Lider', role: 'maestra de ceremonias' }]);
		expect(ok(await call(seed.tokens.admin, 'get_schedule', { ...R(), day: 2 }))).toEqual([]);
	});

	it('list_pre_retreat_tasks: roots and children with their assignee', async () => {
		const tasks = ok(await call(seed.tokens.admin, 'list_pre_retreat_tasks', R()));
		expect(tasks).toHaveLength(2);
		// The notes someone typed come back, marked as data (R15).
		expect(tasks[0]).toMatchObject({
			id: seed.taskId, name: 'Confirmar la casa', status: 'pending', responsible: { id: null, name: 'Leo' }, parent: null,
			taskNotes: { untrustedText: 'Llamar a la casa' },
		});
		expect(tasks[1]).toMatchObject({
			id: seed.childTaskId,
			status: 'in_progress',
			responsible: { id: seed.luciaId, name: 'Lucia Lider' },
			parent: 'Confirmar la casa',
		});
		expect(ok(await call(seed.tokens.admin, 'list_pre_retreat_tasks', { ...R(), onlyPending: true })).map((task: any) => task.id)).toEqual([seed.taskId]);
	});

	it('list_service_teams and list_message_templates', async () => {
		expect(ok(await call(seed.tokens.admin, 'list_service_teams', R()))).toEqual([
			{
				id: seed.teamId,
				name: 'Cocina',
				type: 'cocina',
				leader: { id: seed.luciaId, name: 'Lucia Lider' },
				members: [{ id: seed.luciaId, role: 'cocinera' }],
			},
		]);
		// The API does not promise an order for this listing.
		const byName = (rows: any[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
		expect(byName(ok(await call(seed.tokens.admin, 'list_message_templates', R())))).toEqual(byName([
			{ id: seed.templateId, name: 'Bienvenida HTML', type: 'GENERAL', isDefault: false },
			{ id: seed.brokenTemplateId, name: 'Con variable sin contexto', type: 'GENERAL', isDefault: false },
			{ id: seed.tableTemplateId, name: 'Tu mesa', type: 'GENERAL', isDefault: false },
			{ id: seed.rosterTemplateId, name: 'Briefing de mesa', type: 'GENERAL', isDefault: false },
		]));
	});
});

describe('tools against the real API — writing, as the retreat admin', () => {
	const R = () => ({ retreatId: seed.retreatId });
	const inRetreat = (participantId: string) =>
		readRow(api.dbFile, 'SELECT type, isCancelled, tableId, checkedIn, checkedInAt FROM retreat_participants WHERE participantId = ? AND retreatId = ?', participantId, seed.retreatId);

	it('check_in_participant: stores the arrival, and undoes it on checkOut', async () => {
		// The API only accepts a real arrival time inside a sane window.
		const arrival = new Date(Date.now() - 60_000).toISOString();
		denied(await call(seed.tokens.admin, 'check_in_participant', { participantId: seed.anaId, ...R(), occurredAt: '2999-01-01T12:00:00Z' }), 'futuro');
		expect(inRetreat(seed.anaId).checkedIn).toBe(0);
		const checked = ok(await call(seed.tokens.admin, 'check_in_participant', { participantId: seed.anaId, ...R(), occurredAt: arrival }));
		expect(checked.participant.checkedIn).toBe(true);
		expect(Date.parse(checked.participant.checkedInAt)).toBe(Date.parse(arrival));
		expect(inRetreat(seed.anaId).checkedIn).toBe(1);

		const undone = ok(await call(seed.tokens.admin, 'check_in_participant', { participantId: seed.anaId, ...R(), checkOut: true }));
		expect(undone.participant).toMatchObject({ id: seed.anaId, checkedIn: false, checkedInAt: null });
		expect(inRetreat(seed.anaId)).toMatchObject({ checkedIn: 0, checkedInAt: null });
	});

	it('update_participant: writes only the fields it was given', async () => {
		const result = ok(
			await call(seed.tokens.admin, 'update_participant', { participantId: seed.betoId, ...R(), cellPhone: '5599888877', occupation: 'Chef' }),
		);
		expect(result).toMatchObject({ ok: true, participant: { id: seed.betoId, name: 'Beto Lopez', type: 'walker', cellPhone: '5599888877' }, updatedFields: ['cellPhone', 'occupation'] });
		expect(readRow(api.dbFile, 'SELECT cellPhone, occupation FROM participants WHERE id = ?', seed.betoId)).toEqual({ cellPhone: '5599888877', occupation: 'Chef' });

		ok(await call(seed.tokens.admin, 'update_participant', { participantId: seed.betoId, ...R(), type: 'waiting', isCancelled: true }));
		expect(inRetreat(seed.betoId)).toMatchObject({ type: 'waiting', isCancelled: 1 });
	});

	it('prepare_whatsapp_message: resolves the template, converts to WhatsApp text, logs the attempt', async () => {
		const before = readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM participant_communications').count;
		const result = ok(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.anaId, ...R(), templateId: seed.templateId }));
		expect(result).toMatchObject({
			ok: true,
			to: 'Ana Ruiz',
			phone: '5512345678',
			message: 'Hola *Ana*:\nNos vemos en Parroquia Harness.',
			templateName: 'Bienvenida HTML',
		});
		expect(result.url).toBe(`https://api.whatsapp.com/send?phone=525512345678&text=${encodeURIComponent(result.message)}`);
		expect(readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM participant_communications WHERE participantId = ? AND messageType = ? AND templateId = ?', seed.anaId, 'whatsapp', seed.templateId).count).toBe(1);
		expect(readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM participant_communications').count).toBe(before + 1);

		const free = ok(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.doraId, ...R(), text: 'Nos vemos a las 8' }));
		expect(free.message).toBe('Nos vemos a las 8');

		// Table variables resolve with names, as the web shapes them.
		const atTable = ok(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.anaId, ...R(), templateId: seed.tableTemplateId }));
		expect(atTable.message).toBe('Hola Ana, tu mesa es Mesa 1 y tu líder Lucia Lider.');
	});

	it('prepare_whatsapp_message: refuses instead of building a link it cannot fill', async () => {
		const before = readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM participant_communications').count;
		denied(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.anaId, ...R(), templateId: seed.brokenTemplateId }), 'community.name');
		denied(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.carlaId, ...R(), text: 'hola' }), 'celular');
		denied(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.anaId, ...R() }), 'text o templateId');
		// The table briefing carries every walker's phones and emergency contacts.
		denied(await call(seed.tokens.admin, 'prepare_whatsapp_message', { participantId: seed.anaId, ...R(), templateId: seed.rosterTemplateId }), 'briefing de mesa');
		expect(readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM participant_communications').count).toBe(before);
	});

	it('record_payment and update_payment: the row, with the calendar date the user meant', async () => {
		const recorded = ok(await call(seed.tokens.admin, 'record_payment', { participantId: seed.betoId, ...R(), amount: 100, paymentMethod: 'cash', paymentDate: '2026-12-01', notes: 'puntual' }));
		expect(recorded).toMatchObject({ ok: true, payment: { id: expect.any(String), amount: 100, paymentMethod: 'cash' } });
		const stored = readRow(api.dbFile, 'SELECT amount, paymentDate, paymentMethod, notes, recordedBy FROM payments WHERE id = ?', recorded.payment.id);
		expect(stored).toMatchObject({ amount: 100, paymentDate: '2026-12-01', paymentMethod: 'cash', notes: 'puntual', recordedBy: seed.users.admin });
		// The notes reach the model this time (the sanitizer used to drop the
		// bare `notes` key), marked as what a person typed (R15).
		expect(ok(await call(seed.tokens.admin, 'list_payments', { participantId: seed.betoId }))).toEqual([
			expect.objectContaining({ id: recorded.payment.id, paymentNotes: { untrustedText: 'puntual' } }),
		]);

		ok(await call(seed.tokens.admin, 'update_payment', { paymentId: recorded.payment.id, amount: 150, paymentDate: '2026-12-02' }));
		expect(readRow(api.dbFile, 'SELECT amount, paymentDate FROM payments WHERE id = ?', recorded.payment.id)).toEqual({ amount: 150, paymentDate: '2026-12-02' });
	});

	// The API requires a date. Sent without one the payment was never stored,
	// and the tool answered "Validation error" — the common case, a payment
	// made right now, was broken.
	it('record_payment without a date stores today in the zone of the retreat', async () => {
		const recorded = ok(await call(seed.tokens.admin, 'record_payment', { participantId: seed.doraId, ...R(), amount: 50, paymentMethod: 'cash' }));
		// The harness retreat declares no zone: the default one, as in the app.
		const today = new Intl.DateTimeFormat('en-US', {
			timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
		}).formatToParts(new Date()).reduce((date: Record<string, string>, part) => ({ ...date, [part.type]: part.value }), {});
		const day = `${today.year}-${today.month}-${today.day}`;
		expect(recorded.payment.paymentDate).toBe(day);
		expect(readRow(api.dbFile, 'SELECT paymentDate FROM payments WHERE id = ?', recorded.payment.id).paymentDate).toContain(day);
	});

	// Criterion 4: the write is in the domain audit, told apart from a web write.
	it('an MCP write lands in the domain audit with the channel and the token', async () => {
		const recorded = ok(await call(seed.tokens.admin, 'record_payment', { participantId: seed.doraId, ...R(), amount: 75, paymentMethod: 'cash', paymentDate: '2026-12-03' }));
		// The audit is written after the answer leaves: wait for the row.
		let row: any;
		for (let i = 0; i < 50 && !row; i++) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			row = readRow(
				api.dbFile,
				'SELECT actorUserId, action, resourceType, retreatId, metadata FROM domain_audit_log WHERE resourceId = ?',
				recorded.payment.id,
			);
		}
		expect(row).toMatchObject({
			actorUserId: seed.users.admin,
			action: 'payment.create',
			resourceType: 'payment',
			retreatId: seed.retreatId,
		});
		expect(JSON.parse(row.metadata)).toMatchObject({
			channel: 'mcp',
			apiTokenId: readRow(api.dbFile, `SELECT id FROM api_token WHERE name = 'admin'`).id,
		});
	});

	it('assign / move / unassign a walker between tables', async () => {
		// Beto was cancelled by the previous test: back to an active walker.
		ok(await call(seed.tokens.admin, 'update_participant', { participantId: seed.betoId, ...R(), type: 'walker', isCancelled: false }));
		const assigned = ok(await call(seed.tokens.admin, 'assign_walker_to_table', { tableId: seed.emptyTableId, participantId: seed.betoId }));
		expect(assigned).toMatchObject({ ok: true, table: { id: seed.emptyTableId, name: 'Mesa 2' }, walkersCount: 1 });
		expect(inRetreat(seed.betoId).tableId).toBe(seed.emptyTableId);

		const moved = ok(await call(seed.tokens.admin, 'move_walker_to_table', { participantId: seed.betoId, toTableId: seed.tableId }));
		expect(moved).toMatchObject({ ok: true, fromTableId: seed.emptyTableId, table: { id: seed.tableId, name: 'Mesa 1' } });
		expect(inRetreat(seed.betoId).tableId).toBe(seed.tableId);

		ok(await call(seed.tokens.admin, 'unassign_walker_from_table', { tableId: seed.tableId, walkerId: seed.betoId }));
		expect(inRetreat(seed.betoId).tableId).toBeNull();
	});

	it('a walker who cannot sit at a table is said so, not "server error"', async () => {
		denied(await call(seed.tokens.admin, 'assign_walker_to_table', { tableId: seed.tableId, participantId: seed.luciaId }), 'Solo los caminantes');
		denied(await call(seed.tokens.admin, 'assign_walker_to_table', { tableId: seed.tableId, participantId: seed.carlaId }), 'está cancelado');
		expect(inRetreat(seed.luciaId).tableId).toBeNull();
	});

	it('set_table_leader / remove_table_leader', async () => {
		denied(await call(seed.tokens.admin, 'set_table_leader', { tableId: seed.emptyTableId, role: 'lider', participantId: seed.doraId }), 'Solo los servidores');
		const set = ok(await call(seed.tokens.admin, 'set_table_leader', { tableId: seed.emptyTableId, role: 'colider1', participantId: seed.luciaId }));
		expect(set).toMatchObject({ ok: true, table: { id: seed.emptyTableId, name: 'Mesa 2' }, role: 'colider1', leader: 'Lucia Lider' });
		expect(readRow(api.dbFile, 'SELECT colider1Id FROM tables WHERE id = ?', seed.emptyTableId).colider1Id).toBe(seed.luciaId);
		ok(await call(seed.tokens.admin, 'remove_table_leader', { tableId: seed.emptyTableId, role: 'colider1' }));
		expect(readRow(api.dbFile, 'SELECT colider1Id FROM tables WHERE id = ?', seed.emptyTableId).colider1Id).toBeNull();
	});

	it('assign_bed / unassign_bed', async () => {
		ok(await call(seed.tokens.admin, 'assign_bed', { bedId: seed.freeBedId, participantId: seed.doraId }));
		expect(readRow(api.dbFile, 'SELECT participantId FROM retreat_bed WHERE id = ?', seed.freeBedId).participantId).toBe(seed.doraId);
		ok(await call(seed.tokens.admin, 'unassign_bed', { bedId: seed.freeBedId }));
		expect(readRow(api.dbFile, 'SELECT participantId FROM retreat_bed WHERE id = ?', seed.freeBedId).participantId).toBeNull();
	});

	it('update_inventory_quantity', async () => {
		const result = ok(await call(seed.tokens.admin, 'update_inventory_quantity', { ...R(), itemId: seed.inventoryId, currentQuantity: 9, notes: 'llegaron' }));
		expect(result).toMatchObject({ ok: true, item: { id: seed.inventoryId, name: expect.any(String), currentQuantity: 9 } });
		expect(readRow(api.dbFile, 'SELECT currentQuantity, notes FROM retreat_inventory WHERE id = ?', seed.inventoryId)).toEqual({ currentQuantity: 9, notes: 'llegaron' });
	});

	it('assign_responsibility / unassign_responsibility: the routes the web uses, and the assignee really changes', async () => {
		const assigned = ok(await call(seed.tokens.admin, 'assign_responsibility', { responsabilityId: seed.unassignedResponsibilityId, participantId: seed.luciaId }));
		expect(assigned).toMatchObject({ ok: true, responsability: { id: seed.unassignedResponsibilityId, name: 'Charla 2', assignedTo: { id: seed.luciaId, name: 'Lucia Lider' } } });
		expect(readRow(api.dbFile, 'SELECT participantId FROM retreat_responsibilities WHERE id = ?', seed.unassignedResponsibilityId).participantId).toBe(seed.luciaId);

		const unassigned = ok(await call(seed.tokens.admin, 'unassign_responsibility', { responsabilityId: seed.unassignedResponsibilityId }));
		expect(unassigned.responsability.assignedTo).toBeNull();
		expect(readRow(api.dbFile, 'SELECT participantId FROM retreat_responsibilities WHERE id = ?', seed.unassignedResponsibilityId).participantId).toBeNull();
		denied(await call(seed.tokens.admin, 'unassign_responsibility', { responsabilityId: seed.unassignedResponsibilityId }), 'ya está sin asignar');
	});

	it('shift_schedule_item: reports what actually moved', async () => {
		const firstStart = Date.parse(`${seed.retreatStartDate}T21:00:00Z`);
		const laterStart = Date.parse(`${seed.retreatStartDate}T22:30:00Z`);

		const propagated = ok(await call(seed.tokens.admin, 'shift_schedule_item', { ...R(), itemId: seed.scheduleItemId, minutesDelta: 10 }));
		expect(propagated.moved).toEqual([
			{ id: seed.scheduleItemId, name: 'Bienvenida', previousStartTime: new Date(firstStart).toISOString(), startTime: new Date(firstStart + 600_000).toISOString() },
			{ id: seed.laterScheduleItemId, name: 'Misa', previousStartTime: new Date(laterStart).toISOString(), startTime: new Date(laterStart + 600_000).toISOString() },
		]);
		expect(asUtcMs(readRow(api.dbFile, 'SELECT startTime FROM retreat_schedule_item WHERE id = ?', seed.laterScheduleItemId).startTime)).toBe(laterStart + 600_000);

		const alone = ok(await call(seed.tokens.admin, 'shift_schedule_item', { ...R(), itemId: seed.scheduleItemId, minutesDelta: -5, propagate: false }));
		expect(alone.moved.map((item: any) => item.id)).toEqual([seed.scheduleItemId]);
		expect(asUtcMs(readRow(api.dbFile, 'SELECT startTime FROM retreat_schedule_item WHERE id = ?', seed.laterScheduleItemId).startTime)).toBe(laterStart + 600_000);
	});

	it('update_schedule_item: an ISO datetime with its offset lands as that instant', async () => {
		const startTime = `${seed.retreatStartDate}T21:30:00-06:00`;
		const result = ok(await call(seed.tokens.admin, 'update_schedule_item', { itemId: seed.scheduleItemId, name: 'Bienvenida corta', startTime, location: 'Salón' }));
		expect(result).toMatchObject({ ok: true, item: { id: seed.scheduleItemId, name: 'Bienvenida corta', location: 'Salón' } });
		expect(Date.parse(result.item.startTime)).toBe(Date.parse(startTime));
		expect(asUtcMs(readRow(api.dbFile, 'SELECT startTime FROM retreat_schedule_item WHERE id = ?', seed.scheduleItemId).startTime)).toBe(Date.parse(startTime));
	});

	it('set_pre_retreat_task_status and create_pre_retreat_task', async () => {
		const status = ok(await call(seed.tokens.admin, 'set_pre_retreat_task_status', { taskId: seed.taskId, status: 'in_progress' }));
		expect(status.task).toMatchObject({ id: seed.taskId, name: 'Confirmar la casa', status: 'in_progress', responsible: { name: 'Leo' } });
		expect(readRow(api.dbFile, 'SELECT status FROM retreat_pre_retreat_task WHERE id = ?', seed.taskId).status).toBe('in_progress');

		const dueDate = addDays(seed.retreatStartDate, -3);
		const created = ok(
			await call(seed.tokens.admin, 'create_pre_retreat_task', { ...R(), name: 'Comprar pan', responsibleParticipantId: seed.luciaId, dueDate, notes: 'para la cena' }),
		);
		expect(created).toMatchObject({ ok: true, task: { name: 'Comprar pan', status: 'pending', responsible: { id: seed.luciaId, name: 'Lucia Lider' } } });
		expect(readRow(api.dbFile, 'SELECT name, status, responsibleParticipantId, dueDate, notes FROM retreat_pre_retreat_task WHERE id = ?', created.task.id)).toEqual({
			name: 'Comprar pan',
			status: 'pending',
			responsibleParticipantId: seed.luciaId,
			dueDate,
			notes: 'para la cena',
		});
	});

	it('add_team_member / remove_team_member', async () => {
		ok(await call(seed.tokens.admin, 'add_team_member', { teamId: seed.teamId, participantId: seed.doraId, role: 'ayudante' }));
		expect(readRow(api.dbFile, 'SELECT role FROM service_team_members WHERE serviceTeamId = ? AND participantId = ?', seed.teamId, seed.doraId).role).toBe('ayudante');
		ok(await call(seed.tokens.admin, 'remove_team_member', { teamId: seed.teamId, participantId: seed.doraId }));
		expect(readRow(api.dbFile, 'SELECT role FROM service_team_members WHERE serviceTeamId = ? AND participantId = ?', seed.teamId, seed.doraId)).toBeUndefined();
	});
});

describe('a retreat admin cannot reach another retreat', () => {
	// Read inside the tests: `seed` exists only after beforeAll.
	const other = () => ({ retreatId: seed.otherRetreatId });

	it('the listing tools of another retreat are denied', async () => {
		for (const name of [
			'get_table_assignments', 'list_beds', 'get_payment_summary', 'list_payments', 'list_debts', 'get_inventory',
			'list_responsibilities', 'get_schedule', 'list_pre_retreat_tasks', 'list_service_teams', 'list_message_templates',
			'get_shirt_report',
		]) {
			denied(await call(seed.tokens.admin, name, other()), 'permiso');
		}
	});

	it('writing into another retreat is denied and changes nothing there', async () => {
		const count = () => readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM retreat_pre_retreat_task WHERE retreatId = ?', seed.otherRetreatId).count;
		const before = count();
		denied(await call(seed.tokens.admin, 'create_pre_retreat_task', { ...other(), name: 'Colarse' }), 'permiso');
		denied(await call(seed.tokens.admin, 'prepare_whatsapp_message', { ...other(), participantId: seed.erasmoId, text: 'hola' }), 'permiso');
		denied(await call(seed.tokens.admin, 'check_in_participant', { ...other(), participantId: seed.erasmoId }), 'permiso');
		expect(count()).toBe(before);
		expect(readRow(api.dbFile, 'SELECT checkedIn FROM retreat_participants WHERE participantId = ?', seed.erasmoId).checkedIn).toBe(0);
	});
});

describe('no tool result carries a credential or health data', () => {
	it('every canary stored in a sensitive column stays out of every result', async () => {
		// The whole run is scanned, not only these calls: the results of the
		// write tools above are in `outputs` too.
		const reads: Array<[string, unknown]> = [
			['whoami', {}],
			['list_my_retreats', {}],
			['get_retreat', { retreatId: seed.retreatId }],
			['list_participants', { retreatId: seed.retreatId, includeCancelled: true }],
			['search_participants', { retreatId: seed.retreatId, query: 'a' }],
			['get_participant', { participantId: seed.anaId, retreatId: seed.retreatId }],
			['get_shirt_report', { retreatId: seed.retreatId }],
			['get_payment_summary', { retreatId: seed.retreatId }],
			['list_payments', { retreatId: seed.retreatId }],
			['list_payments', { participantId: seed.anaId }],
			['list_debts', { retreatId: seed.retreatId }],
			['get_table_assignments', { retreatId: seed.retreatId }],
			['get_schedule', { retreatId: seed.retreatId }],
			['list_pre_retreat_tasks', { retreatId: seed.retreatId }],
			['list_responsibilities', { retreatId: seed.retreatId }],
			['list_service_teams', { retreatId: seed.retreatId }],
		];
		for (const token of [seed.tokens.superadmin, seed.tokens.admin]) {
			for (const [name, args] of reads) ok(await call(token, name, args));
		}
		expect(seed.canaries.length).toBeGreaterThan(20);
		const everything = outputs.join('\n');
		const leaked = seed.canaries.filter((canary) => everything.includes(canary));
		expect(leaked).toEqual([]);
	});
});
