import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const getTableAssignments = defineTool({
	name: 'get_table_assignments',
	description:
		'Mesas de un retiro con sus líderes y caminantes. Úsala para ver cómo están armadas las mesas o antes de mover a alguien.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'table:list',
	write: false,
	handler: async ({ retreatId }, api) => {
		const tables = await api.get(`/tables/retreat/${retreatId}`);
		return tables.map((t: any) => ({
			id: t.id,
			name: t.name,
			lider: t.lider ? { id: t.lider.id, name: `${t.lider.firstName} ${t.lider.lastName}` } : null,
			colider1: t.colider1 ? { id: t.colider1.id, name: `${t.colider1.firstName} ${t.colider1.lastName}` } : null,
			colider2: t.colider2 ? { id: t.colider2.id, name: `${t.colider2.firstName} ${t.colider2.lastName}` } : null,
			walkers: (t.walkers ?? []).map((w: any) => ({
				id: w.id,
				name: `${w.firstName} ${w.lastName}`,
				isCancelled: w.isCancelled ?? false,
			})),
			walkersCount: (t.walkers ?? []).filter((w: any) => !w.isCancelled).length,
		}));
	},
});

registerTool(getTableAssignments);
