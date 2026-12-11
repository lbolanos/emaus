import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

// Mirrors PreRetreatTaskStatusSchema in @repo/types.
const TASK_STATUS = ['pending', 'in_progress', 'done', 'not_applicable'] as const;
// The API stores a bare calendar date; a full datetime shifts the day by timezone.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const taskShape = (task: any, fallbackId: string) => ({
	id: task?.id ?? fallbackId,
	name: task?.name ?? null,
	status: task?.status ?? null,
	responsible: task?.responsible
		? {
				id: task.responsible.id,
				name: [task.responsible.firstName, task.responsible.lastName].filter(Boolean).join(' '),
			}
		: task?.responsibleText
			? { id: null, name: task.responsibleText }
			: null,
});

export const setPreRetreatTaskStatus = defineTool({
	name: 'set_pre_retreat_task_status',
	description:
		'Cambia el estado de una tarea pre-retiro: pendiente (pending), en curso (in_progress), hecha (done) o no aplica (not_applicable). Devuelve la tarea actualizada.',
	input: z.object({
		taskId: z.string().describe('ID de la tarea'),
		status: z.enum(TASK_STATUS).describe('Nuevo estado'),
	}),
	permission: 'preRetreatTask:manage',
	write: true,
	handler: async ({ taskId, status }, api) => {
		const task = await api.post(`/pre-retreat-tasks/tasks/${taskId}/status`, { status });
		return { ok: true, task: taskShape(task, taskId) };
	},
});

export const createPreRetreatTask = defineTool({
	name: 'create_pre_retreat_task',
	description:
		'Crea una tarea pre-retiro para el equipo: nombre, responsable opcional (un participante, no un usuario) y fecha límite opcional. Devuelve la tarea creada.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		name: z.string().min(1).describe('Nombre de la tarea'),
		responsibleParticipantId: z
			.string()
			.optional()
			.describe('ID del participante responsable (búscalo con search_participants)'),
		responsibleText: z
			.string()
			.optional()
			.describe('Responsable en texto libre, cuando no es un participante'),
		dueDate: z
			.string()
			.regex(DATE_ONLY, 'Debe ir como AAAA-MM-DD')
			.optional()
			.describe('Fecha límite AAAA-MM-DD'),
		notes: z.string().optional().describe('Notas'),
	}),
	permission: 'preRetreatTask:manage',
	write: true,
	handler: async (
		{ retreatId, name, responsibleParticipantId, responsibleText, dueDate, notes },
		api,
	) => {
		// Field names are the API's (CreateRetreatPreRetreatTaskSchema): the
		// assignee is responsibleParticipantId — anything else is dropped or
		// rejected before the task is created.
		const created = await api.post(`/pre-retreat-tasks/retreats/${retreatId}/tasks`, {
			name,
			...(responsibleParticipantId ? { responsibleParticipantId } : {}),
			...(responsibleText ? { responsibleText } : {}),
			...(dueDate ? { dueDate } : {}),
			...(notes ? { notes } : {}),
		});
		return { ok: true, task: taskShape(created, created?.id ?? '') };
	},
});

registerTool(setPreRetreatTaskStatus);
registerTool(createPreRetreatTask);
