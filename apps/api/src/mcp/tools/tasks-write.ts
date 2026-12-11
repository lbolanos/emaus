import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const setPreRetreatTaskStatus = defineTool({
	name: 'set_pre_retreat_task_status',
	description:
		'Cambia el estado de una tarea pre-retiro (pendiente → en curso → hecha). Devuelve la tarea actualizada.',
	input: z.object({
		taskId: z.string().describe('ID de la tarea'),
		status: z.string().describe('Nuevo estado (p. ej. pending, in_progress, done)'),
	}),
	permission: 'preRetreatTask:manage',
	write: true,
	handler: async ({ taskId, status }, api) => {
		const task = await api.post(`/pre-retreat-tasks/tasks/${taskId}/status`, { status });
		return {
			ok: true,
			task: { id: task.id ?? taskId, title: task.title ?? task.name ?? null, status: task.status ?? status },
		};
	},
});

export const createPreRetreatTask = defineTool({
	name: 'create_pre_retreat_task',
	description:
		'Crea una tarea pre-retiro para el equipo: título, responsable opcional y fecha límite opcional.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		title: z.string().describe('Título de la tarea'),
		assignedToUserId: z.string().optional().describe('ID del usuario responsable'),
		dueDate: z.string().optional().describe('Fecha límite YYYY-MM-DD'),
	}),
	permission: 'preRetreatTask:manage',
	write: true,
	handler: async ({ retreatId, title, assignedToUserId, dueDate }, api) => {
		const created = await api.post(`/pre-retreat-tasks/retreats/${retreatId}/tasks`, {
			title,
			...(assignedToUserId ? { assignedToUserId } : {}),
			...(dueDate ? { dueDate } : {}),
		});
		return {
			ok: true,
			task: { id: created.id, title: created.title ?? title },
		};
	},
});

registerTool(setPreRetreatTaskStatus);
registerTool(createPreRetreatTask);
