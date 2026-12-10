import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const listServiceTeams = defineTool({
	name: 'list_service_teams',
	description:
		'Equipos de servicio del retiro con su líder y miembros. Úsala para ver quién acompaña cada área.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: null,
	write: false,
	handler: async ({ retreatId }, api) => {
		const teams = await api.get(`/service-teams/retreat/${retreatId}`);
		return teams.map((t: any) => ({
			id: t.id,
			name: t.name,
			type: t.teamType ?? null,
			leader: t.leader
				? { id: t.leader.id ?? t.leaderId, name: `${t.leader.firstName} ${t.leader.lastName}` }
				: null,
			members: (t.members ?? []).map((m: any) => ({
				id: m.participantId ?? m.id,
				role: m.role ?? null,
			})),
		}));
	},
});

registerTool(listServiceTeams);
