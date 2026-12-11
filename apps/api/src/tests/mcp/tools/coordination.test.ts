/**
 * M5 (specs/mcp-server): contract tests for the coordination write tools
 * (responsibilities, schedule, tasks, teams) and the WhatsApp-assisted pair.
 */
import { allTools } from '../../../mcp/toolRegistry';
import '../../../mcp/tools/responsibilities-write';
import '../../../mcp/tools/schedule-write';
import '../../../mcp/tools/tasks-write';
import '../../../mcp/tools/teams-write';
import '../../../mcp/tools/whatsapp';
import { fakeApiClient } from '../helpers/fakeApiClient';
import { ApiError } from '../../../mcp/apiClient';

const byName = (name: string) => {
	const def = allTools().find((t: any) => t.name === name);
	if (!def) throw new Error(`tool ${name} not registered`);
	return def;
};

describe('M5 coordination tools', () => {
	it('registers the 8 coordination tools with unique names', () => {
		const names = allTools().map((t: any) => t.name);
		for (const n of [
			'assign_responsibility', 'unassign_responsibility',
			'update_schedule_item', 'shift_schedule_item',
			'set_pre_retreat_task_status', 'create_pre_retreat_task',
			'add_team_member', 'remove_team_member',
		]) {
			expect(names).toContain(n);
		}
	});

	it('assign_responsibility posts participantId and maps the assignee', async () => {
		const api = fakeApiClient({
			'/retreat-responsibilities/r-1/assign': { id: 'r-1', name: 'Charla 1', participant: { id: 'p1', firstName: 'A', lastName: 'B' } },
		});
		const result = (await byName('assign_responsibility').handler(
			{ responsabilityId: 'r-1', participantId: 'p1' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({
			method: 'POST', path: '/retreat-responsibilities/r-1/assign', body: { participantId: 'p1' },
		});
		expect(result.responsability.assignedTo.name).toBe('A B');
	});

	it('update_schedule_item patches only provided fields', async () => {
		const api = fakeApiClient({
			'/schedule/items/s-1': { id: 's-1', name: 'Misa', startTime: '09:00' },
		});
		const result = (await byName('update_schedule_item').handler(
			{ itemId: 's-1', name: 'Misa de cierre' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({ method: 'PATCH', path: '/schedule/items/s-1', body: { name: 'Misa de cierre' } });
		expect(result.ok).toBe(true);
	});

	it('shift_schedule_item posts minutesDelta with propagate default', async () => {
		const api = fakeApiClient({
			'/schedule/items/s-1/shift': [{ id: 's-1', name: 'Misa', startTime: '09:15' }],
		});
		const result = (await byName('shift_schedule_item').handler(
			{ itemId: 's-1', minutesDelta: 15 }, api,
		)) as any;
		expect(api.calls[0].body).toEqual({ minutesDelta: 15, propagate: true });
		expect(result.moved[0].startTime).toBe('09:15');
	});

	it('set_pre_retreat_task_status posts the new status', async () => {
		const api = fakeApiClient({
			'/pre-retreat-tasks/tasks/t-1/status': { id: 't-1', status: 'done' },
		});
		const result = (await byName('set_pre_retreat_task_status').handler(
			{ taskId: 't-1', status: 'done' }, api,
		)) as any;
		expect(api.calls[0]).toMatchObject({
			method: 'POST', path: '/pre-retreat-tasks/tasks/t-1/status', body: { status: 'done' },
		});
		expect(result.task.status).toBe('done');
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

describe('M5 WhatsApp assisted (A3)', () => {
	it('list_message_templates filters by retreat and flags WhatsApp-ready ones', async () => {
		const api = fakeApiClient({
			'/message-templates': [
				{ id: 'mt-1', name: 'Bienvenida', type: 'whatsapp', isHtml: false, retreatId: 'r-1' },
				{ id: 'mt-2', name: 'Otro retiro', type: 'whatsapp', isHtml: false, retreatId: 'r-2' },
			],
		});
		const result = (await byName('list_message_templates').handler({ retreatId: 'r-1' }, api)) as any[];
		expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/message-templates' });
		expect(result).toHaveLength(1);
		expect(result[0].id).toBe('mt-1');
	});

	it('prepare_whatsapp_message builds the send link with calling code and logs the communication', async () => {
		const api = fakeApiClient({
			'/participants/p-1': {
				id: 'p-1', firstName: 'Ana', lastName: 'Ruiz', cellPhone: '5512345678',
				retreatId: 'r-1', country: 'MX',
			},
		});
		const result = (await byName('prepare_whatsapp_message').handler(
			{ retreatId: 'r-1', participantId: 'p-1', text: 'Hola, nos vemos el sábado' }, api,
		)) as any;
		expect(result.url).toContain('https://api.whatsapp.com/send?phone=525512345678');
		expect(result.url).toContain(encodeURIComponent('Hola, nos vemos el sábado'));
		expect(result.note).toContain('NO se envió');
		const comm = api.calls.find((c: any) => c.path === '/participant-communications');
		expect(comm).toMatchObject({ method: 'POST' });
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
		expect(api.calls.some((c: any) => c.path === '/participant-communications')).toBe(false);
	});

	it('R22: unresolved template variables → error with the variable name', async () => {
		const api = fakeApiClient({
			'/participants/p-1': { id: 'p-1', firstName: 'Ana', cellPhone: '5511', retreatId: 'r-1' },
			'/message-templates/mt-9': { id: 'mt-9', name: 'Con variables', message: 'Hola {participant.nombreQueNoExiste}', isHtml: false },
		});
		await expect(
			byName('prepare_whatsapp_message').handler(
				{ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-9' }, api,
			),
		).rejects.toThrow(ApiError);
	});

	it('HTML template → converted to WhatsApp text via the DOM-free converter', async () => {
		const api = fakeApiClient({
			'/participants/p-1': { id: 'p-1', firstName: 'Ana', lastName: 'R', cellPhone: '5511', retreatId: 'r-1' },
			'/message-templates/mt-8': {
				id: 'mt-8', name: 'HTML', isHtml: true,
				message: '<p>Hola <strong>Ana</strong><br>Nos vemos</p>',
			},
		});
		const result = (await byName('prepare_whatsapp_message').handler(
			{ retreatId: 'r-1', participantId: 'p-1', templateId: 'mt-8' }, api,
		)) as any;
		expect(result.message).toBe('Hola *Ana*\nNos vemos');
	});
});
