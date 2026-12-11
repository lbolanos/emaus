import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';
import { ApiError } from '../apiClient';

const ISO_DATETIME_MESSAGE = 'Debe ir como fecha y hora ISO 8601 con zona, p. ej. 2027-02-05T21:00:00-06:00';

export const updateScheduleItem = defineTool({
	name: 'update_schedule_item',
	description:
		'Actualiza un item del Minuto a Minuto: nombre, hora de inicio, lugar o notas. Devuelve el item actualizado.',
	input: z.object({
		itemId: z.string().describe('ID del item del Minuto a Minuto'),
		name: z.string().optional().describe('Nuevo nombre'),
		// The API parses startTime as a date: a bare "HH:MM" is not one and is
		// rejected with a 400, so a full ISO datetime with its offset is required.
		startTime: z.iso.datetime({ offset: true, error: ISO_DATETIME_MESSAGE }).optional().describe(
			`Nueva hora de inicio, ISO 8601 con zona (p. ej. 2027-02-05T21:00:00-06:00)`,
		),
		location: z.string().optional().describe('Lugar'),
		notes: z.string().optional().describe('Notas'),
	}),
	permission: 'schedule:manage',
	write: true,
	handler: async ({ itemId, ...updates }, api) => {
		const clean = Object.fromEntries(Object.entries(updates).filter(([, v]) => v !== undefined));
		const item = await api.patch(`/schedule/items/${itemId}`, clean);
		return {
			ok: true,
			item: { id: item.id ?? itemId, name: item.name, startTime: item.startTime, location: item.location ?? null },
		};
	},
});

export const shiftScheduleItem = defineTool({
	name: 'shift_schedule_item',
	description:
		'Recorre un item del Minuto a Minuto N minutos (positivo = más tarde) y, por defecto, todo lo que viene después en ese día. Devuelve solo los items que se movieron, con su hora anterior y la nueva.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro (para comparar el horario antes y después)'),
		itemId: z.string().describe('ID del item'),
		minutesDelta: z.number().int().describe('Minutos a mover (positivo = más tarde, negativo = antes)'),
		propagate: z.boolean().optional().describe('Arrastrar los items siguientes del mismo día (default: true)'),
	}),
	permission: 'schedule:manage',
	write: true,
	handler: async ({ retreatId, itemId, minutesDelta, propagate }, api) => {
		// The API answers with the WHOLE retreat schedule: only a diff against
		// the schedule from before tells which items really moved.
		const before = await api.get(`/schedule/retreats/${retreatId}/items`);
		const previousStart = new Map(
			(Array.isArray(before) ? before : []).map((it: any) => [it.id, it.startTime]),
		);
		if (!previousStart.has(itemId)) {
			throw new ApiError(404, 'El item no pertenece a ese retiro');
		}
		const after = await api.post(`/schedule/items/${itemId}/shift`, {
			minutesDelta,
			propagate: propagate !== false,
		});
		return {
			ok: true,
			moved: (Array.isArray(after) ? after : [])
				.filter((it: any) => previousStart.has(it.id) && previousStart.get(it.id) !== it.startTime)
				.map((it: any) => ({
					id: it.id,
					name: it.name,
					previousStartTime: previousStart.get(it.id),
					startTime: it.startTime,
				})),
		};
	},
});

registerTool(updateScheduleItem);
registerTool(shiftScheduleItem);
