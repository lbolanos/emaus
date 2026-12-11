import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const updateScheduleItem = defineTool({
	name: 'update_schedule_item',
	description:
		'Actualiza un item del Minuto a Minuto: nombre, hora, lugar o notas. Devuelve el item actualizado.',
	input: z.object({
		itemId: z.string().describe('ID del item del Minuto a Minuto'),
		name: z.string().optional().describe('Nuevo nombre'),
		startTime: z.string().optional().describe('Nueva hora de inicio (HH:MM o ISO)'),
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
		'Recorre un item del Minuto a Minuto y lo que viene después: mueve la hora N minutos (positivo = más tarde). Con propagate false solo mueve el item.',
	input: z.object({
		itemId: z.string().describe('ID del item'),
		minutesDelta: z.number().int().describe('Minutos a mover (positivo = más tarde, negativo = antes)'),
		propagate: z.boolean().optional().describe('Arrastrar los items siguientes (default: true)'),
	}),
	permission: 'schedule:manage',
	write: true,
	handler: async ({ itemId, minutesDelta, propagate }, api) => {
		const items = await api.post(`/schedule/items/${itemId}/shift`, {
			minutesDelta,
			propagate: propagate !== false,
		});
		return {
			ok: true,
			moved: (Array.isArray(items) ? items : []).map((it: any) => ({
				id: it.id,
				name: it.name,
				startTime: it.startTime,
			})),
		};
	},
});

registerTool(updateScheduleItem);
registerTool(shiftScheduleItem);
