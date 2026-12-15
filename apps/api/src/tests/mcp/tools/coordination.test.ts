/**
 * Contract tests for the coordination tools (responsibilities, schedule,
 * tasks, teams) and the WhatsApp-assisted pair, against the fake ApiClient.
 * The routes themselves are exercised end to end in harness.setup.test.ts.
 */
import { allTools } from '../../../mcp/toolRegistry';
import '../../../mcp/tools/responsibilities-write';
import '../../../mcp/tools/schedule-write';
import '../../../mcp/tools/tasks-write';
import '../../../mcp/tools/teams-write';
import '../../../mcp/tools/whatsapp';
import { fakeApiClient } from '../helpers/fakeApiClient';

const byName = (name: string) => {
	const def = allTools().find((t: any) => t.name === name);
	if (!def) throw new Error(`tool ${name} not registered`);
	return def;
};

const writes = (api: ReturnType<typeof fakeApiClient>) =>
	api.calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`);

const ANA = {
	id: 'p-1', firstName: 'Ana', lastName: 'Ruiz', cellPhone: '5512345678', retreatId: 'r-1', country: 'MX',
};

describe('coordination tools', () => {
	it('registers the 8 coordination tools with unique names', () => {
		const names = allTools().map((t: any) => t.name);
		for (const name of [
			'assign_responsibility', 'unassign_responsibility',
			'update_schedule_item', 'shift_schedule_item',
			'set_pre_retreat_task_status', 'create_pre_retreat_task',
			'add_team_member', 'remove_team_member',
		]) {
			expect(names).toContain(name);
		}
	});

	it('assign_responsibility posts to the route the web uses', async () => {
		const api = fakeApiClient({
			'/responsibilities/r-1/assign': { id: 'r-1', name: 'Charla 1', participant: { id: 'p1', firstName: 'A', lastName: 'B' } },
		});
		const result = (await byName('assign_responsibility').handler({ responsabilityId: 'r-1', participantId: 'p1' }, api)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/responsibilities/r-1/assign', body: { participantId: 'p1' } });
		expect(result).toEqual({ ok: true, responsability: { id: 'r-1', name: 'Charla 1', assignedTo: { id: 'p1', name: 'A B' } } });
		// Not the legacy router: its permissions are granted to no role, so it answers 403 for everyone.
		expect(api.calls[0].path).not.toContain('retreat-responsibilities');
	});

	it('assign_responsibility reports the id it sent when the route does not echo the assignee', async () => {
		const api = fakeApiClient({ '/responsibilities/r-1/assign': { id: 'r-1', name: 'Charla 1' } });
		const result = (await byName('assign_responsibility').handler({ responsabilityId: 'r-1', participantId: 'p1' }, api)) as any;
		expect(result.responsability.assignedTo).toEqual({ id: 'p1', name: null });
	});

	it('unassign_responsibility reads who holds it and deletes that assignment', async () => {
		const api = fakeApiClient({
			'/responsibilities/r-1': { id: 'r-1', name: 'Charla 1', participantId: 'p1' },
			'/responsibilities/r-1/assign/p1': { id: 'r-1', name: 'Charla 1' },
		});
		const result = (await byName('unassign_responsibility').handler({ responsabilityId: 'r-1' }, api)) as any;
		expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
			'GET /responsibilities/r-1', 'DELETE /responsibilities/r-1/assign/p1',
		]);
		expect(result).toEqual({ ok: true, responsability: { id: 'r-1', name: 'Charla 1', assignedTo: null } });
	});

	it('unassign_responsibility refuses one that has no assignee, writing nothing', async () => {
		const api = fakeApiClient({ '/responsibilities/r-1': { id: 'r-1', name: 'Charla 2', participantId: null } });
		await expect(byName('unassign_responsibility').handler({ responsabilityId: 'r-1' }, api)).rejects.toMatchObject({
			name: 'ApiError', status: 409, message: 'La responsabilidad ya está sin asignar',
		});
		expect(writes(api)).toEqual([]);
	});

	it('update_schedule_item patches only provided fields', async () => {
		const api = fakeApiClient({
			'/schedule/items/s-1': { id: 's-1', name: 'Misa', startTime: '2027-02-05T09:00:00.000Z' },
		});
		const result = (await byName('update_schedule_item').handler(
			{ itemId: 's-1', name: 'Misa de cierre' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PATCH', path: '/schedule/items/s-1', body: { name: 'Misa de cierre' } });
		expect(result.ok).toBe(true);
	});

	it('update_schedule_item accepts only a full ISO datetime with its zone', () => {
		const input = byName('update_schedule_item').input;
		expect(input.safeParse({ itemId: 's-1', startTime: '2027-02-05T21:00:00-06:00' }).success).toBe(true);
		// "HH:MM" is not a date for the API: it answers 400, so it never gets that far.
		const bare = input.safeParse({ itemId: 's-1', startTime: '09:15' });
		expect(bare.success).toBe(false);
		if (!bare.success) expect(bare.error.issues[0].message).toContain('ISO 8601');
		expect(input.safeParse({ itemId: 's-1', startTime: '2027-02-05T21:00:00' }).success).toBe(false);
	});

	it('shift_schedule_item reports only the items that really moved', async () => {
		const at = (hour: string) => `2027-02-05T${hour}:00.000Z`;
		const api = fakeApiClient({
			'/schedule/retreats/r-1/items': [
				{ id: 's-0', name: 'Café', startTime: at('20:00') },
				{ id: 's-1', name: 'Bienvenida', startTime: at('21:00') },
				{ id: 's-2', name: 'Misa', startTime: at('22:30') },
			],
			'/schedule/items/s-1/shift': [
				{ id: 's-0', name: 'Café', startTime: at('20:00') },
				{ id: 's-1', name: 'Bienvenida', startTime: at('21:10') },
				{ id: 's-2', name: 'Misa', startTime: at('22:40') },
			],
		});
		const result = (await byName('shift_schedule_item').handler(
			{ retreatId: 'r-1', itemId: 's-1', minutesDelta: 10 }, api,
		)) as any;
		expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
			'GET /schedule/retreats/r-1/items', 'POST /schedule/items/s-1/shift',
		]);
		expect(api.calls[1].body).toEqual({ minutesDelta: 10, propagate: true });
		expect(result.moved).toEqual([
			{ id: 's-1', name: 'Bienvenida', previousStartTime: at('21:00'), startTime: at('21:10') },
			{ id: 's-2', name: 'Misa', previousStartTime: at('22:30'), startTime: at('22:40') },
		]);
	});

	it('shift_schedule_item without propagate sends the flag the API expects', async () => {
		const api = fakeApiClient({
			'/schedule/retreats/r-1/items': [{ id: 's-1', name: 'Bienvenida', startTime: '2027-02-05T21:00:00.000Z' }],
			'/schedule/items/s-1/shift': [{ id: 's-1', name: 'Bienvenida', startTime: '2027-02-05T20:55:00.000Z' }],
		});
		const result = (await byName('shift_schedule_item').handler(
			{ retreatId: 'r-1', itemId: 's-1', minutesDelta: -5, propagate: false }, api,
		)) as any;
		expect(api.calls[1].body).toEqual({ minutesDelta: -5, propagate: false });
		expect(result.moved).toHaveLength(1);
	});

	it('shift_schedule_item does not touch an item that is not of that retreat', async () => {
		const api = fakeApiClient({ '/schedule/retreats/r-9/items': [{ id: 's-9', name: 'Ajena', startTime: '2027-02-05T21:00:00.000Z' }] });
		await expect(
			byName('shift_schedule_item').handler({ retreatId: 'r-9', itemId: 's-1', minutesDelta: 10 }, api),
		).rejects.toMatchObject({ name: 'ApiError', status: 404 });
		expect(writes(api)).toEqual([]);
	});

	it('set_pre_retreat_task_status posts one of the statuses the API knows', async () => {
		const api = fakeApiClient({
			'/pre-retreat-tasks/tasks/t-1/status': { id: 't-1', name: 'Confirmar la casa', status: 'in_progress', responsible: { id: 'p1', firstName: 'Lucía', lastName: 'Líder' } },
		});
		const result = (await byName('set_pre_retreat_task_status').handler(
			{ taskId: 't-1', status: 'in_progress' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/pre-retreat-tasks/tasks/t-1/status', body: { status: 'in_progress' } });
		expect(result).toEqual({
			ok: true, task: { id: 't-1', name: 'Confirmar la casa', status: 'in_progress', responsible: { id: 'p1', name: 'Lucía Líder' } },
		});
		const input = byName('set_pre_retreat_task_status').input;
		for (const status of ['pending', 'in_progress', 'done', 'not_applicable']) {
			expect(input.safeParse({ taskId: 't-1', status }).success).toBe(true);
		}
		for (const status of ['completed', 'finished', 'PENDIENTE']) {
			expect(input.safeParse({ taskId: 't-1', status }).success).toBe(false);
		}
	});

	it('create_pre_retreat_task sends the field names of the API', async () => {
		const api = fakeApiClient({
			'/pre-retreat-tasks/retreats/r-1/tasks': { id: 't-9', name: 'Comprar pan', status: 'pending', responsibleText: 'Marta' },
		});
		const result = (await byName('create_pre_retreat_task').handler(
			{ retreatId: 'r-1', name: 'Comprar pan', responsibleText: 'Marta', dueDate: '2027-01-25', notes: 'pan' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/pre-retreat-tasks/retreats/r-1/tasks' });
		expect(api.calls[0].body).toEqual({ name: 'Comprar pan', responsibleText: 'Marta', dueDate: '2027-01-25', notes: 'pan' });
		expect(result).toEqual({ ok: true, task: { id: 't-9', name: 'Comprar pan', status: 'pending', responsible: { id: null, name: 'Marta' } } });

		const withParticipant = fakeApiClient({ '/pre-retreat-tasks/retreats/r-1/tasks': { id: 't-9' } });
		await byName('create_pre_retreat_task').handler({ retreatId: 'r-1', name: 'Pagar', responsibleParticipantId: 'p1' }, withParticipant);
		expect(withParticipant.calls[0].body).toEqual({ name: 'Pagar', responsibleParticipantId: 'p1' });
	});

	it('create_pre_retreat_task requires a name and a calendar date', () => {
		const input = byName('create_pre_retreat_task').input;
		expect(input.safeParse({ retreatId: 'r-1', name: 'Comprar pan' }).success).toBe(true);
		expect(input.safeParse({ retreatId: 'r-1', title: 'Comprar pan' }).success).toBe(false);
		expect(input.safeParse({ retreatId: 'r-1', name: '' }).success).toBe(false);
		const full = input.safeParse({ retreatId: 'r-1', name: 'Comprar pan', dueDate: '2027-01-25T12:00:00' });
		expect(full.success).toBe(false);
	});

	it('add_team_member posts participantId/role/sourceTeamId', async () => {
		const api = fakeApiClient({
			'/service-teams/st-1/members': { id: 'st-1', name: 'Cocina' },
		});
		const result = (await byName('add_team_member').handler(
			{ teamId: 'st-1', participantId: 'p-1', role: 'cocinero', sourceTeamId: 'st-0' }, api,
		)) as any;
		expect(api.calls[0].body).toEqual({ participantId: 'p-1', role: 'cocinero', sourceTeamId: 'st-0' });
		expect(result.ok).toBe(true);
	});

	it('remove_team_member deletes and returns the team', async () => {
		const api = fakeApiClient({
			'/service-teams/st-1/members/p-1': { id: 'st-1', name: 'Cocina' },
		});
		const result = (await byName('remove_team_member').handler(
			{ teamId: 'st-1', participantId: 'p-1' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'DELETE', path: '/service-teams/st-1/members/p-1' });
		expect(result.ok).toBe(true);
	});
});

describe('WhatsApp assisted (A3)', () => {
	const RETREAT = { id: 'r-1', parish: 'Buen Despacho' };
	const communication = (api: ReturnType<typeof fakeApiClient>) => api.calls.find((call) => call.path === '/participant-communications');

	it('free text builds the send link and logs the communication', async () => {
		const api = fakeApiClient({ '/participants/p-1': ANA });
		const result = (await byName('prepare_whatsapp_message').handler(
			{ retreatId: 'r-1', participantId: 'p-1', text: 'Hola, nos vemos el sábado' }, api,
		)) as any;
		expect(result.url).toBe(`https://api.whatsapp.com/send?phone=525512345678&text=${encodeURIComponent('Hola, nos vemos el sábado')}`);
		expect(result.note).toContain('NO se envió');
		expect(communication(api)).toMatchObject({
			method: 'POST', body: { participantId: 'p-1', retreatId: 'r-1', messageType: 'whatsapp', recipientContact: '5512345678', messageContent: 'Hola, nos vemos el sábado' },
		});
		expect(communication(api).body.templateId).toBeUndefined();
	});

	it('a template is resolved with the repo engine and converted from HTML, then logged with its name', async () => {
		const api = fakeApiClient({
			'/participants/p-1': ANA,
			'/retreats/r-1': RETREAT,
			'/message-templates/mt-1': {
				id: 'mt-1', name: 'Bienvenida HTML', type: 'GENERAL',
				message: '<p>Hola <strong>{participant.firstName}</strong>:</p><p>Nos vemos en {retreat.parish}.</p>',
			},
		});
		const result = (await byName('prepare_whatsapp_message').handler(
			{ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-1' }, api,
		)) as any;
		// The payment variables read the payments relation, which the API omits by default.
		expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/participants/p-1', query: { includePayments: 'true', retreatId: 'r-1' } });
		expect(result).toMatchObject({ message: 'Hola *Ana*:\nNos vemos en Buen Despacho.', templateName: 'Bienvenida HTML' });
		expect(result.url).toContain(encodeURIComponent('Hola *Ana*:\nNos vemos en Buen Despacho.'));
		expect(result.message).not.toContain('{'); // no placeholder left
		expect(communication(api).body).toMatchObject({ templateId: 'mt-1', templateName: 'Bienvenida HTML', messageContent: result.message });
	});

	it('table variables resolve with names, in the shape the web hands the engine', async () => {
		const api = fakeApiClient({
			'/participants/p-1': ANA,
			'/tables/retreat/r-1': [{
				id: 't-1', name: 'Mesa 1', liderId: 'l1', lider: { firstName: 'Lucía', lastName: 'Líder' }, colider1: null,
				walkers: [{ id: 'p-1', firstName: 'Ana', lastName: 'Ruiz', cellPhone: '55-PRIVADO', emergencyContact1Name: 'CONTACTO-PRIVADO' }],
			}],
			'/message-templates/mt-5': { id: 'mt-5', name: 'Tu mesa', message: 'Hola {participant.firstName}, tu mesa es {table.name} y tu líder {table.liderName} ({table.walkersCount}).' },
		});
		const result = (await byName('prepare_whatsapp_message').handler(
			{ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-5' }, api,
		)) as any;
		expect(result.message).toBe('Hola Ana, tu mesa es Mesa 1 y tu líder Lucía Líder (1).');
		// Names only: the other walkers' phones and emergency contacts stay out.
		expect(JSON.stringify(result)).not.toMatch(/PRIVADO/);
	});

	it('the table briefing roster is refused and pointed to the web', async () => {
		const api = fakeApiClient({
			'/participants/p-1': ANA,
			'/message-templates/mt-6': { id: 'mt-6', name: 'Briefing de mesa', message: 'Equipo:{table.walkersRoster}' },
		});
		await expect(
			byName('prepare_whatsapp_message').handler({ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-6' }, api),
		).rejects.toMatchObject({ name: 'ApiError', status: 422, message: expect.stringContaining('briefing de mesa') });
		expect(api.calls.map((call) => call.path)).not.toContain('/tables/retreat/r-1');
		expect(communication(api)).toBeUndefined();
	});

	it('R22: an unresolved variable → no link, the variable named, nothing logged', async () => {
		const api = fakeApiClient({
			'/participants/p-1': ANA,
			'/message-templates/mt-9': { id: 'mt-9', name: 'Con variables', message: 'Hola {participant.firstName}, te espera {community.name}' },
		});
		await expect(
			byName('prepare_whatsapp_message').handler({ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-9' }, api),
		).rejects.toMatchObject({ name: 'ApiError', status: 422, message: 'No se pudo preparar el mensaje; variables sin resolver: community.name' });
		expect(communication(api)).toBeUndefined();
	});

	it('R22: a participant without a table never gets the engine sample table in the message', async () => {
		// The engine fills {table.*} with sample data ("Mesa 01") when it is
		// handed null instead of undefined.
		const api = fakeApiClient({
			'/participants/p-1': ANA, // sits at no table
			'/message-templates/mt-3': { id: 'mt-3', name: 'Mesa', message: 'Tu mesa es {table.name} y tu líder {table.liderName}' },
		});
		await expect(
			byName('prepare_whatsapp_message').handler({ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-3' }, api),
		).rejects.toMatchObject({ status: 422, message: 'No se pudo preparar el mensaje; variables sin resolver: table.liderName, table.name' });
		expect(communication(api)).toBeUndefined();
	});

	it('R22: a variable that resolves to nothing is reported too', async () => {
		const api = fakeApiClient({
			'/participants/p-1': ANA, // has no home phone
			'/message-templates/mt-7': { id: 'mt-7', name: 'Teléfono', message: 'Llama al {participant.homePhone}' },
		});
		await expect(
			byName('prepare_whatsapp_message').handler({ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-7' }, api),
		).rejects.toMatchObject({ status: 422, message: expect.stringContaining('participant.homePhone') });
		expect(communication(api)).toBeUndefined();
	});

	it('R22: missing phone → error, no link, no communication logged', async () => {
		const api = fakeApiClient({
			'/participants/p-1': { id: 'p-1', firstName: 'Sin', lastName: 'Cel', retreatId: 'r-1' },
		});
		await expect(
			byName('prepare_whatsapp_message').handler(
				{ retreatId: 'r-1', participantId: 'p-1', text: 'hola' }, api,
			),
		).rejects.toThrow('celular');
		expect(communication(api)).toBeUndefined();
	});

	it('a participant of another retreat is refused', async () => {
		const api = fakeApiClient({
			'/participants/p-1': { ...ANA, retreatId: 'r-9' },
		});
		await expect(
			byName('prepare_whatsapp_message').handler({ retreatId: 'r-1', participantId: 'p-1', text: 'hola' }, api),
		).rejects.toMatchObject({ status: 400, message: 'El participante no pertenece a ese retiro' });
		expect(communication(api)).toBeUndefined();
	});

	it('needs text or templateId', async () => {
		const api = fakeApiClient({});
		await expect(
			byName('prepare_whatsapp_message').handler({ retreatId: 'r-1', participantId: 'p-1' }, api),
		).rejects.toThrow('Se requiere text o templateId');
		expect(api.calls).toEqual([]);
	});
});
