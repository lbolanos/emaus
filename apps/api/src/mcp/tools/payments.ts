import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const getPaymentSummary = defineTool({
	name: 'get_payment_summary',
	description:
		'Resumen de pagos del retiro: total esperado, cobrado, pendiente y cuántos caminantes van al día.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'payment:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		return api.get(`/payments/retreat/${retreatId}/summary`);
	},
});

export const listPayments = defineTool({
	name: 'list_payments',
	description:
		'Pagos registrados de un retiro: monto, método, fecha y quién lo registró. Por retiro completo o por participante.',
	input: z.object({
		retreatId: z.string().optional().describe('ID del retiro (usa este o participantId)'),
		participantId: z.string().optional().describe('ID del participante (usa este o retreatId)'),
	}),
	permission: 'payment:read',
	write: false,
	handler: async ({ retreatId, participantId }, api) => {
		const rows = retreatId
			? await api.get(`/payments/retreat/${retreatId}`)
			: await api.get(`/payments/participant/${participantId}`);
		return (Array.isArray(rows) ? rows : []).map((p: any) => ({
			id: p.id,
			participant: p.participant
				? { id: p.participant.id, name: `${p.participant.firstName} ${p.participant.lastName}` }
				: { id: p.participantId ?? null },
			amount: p.amount,
			paymentMethod: p.paymentMethod,
			paymentDate: p.paymentDate,
			notes: p.notes ?? null,
			recordedBy: p.recordedByUser ? p.recordedByUser.displayName : null,
		}));
	},
});

export const listDebts = defineTool({
	name: 'list_debts',
	description:
		'Deudas registradas de un retiro: quién debe, cuánto y desde cuándo.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'payment:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		const rows = await api.get(`/participant-debts/retreat/${retreatId}`);
		return (Array.isArray(rows) ? rows : []).map((d: any) => ({
			id: d.id,
			participant: d.participant
				? { id: d.participant.id, name: `${d.participant.firstName} ${d.participant.lastName}` }
				: { id: d.participantId ?? null },
			amount: d.amount,
			description: d.description ?? null,
			date: d.date ?? d.createdAt ?? null,
		}));
	},
});

registerTool(getPaymentSummary);
registerTool(listPayments);
registerTool(listDebts);
