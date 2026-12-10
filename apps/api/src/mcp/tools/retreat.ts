import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const getRetreat = defineTool({
	name: 'get_retreat',
	description:
		'Detalle de un retiro: casa, fechas, comunidad vinculada y cupos. Úsala para contexto antes de operar.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro, tal como lo devuelve list_my_retreats'),
	}),
	permission: 'retreat:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		const r = await api.get(`/retreats/${retreatId}`);
		return {
			id: r.id,
			parish: r.parish,
			startDate: r.startDate,
			endDate: r.endDate,
			house: r.house ? { id: r.house.id, name: r.house.name } : null,
			communityId: r.communityId ?? null,
			retreatType: r.retreat_type ?? r.retreatType ?? null,
		};
	},
});

registerTool(getRetreat);
