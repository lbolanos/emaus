import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const listBeds = defineTool({
	name: 'list_beds',
	description:
		'Camas de un retiro por cuarto: tipo (normal/litera/colchón), ocupante y piso. Con onlyFree lista solo las libres — útil antes de asignar.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		onlyFree: z.boolean().optional().describe('Solo camas sin ocupante (default: todas)'),
	}),
	permission: 'house:read',
	write: false,
	handler: async ({ retreatId, onlyFree }, api) => {
		const beds = await api.get(`/retreats/${retreatId}/beds`);
		const rows = (Array.isArray(beds) ? beds : []).filter((b: any) =>
			onlyFree ? !b.participantId && b.isActive !== false : true,
		);
		return rows.map((b: any) => ({
			id: b.id,
			room: b.roomNumber,
			bed: b.bedNumber,
			floor: b.floor ?? null,
			type: b.type,
			active: b.isActive,
			occupant: b.participant
				? {
						id: b.participant.id,
						name: `${b.participant.firstName} ${b.participant.lastName}`,
					}
				: null,
		}));
	},
});

registerTool(listBeds);

export const assignBed = defineTool({
	name: 'assign_bed',
	description:
		'Asigna un participante a una cama. Si ya tenía cama, lo mueve automáticamente. Devuelve la cama con su ocupante.',
	input: z.object({
		bedId: z.string().describe('ID de la cama'),
		participantId: z.string().describe('ID del participante'),
	}),
	permission: 'house:update',
	write: true,
	handler: async ({ bedId, participantId }, api) => {
		const bed = await api.put(`/retreat-beds/${bedId}/assign`, { participantId });
		return {
			ok: true,
			bed: {
				id: bed.id ?? bedId,
				room: bed.roomNumber,
				bed: bed.bedNumber,
				occupant: bed.participant
					? { id: bed.participant.id, name: `${bed.participant.firstName} ${bed.participant.lastName}` }
					: null,
			},
		};
	},
});

export const unassignBed = defineTool({
	name: 'unassign_bed',
	description:
		'Desasigna la cama (queda libre). El participante no se borra — solo pierde la cama.',
	input: z.object({
		bedId: z.string().describe('ID de la cama'),
	}),
	permission: 'house:update',
	write: true,
	handler: async ({ bedId }, api) => {
		const bed = await api.put(`/retreat-beds/${bedId}/assign`, { participantId: null });
		return {
			ok: true,
			bed: { id: bed.id ?? bedId, room: bed.roomNumber, bed: bed.bedNumber, occupant: null },
		};
	},
});

registerTool(assignBed);
registerTool(unassignBed);
