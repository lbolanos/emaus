import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const addTeamMember = defineTool({
	name: 'add_team_member',
	description:
		'Agrega un participante a un equipo de servicio, opcionalmente copiándolo desde otro equipo.',
	input: z.object({
		teamId: z.string().describe('ID del equipo'),
		participantId: z.string().describe('ID del participante'),
		role: z.string().optional().describe('Rol dentro del equipo'),
		sourceTeamId: z.string().optional().describe('ID de otro equipo si viene movido de ahí'),
	}),
	permission: 'retreat:update',
	write: true,
	handler: async ({ teamId, participantId, role, sourceTeamId }, api) => {
		const team = await api.post(`/service-teams/${teamId}/members`, {
			participantId,
			...(role ? { role } : {}),
			...(sourceTeamId ? { sourceTeamId } : {}),
		});
		return {
			ok: true,
			team: { id: team.id ?? teamId, name: team.name ?? null },
		};
	},
});

export const removeTeamMember = defineTool({
	name: 'remove_team_member',
	description:
		'Quita a un participante de un equipo de servicio.',
	input: z.object({
		teamId: z.string().describe('ID del equipo'),
		participantId: z.string().describe('ID del participante a quitar'),
	}),
	permission: 'retreat:update',
	write: true,
	handler: async ({ teamId, participantId }, api) => {
		const team = await api.delete(`/service-teams/${teamId}/members/${participantId}`);
		return {
			ok: true,
			team: { id: team.id ?? teamId, name: team.name ?? null },
		};
	},
});

registerTool(addTeamMember);
registerTool(removeTeamMember);
