import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const assignResponsibility = defineTool({
	name: 'assign_responsibility',
	description:
		'Asigna una responsabilidad a un participante del retiro. Devuelve la responsabilidad con su asignado.',
	input: z.object({
		responsabilityId: z.string().describe('ID de la responsabilidad'),
		participantId: z.string().describe('ID del participante (caminante o servidor del retiro)'),
	}),
	permission: 'responsability:assign',
	write: true,
	handler: async ({ responsabilityId, participantId }, api) => {
		const updated = await api.post(`/retreat-responsibilities/${responsabilityId}/assign`, { participantId });
		return {
			ok: true,
			responsability: {
				id: updated.id ?? responsabilityId,
				name: updated.name ?? null,
				assignedTo: updated.participant
					? { id: updated.participant.id, name: `${updated.participant.firstName} ${updated.participant.lastName}` }
					: null,
			},
		};
	},
});

export const unassignResponsibility = defineTool({
	name: 'unassign_responsibility',
	description:
		'Desasigna una responsabilidad (queda sin responsable, no se borra).',
	input: z.object({
		responsabilityId: z.string().describe('ID de la responsabilidad'),
	}),
	permission: 'responsability:unassign',
	write: true,
	handler: async ({ responsabilityId }, api) => {
		const updated = await api.post(`/retreat-responsibilities/${responsabilityId}/unassign`);
		return {
			ok: true,
			responsability: { id: updated.id ?? responsabilityId, name: updated.name ?? null, assignedTo: null },
		};
	},
});

registerTool(assignResponsibility);
registerTool(unassignResponsibility);
