import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const listPreRetreatTasks = defineTool({
	name: 'list_pre_retreat_tasks',
	description:
		'Tareas pre-retiro con estado y responsable. Con onlyPending lista solo las pendientes.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		onlyPending: z.boolean().optional().describe('Solo pendientes (default: todas)'),
	}),
	permission: 'preRetreatTask:read',
	write: false,
	handler: async ({ retreatId, onlyPending }, api) => {
		const rows = await api.get(`/pre-retreat-tasks/retreats/${retreatId}/tasks`);
		let visible = Array.isArray(rows) ? rows : [];
		if (onlyPending) visible = visible.filter((t: any) => !t.completed && t.status !== 'done');
		return visible.map((t: any) => ({
			id: t.id,
			title: t.title ?? t.name,
			status: t.status ?? (t.completed ? 'done' : 'pending'),
			dueDate: t.dueDate ?? null,
			assignee: t.responsable || t.assignedTo
				? {
						id: (t.responsable ?? t.assignedTo).id,
						name: `${(t.responsable ?? t.assignedTo).firstName} ${(t.responsable ?? t.assignedTo).lastName}`,
					}
				: null,
		}));
	},
});

registerTool(listPreRetreatTasks);
