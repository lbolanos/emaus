import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';
import { ApiError } from '../apiClient';

const nameOf = (p: any) => [p?.firstName, p?.lastName].filter(Boolean).join(' ');

const summary = (responsability: any, fallbackId: string) => ({
	id: responsability?.id ?? fallbackId,
	name: responsability?.name ?? null,
	assignedTo: responsability?.participant
		? { id: responsability.participant.id, name: nameOf(responsability.participant) }
		: null,
});

// Same routes the web uses (responsabilityStore). The older
// /retreat-responsibilities/:id/assign|unassign needs permissions that no
// migration grants to any role, so it answers 403 for everyone, superadmin
// included.
export const assignResponsibility = defineTool({
	name: 'assign_responsibility',
	description:
		'Asigna una responsabilidad a un participante del retiro. Devuelve la responsabilidad con su asignado.',
	input: z.object({
		responsabilityId: z.string().describe('ID de la responsabilidad'),
		participantId: z.string().describe('ID del participante (caminante o servidor del retiro)'),
	}),
	permission: 'responsability:update',
	write: true,
	handler: async ({ responsabilityId, participantId }, api) => {
		const updated = await api.post(`/responsibilities/${responsabilityId}/assign`, { participantId });
		const assignedTo = updated?.participant
			? { id: updated.participant.id, name: nameOf(updated.participant) }
			: // The route does not always echo the assignee: report the id that was sent.
				{ id: participantId, name: null };
		return { ok: true, responsability: { ...summary(updated, responsabilityId), assignedTo } };
	},
});

export const unassignResponsibility = defineTool({
	name: 'unassign_responsibility',
	description:
		'Desasigna una responsabilidad (queda sin responsable, no se borra). Devuelve la responsabilidad.',
	input: z.object({
		responsabilityId: z.string().describe('ID de la responsabilidad'),
	}),
	permission: 'responsability:update',
	write: true,
	handler: async ({ responsabilityId }, api) => {
		// The route names the assignee in the path: read who holds it first.
		const existing = await api.get(`/responsibilities/${responsabilityId}`);
		if (!existing?.participantId) {
			throw new ApiError(409, 'La responsabilidad ya está sin asignar');
		}
		const updated = await api.delete(`/responsibilities/${responsabilityId}/assign/${existing.participantId}`);
		return { ok: true, responsability: summary(updated, responsabilityId) };
	},
});

registerTool(assignResponsibility);
registerTool(unassignResponsibility);
