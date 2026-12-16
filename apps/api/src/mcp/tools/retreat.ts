import { z } from 'zod4';
import { defineTool, idSchema, registerTool } from '../toolRegistry';

export const getRetreat = defineTool({
	name: 'get_retreat',
	description:
		'Detalle de un retiro: casa, fechas, comunidad vinculada y cupos. Úsala para contexto antes de operar. Si aiAssistantRefusals es mayor que 0, alguien del retiro pidió no usar el asistente y las demás herramientas no podrán operarlo.',
	input: z.object({
		retreatId: idSchema('ID del retiro, tal como lo devuelve list_my_retreats'),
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
			aiAssistantRefusals: r.aiAssistantRefusals ?? 0,
		};
	},
});

registerTool(getRetreat);
