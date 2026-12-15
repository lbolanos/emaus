import { z } from 'zod4';
import { defineTool, idSchema, registerTool } from '../toolRegistry';

const taskRow = (t: any, parentName: string | null) => ({
	id: t.id,
	name: t.name,
	status: t.status,
	dueDate: t.dueDate ?? null,
	// The read DTO carries the assignee in `responsible` (joined participant)
	// or, when it is free text, in `responsibleText`.
	responsible: t.responsible
		? {
				id: t.responsible.id,
				name: [t.responsible.firstName, t.responsible.lastName].filter(Boolean).join(' '),
			}
		: t.responsibleText
			? { id: null, name: t.responsibleText }
			: null,
	// Not `notes`: that key is a health field of the participant, and the sanitizer strips it wherever it finds it.
	taskNotes: t.notes ?? null,
	parent: parentName,
});

export const listPreRetreatTasks = defineTool({
	name: 'list_pre_retreat_tasks',
	description:
		'Tareas pre-retiro con estado y responsable (incluye las subtareas). Con onlyPending lista solo las pendientes.',
	input: z.object({
		retreatId: idSchema('ID del retiro'),
		onlyPending: z.boolean().optional().describe('Solo pendientes (default: todas)'),
	}),
	permission: 'preRetreatTask:read',
	write: false,
	handler: async ({ retreatId, onlyPending }, api) => {
		// The API answers a two-level tree: roots carry their children.
		const roots = await api.get(`/pre-retreat-tasks/retreats/${retreatId}/tasks`);
		const rows: unknown[] = [];
		for (const root of Array.isArray(roots) ? roots : []) {
			rows.push(taskRow(root, null));
			for (const child of root.children ?? []) {
				rows.push(taskRow(child, root.name ?? null));
			}
		}
		return onlyPending ? (rows as any[]).filter((t) => t.status === 'pending') : rows;
	},
});

registerTool(listPreRetreatTasks);
