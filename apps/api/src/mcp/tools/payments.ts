import { randomUUID } from 'node:crypto';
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

export const recordPayment = defineTool({
	name: 'record_payment',
	description:
		'Registra un pago de un participante: monto, método (cash/transfer/check/card/other), fecha opcional y notas. Devuelve el pago creado con su id.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		participantId: z.string().describe('ID del participante'),
		amount: z.number().positive().describe('Monto del pago'),
		paymentMethod: z.enum(['cash', 'transfer', 'check', 'card', 'other']).describe('Método de pago'),
		paymentDate: z.string().optional().describe('Fecha del pago YYYY-MM-DD (default: hoy)'),
		notes: z.string().optional().describe('Notas'),
	}),
	permission: 'payment:create',
	write: true,
	handler: async ({ retreatId, participantId, amount, paymentMethod, paymentDate, notes }, api) => {
		const created = await api.post(
			'/payments',
			{
				participantId,
				retreatId,
				amount,
				paymentMethod,
				...(paymentDate ? { paymentDate: `${paymentDate}T12:00:00` } : {}),
				...(notes ? { notes } : {}),
			},
			// Idempotency (specs/offline-mode): a retry does not duplicate the payment.
			{ idempotencyKey: randomUUID() },
		);
		return {
			ok: true,
			payment: { id: created.id, amount: created.amount, paymentMethod: created.paymentMethod },
		};
	},
});

export const updatePayment = defineTool({
	name: 'update_payment',
	description:
		'Actualiza un pago registrado: monto, método, fecha o notas. Devuelve el pago actualizado.',
	input: z.object({
		paymentId: z.string().describe('ID del pago'),
		amount: z.number().positive().optional().describe('Nuevo monto'),
		paymentMethod: z.enum(['cash', 'transfer', 'check', 'card', 'other']).optional().describe('Nuevo método'),
		notes: z.string().optional().describe('Notas'),
	}),
	permission: 'payment:update',
	write: true,
	handler: async ({ paymentId, ...updates }, api) => {
		const clean = Object.fromEntries(Object.entries(updates).filter(([, v]) => v !== undefined));
		const updated = await api.put(`/payments/${paymentId}`, clean);
		return {
			ok: true,
			payment: { id: updated.id, amount: updated.amount, paymentMethod: updated.paymentMethod },
		};
	},
});

registerTool(getPaymentSummary);
registerTool(listPayments);
registerTool(listDebts);
registerTool(recordPayment);
registerTool(updatePayment);
