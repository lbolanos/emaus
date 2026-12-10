import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const listBeds = defineTool({
	name: 'list_beds',
	description:
		'Camas de un retiro por cuarto: tipo (normal/litera/colchón), ocupante y piso. Con onlyFree lista solo las libres — útil antes de asignar.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		onlyFree: z.boolean().optional().describe('Solo camas sin ocupante (default: todas)'),
	}),
	permission: 'house:read',
	write: false,
	handler: async ({ retreatId, onlyFree }, api) => {
		const beds = await api.get(`/retreats/${retreatId}/beds`);
		const rows = (Array.isArray(beds) ? beds : []).filter((b: any) =>
			onlyFree ? !b.participantId && b.isActive !== false : true,
		);
		return rows.map((b: any) => ({
			id: b.id,
			room: b.roomNumber,
			bed: b.bedNumber,
			floor: b.floor ?? null,
			type: b.type,
			active: b.isActive,
			occupant: b.participant
				? {
						id: b.participant.id,
						name: `${b.participant.firstName} ${b.participant.lastName}`,
					}
				: null,
		}));
	},
});

registerTool(listBeds);
