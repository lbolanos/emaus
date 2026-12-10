import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const getSchedule = defineTool({
	name: 'get_schedule',
	description:
		'Minuto a Minuto del retiro: items por día con hora, nombre, lugar y responsables. Con day filtra un día (1, 2, 3…).',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		day: z.number().int().optional().describe('Día del retiro (1 = primer día)'),
	}),
	permission: 'schedule:read',
	write: false,
	handler: async ({ retreatId, day }, api) => {
		const items = await api.get(`/schedule/retreats/${retreatId}/items`);
		const rows = (Array.isArray(items) ? items : [])
			.filter((it: any) => (day ? (it.dayNumber ?? it.day ?? 1) === day : true))
			.map((it: any) => ({
				id: it.id,
				name: it.name,
				day: it.dayNumber ?? it.day ?? 1,
				startTime: it.startTime,
				location: it.location ?? null,
				status: it.status ?? null,
				responsables: (it.responsables ?? []).map((r: any) =>
					r.participant
						? { id: r.participant.id, name: `${r.participant.firstName} ${r.participant.lastName}` }
						: null,
				),
			}));
		return rows;
	},
});

registerTool(getSchedule);
