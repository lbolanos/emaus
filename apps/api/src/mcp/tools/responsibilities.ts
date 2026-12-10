import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const listResponsibilities = defineTool({
	name: 'list_responsibilities',
	description:
		'Responsabilidades del retiro con su asignado. Con onlyUnassigned lista solo las que no tienen responsable — útil para repartir las que faltan.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		onlyUnassigned: z.boolean().optional().describe('Solo sin responsable (default: todas)'),
	}),
	permission: 'responsability:list',
	write: false,
	handler: async ({ retreatId, onlyUnassigned }, api) => {
		const rows = await api.get('/responsibilities', { retreatId });
		let visible = Array.isArray(rows) ? rows : [];
		if (onlyUnassigned) visible = visible.filter((r: any) => !r.participantId);
		return visible.map((r: any) => ({
			id: r.id,
			name: r.name,
			type: r.responsabilityType ?? null,
			isLeadership: r.isLeadership ?? false,
			priority: r.priority ?? 0,
			active: r.isActive ?? true,
			assignedTo: r.participant
				? { id: r.participant.id, name: `${r.participant.firstName} ${r.participant.lastName}` }
				: null,
		}));
	},
});

registerTool(listResponsibilities);
