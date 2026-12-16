/**
 * END-TO-END (specs/mcp-server, A8): a person who refused the AI assistant
 * takes every retreat they are in out of the assistant's reach. The REAL API
 * bundle on the harness database, every tool of the catalog against the real
 * REST routes — the refusal is enforced beside retreat authorization, so this
 * is what proves no route the tools use forgot it.
 */
import Database from 'better-sqlite3';
import request from 'supertest';
import { allTools } from '@/mcp/toolRegistry';
import '@/mcp/tools';
import { HarnessApi, startHarnessApi } from './helpers/harness';
import { HarnessSeed, execRow, readRow, seedHarness } from './helpers/harnessSeed';

jest.setTimeout(300_000);

let api: HarnessApi;
let seed: HarnessSeed;

const REFUSAL = 'no se puede operar desde el asistente';

const rpc = (token: string, name: string, args: unknown) =>
	request(api.base)
		.post('/api/mcp')
		.set('Authorization', `Bearer ${token}`)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json, text/event-stream')
		.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

/** Errors and legacy revisions answer SSE-framed; results answer JSON. */
const envelopeOf = (res: request.Response): any =>
	res.body?.result || res.body?.error
		? res.body
		: JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);

async function call(token: string, name: string, args: unknown): Promise<{ isError: boolean; text: string; json: any }> {
	const envelope = envelopeOf(await rpc(token, name, args));
	const result = envelope.result ?? envelope.error;
	const text: string = result?.content?.[0]?.text ?? '';
	let json: any;
	try {
		json = JSON.parse(text);
	} catch {
		json = undefined;
	}
	return { isError: Boolean(envelope.error) || result?.isError === true, text, json };
}

/** The tools that never touch a retreat: a refusal does not reach them. */
const SESSION_TOOLS = ['whoami', 'list_my_retreats', 'get_retreat'];

/** What the tools could change: identical before and after a run of refusals. */
const PROTECTED_TABLES = [
	'participants',
	'retreat_participants',
	'payments',
	'participant_debts',
	'retreat_bed',
	'tables',
	'service_team_members',
	'retreat_responsibilities',
	'retreat_schedule_item',
	'retreat_pre_retreat_task',
	'retreat_inventory',
	'participant_communications',
];

function fingerprint(dbFile: string): string {
	const db = new Database(dbFile, { readonly: true });
	try {
		return PROTECTED_TABLES.map((table) => `${table}:${JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY id`).all())}`).join('\n');
	} finally {
		db.close();
	}
}

const optOut = (participantId: string, refused: boolean) =>
	execRow(api.dbFile, 'UPDATE participants SET aiAssistantOptOut = ? WHERE id = ?', refused ? 1 : 0, participantId);

beforeAll(async () => {
	api = await startHarnessApi();
	seed = seedHarness(api.dbFile);
});

afterAll(async () => {
	await api.stop();
});

describe('a retreat where someone refused the assistant (A8)', () => {
	const R = () => ({ retreatId: seed.retreatId });
	const now = () => new Date(Date.now() - 60_000).toISOString();

	/** Valid arguments for every tool, on the harness retreat. */
	const calls = (): Record<string, unknown> => ({
		whoami: {},
		list_my_retreats: {},
		get_retreat: R(),
		list_participants: R(),
		search_participants: { ...R(), query: 'a' },
		get_participant: { participantId: seed.anaId, ...R() },
		get_shirt_report: R(),
		get_payment_summary: R(),
		list_payments: R(),
		list_debts: R(),
		get_table_assignments: R(),
		list_beds: R(),
		get_inventory: R(),
		list_responsibilities: R(),
		get_schedule: R(),
		list_pre_retreat_tasks: R(),
		list_service_teams: R(),
		list_message_templates: R(),
		update_participant: { participantId: seed.betoId, ...R(), cellPhone: '5599888877' },
		check_in_participant: { participantId: seed.anaId, ...R(), occurredAt: now() },
		prepare_whatsapp_message: { participantId: seed.anaId, ...R(), templateId: seed.templateId },
		record_payment: { participantId: seed.betoId, ...R(), amount: 100, paymentMethod: 'cash', paymentDate: '2026-12-01' },
		assign_bed: { bedId: seed.freeBedId, participantId: seed.doraId },
		unassign_bed: { bedId: seed.bedId },
		update_inventory_quantity: { ...R(), itemId: seed.inventoryId, currentQuantity: 9 },
		assign_responsibility: { responsabilityId: seed.unassignedResponsibilityId, participantId: seed.luciaId },
		unassign_responsibility: { responsabilityId: seed.responsibilityId },
		update_schedule_item: { itemId: seed.scheduleItemId, name: 'Bienvenida corta' },
		shift_schedule_item: { ...R(), itemId: seed.scheduleItemId, minutesDelta: 10 },
		assign_walker_to_table: { tableId: seed.emptyTableId, participantId: seed.betoId },
		unassign_walker_from_table: { tableId: seed.tableId, walkerId: seed.anaId },
		move_walker_to_table: { participantId: seed.betoId, toTableId: seed.tableId },
		set_table_leader: { tableId: seed.emptyTableId, role: 'colider1', participantId: seed.luciaId },
		remove_table_leader: { tableId: seed.tableId, role: 'lider' },
		set_pre_retreat_task_status: { taskId: seed.taskId, status: 'in_progress' },
		create_pre_retreat_task: { ...R(), name: 'Comprar pan' },
		add_team_member: { teamId: seed.teamId, participantId: seed.doraId, role: 'ayudante' },
		remove_team_member: { teamId: seed.teamId, participantId: seed.luciaId },
	});

	it('the matrix covers the whole catalog: a new tool cannot skip the refusal test', () => {
		const args = calls();
		args.update_payment = { paymentId: readRow(api.dbFile, 'SELECT id FROM payments WHERE participantId = ? AND retreatId = ?', seed.anaId, seed.retreatId).id, amount: 150 };
		expect(Object.keys(args).sort()).toEqual(allTools().map((tool) => tool.name).sort());
	});

	it('before any refusal, every tool works on the retreat with these arguments', async () => {
		const args = calls();
		args.update_payment = { paymentId: readRow(api.dbFile, 'SELECT id FROM payments WHERE participantId = ? AND retreatId = ?', seed.anaId, seed.retreatId).id, amount: 150 };
		const failures: string[] = [];
		for (const [name, toolArgs] of Object.entries(args)) {
			const result = await call(seed.tokens.admin, name, toolArgs);
			if (result.isError) failures.push(`${name}: ${result.text}`);
		}
		expect(failures).toEqual([]);
	});

	it('one refusal closes the retreat to every tool, reads and writes, and changes nothing', async () => {
		optOut(seed.anaId, true);
		const args = calls();
		const before = fingerprint(api.dbFile);
		const leaks: string[] = [];
		for (const [name, toolArgs] of Object.entries(args)) {
			if (SESSION_TOOLS.includes(name)) continue;
			const result = await call(seed.tokens.admin, name, toolArgs);
			// Collected, not asserted one by one: one run lists every route that forgot.
			if (!result.isError || !result.text.includes(REFUSAL)) leaks.push(`${name}: ${result.text.slice(0, 200)}`);
		}
		// Read by participant instead of by retreat: the route filters rows by
		// retreat, so it takes the refusal through another door.
		const byParticipant = await call(seed.tokens.admin, 'list_payments', { participantId: seed.anaId });
		if (!byParticipant.isError || !byParticipant.text.includes(REFUSAL)) leaks.push(`list_payments by participant: ${byParticipant.text.slice(0, 200)}`);
		expect(leaks).toEqual([]);
		expect(fingerprint(api.dbFile)).toBe(before);
		optOut(seed.anaId, false);
	});

	it('the refusal reaches the superadmin too', async () => {
		optOut(seed.anaId, true);
		const result = await call(seed.tokens.superadmin, 'list_participants', R());
		expect(result.isError).toBe(true);
		expect(result.text).toContain(REFUSAL);
		optOut(seed.anaId, false);
	});

	it('the retreat listings keep working and say why the others refuse', async () => {
		optOut(seed.anaId, true);
		const retreat = await call(seed.tokens.admin, 'get_retreat', R());
		expect(retreat.isError).toBe(false);
		expect(retreat.json.aiAssistantRefusals).toBe(1);
		const mine = await call(seed.tokens.admin, 'list_my_retreats', {});
		expect(mine.isError).toBe(false);
		expect(mine.json.map((retreat: any) => retreat.aiAssistantRefusals)).toEqual([1]);
		optOut(seed.anaId, false);
		expect((await call(seed.tokens.admin, 'get_retreat', R())).json.aiAssistantRefusals).toBe(0);
	});

	it('the refusal follows the person into every retreat they are in', async () => {
		// Dora walks in one retreat and serves in the other.
		optOut(seed.doraId, true);
		for (const retreatId of [seed.retreatId, seed.otherRetreatId]) {
			const result = await call(seed.tokens.superadmin, 'list_beds', { retreatId });
			expect(result.isError).toBe(true);
			expect(result.text).toContain(REFUSAL);
		}
		// The other retreat's own admin never admitted Ana: only Dora closes it.
		optOut(seed.doraId, false);
		expect((await call(seed.tokens.superadmin, 'list_beds', { retreatId: seed.otherRetreatId })).isError).toBe(false);
	});

	it('a tool cannot lift a refusal: only the web can', async () => {
		optOut(seed.anaId, true);
		const result = await call(seed.tokens.admin, 'update_participant', { participantId: seed.anaId, ...R(), aiAssistantOptOut: false });
		expect(result.isError).toBe(true);
		expect(result.text).toContain(REFUSAL);
		expect(readRow(api.dbFile, 'SELECT aiAssistantOptOut FROM participants WHERE id = ?', seed.anaId).aiAssistantOptOut).toBe(1);
		// Lifted from the web (here: straight into the database): the retreat is back.
		optOut(seed.anaId, false);
		const back = await call(seed.tokens.admin, 'list_participants', R());
		expect(back.isError).toBe(false);
	});
});
