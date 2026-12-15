import { z } from 'zod4';
import { defineTool, idSchema, registerTool } from '../toolRegistry';

const nameOf = (p: any) => [p?.firstName, p?.lastName].filter(Boolean).join(' ');

export const getSchedule = defineTool({
	name: 'get_schedule',
	description:
		'Minuto a Minuto del retiro: items con día, hora, lugar, estado, la responsabilidad de la que salen y sus responsables. Con day filtra un día (1, 2, 3…).',
	input: z.object({
		retreatId: idSchema('ID del retiro'),
		day: z.number().int().optional().describe('Día del retiro (1 = primer día)'),
	}),
	permission: 'schedule:read',
	write: false,
	handler: async ({ retreatId, day }, api) => {
		const items = await api.get(`/schedule/retreats/${retreatId}/items`);
		return (Array.isArray(items) ? items : [])
			.filter((it: any) => (day ? (it.dayNumber ?? it.day ?? 1) === day : true))
			.map((it: any) => ({
				id: it.id,
				name: it.name,
				day: it.dayNumber ?? it.day ?? 1,
				startTime: it.startTime,
				location: it.location ?? null,
				status: it.status ?? null,
				// The item comes from a retreat responsibility (whoever holds
				// it runs the moment) and/or from explicit per-item responsables.
				responsibility: it.responsability
					? { id: it.responsability.id, name: it.responsability.name, holderId: it.responsability.participantId ?? null }
					: null,
				responsables: (it.responsables ?? [])
					.filter((r: any) => r.participant)
					.map((r: any) => ({ id: r.participant.id, name: nameOf(r.participant), role: r.role ?? null })),
				// Not `notes`: that key is a health field of the participant, and the sanitizer strips it wherever it finds it.
				itemNotes: it.notes ?? null,
			}));
	},
});

registerTool(getSchedule);
