import { z } from 'zod4';
import { defineTool, idSchema, registerTool } from '../toolRegistry';

const PAYMENT_METHOD = z.enum(['cash', 'transfer', 'check', 'card', 'other']);
const DATE_ONLY = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, 'Debe ir como AAAA-MM-DD')
	.optional()
	.describe('Fecha del pago AAAA-MM-DD');

export const getPaymentSummary = defineTool({
	name: 'get_payment_summary',
	description:
		'Resumen de pagos del retiro: total esperado, cobrado y pendiente, cuántos están al día y, por cada participante con pagos, cuánto pagó y cuándo fue su último pago. No devuelve fichas ni saldos individuales (para eso está get_participant).',
	input: z.object({
		retreatId: idSchema('ID del retiro'),
	}),
	permission: 'payment:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		// The API embeds whole participant fichas in this payload (address,
		// phones, even the data-deletion token), and their computed balances
		// come out as 0 / "unpaid" because their payments are not loaded there:
		// only the summary's own numbers leave through here.
		const summary = await api.get(`/payments/retreat/${retreatId}/summary`);
		return {
			retreatId: summary?.retreatId ?? retreatId,
			totalExpected: summary?.totalExpected ?? null,
			totalPaid: summary?.totalPaid ?? null,
			totalPayments: summary?.totalPayments ?? null,
			totalRemaining: summary?.totalRemaining ?? null,
			totalParticipants: summary?.totalParticipants ?? null,
			participantsWithPayments: summary?.participantsWithPayments ?? null,
			pazYSalvoCount: summary?.pazYSalvoCount ?? null,
			participants: (Array.isArray(summary?.participantPayments) ? summary.participantPayments : []).map(
				(entry: any) => {
					const participant = entry.participant ?? {};
					const dates = (Array.isArray(entry.payments) ? entry.payments : [])
						.map((payment: any) => Date.parse(payment.paymentDate))
						.filter(Number.isFinite);
					return {
						id: participant.id ?? null,
						name: [participant.firstName, participant.lastName].filter(Boolean).join(' '),
						totalPaid: entry.totalPaid ?? 0,
						lastPaymentDate: dates.length ? new Date(Math.max(...dates)).toISOString().slice(0, 10) : null,
					};
				},
			),
		};
	},
});

export const listPayments = defineTool({
	name: 'list_payments',
	description:
		'Pagos registrados de un retiro: monto, método, fecha y quién lo registró. Por retiro completo o por participante.',
	input: z.object({
		retreatId: idSchema('ID del retiro (usa este o participantId)').optional(),
		participantId: idSchema('ID del participante (usa este o retreatId)').optional(),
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
			// Not `notes`: that key is a health field of the participant, and the
			// sanitizer strips it wherever it finds it.
			paymentNotes: p.notes ?? null,
			recordedBy: p.recordedByUser ? p.recordedByUser.displayName : null,
		}));
	},
});

export const listDebts = defineTool({
	name: 'list_debts',
	description:
		'Deudas registradas de un retiro: quién debe, cuánto y desde cuándo.',
	input: z.object({
		retreatId: idSchema('ID del retiro'),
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

/** Where "today" is read when no date is given: the app's own rule for a retreat. */
const DEFAULT_RETREAT_ZONE = 'America/Mexico_City';

/**
 * The calendar date of `now` in a timezone, "AAAA-MM-DD": the day the people
 * there mean. A bare `toISOString().slice(0, 10)` reads UTC and, after 18:00
 * in CDMX, is already tomorrow.
 */
export function todayIn(timeZone: string, now = new Date()): string {
	const read = (zone: string) => {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
		}).formatToParts(now);
		const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
		return `${get('year')}-${get('month')}-${get('day')}`;
	};
	try {
		return read(timeZone);
	} catch {
		// Not a timezone Intl knows: the default one is.
		return read(DEFAULT_RETREAT_ZONE);
	}
}

export const recordPayment = defineTool({
	name: 'record_payment',
	description:
		'Registra un pago de un participante: monto, método (cash/transfer/check/card/other), fecha opcional y notas. Sin fecha cuenta como hoy en la zona del retiro. Devuelve el pago creado con su id y su fecha.',
	input: z.object({
		retreatId: idSchema('ID del retiro'),
		participantId: idSchema('ID del participante'),
		amount: z.number().positive().describe('Monto del pago'),
		paymentMethod: PAYMENT_METHOD.describe('Método de pago'),
		// The API keeps the LOCAL calendar date of what it parses: a bare
		// "AAAA-MM-DD" is UTC midnight and lands on the previous day in
		// America/Mexico_City, noon keeps the date the user meant.
		paymentDate: DATE_ONLY.describe('Fecha del pago AAAA-MM-DD (si no se indica: hoy en la zona del retiro)'),
		notes: z.string().optional().describe('Notas'),
	}),
	permission: 'payment:create',
	write: true,
	handler: async ({ retreatId, participantId, amount, paymentMethod, paymentDate, notes }, api) => {
		// The API requires the date: without one the payment never gets stored.
		// "Today" is read in the retreat's zone, where the app reads it too
		// (retreat.timezone, else the house's, else CDMX).
		let day = paymentDate;
		if (!day) {
			const retreat = await api.get(`/retreats/${retreatId}`);
			day = todayIn(retreat?.timezone ?? retreat?.house?.timezone ?? DEFAULT_RETREAT_ZONE);
		}
		// Not idempotent: the server is stateless and has no call identifier
		// it can trust to be unique (a client may reuse its JSON-RPC ids), so
		// a key derived from one could replay a legitimate second payment.
		const created = await api.post('/payments', {
			participantId,
			retreatId,
			amount,
			paymentMethod,
			paymentDate: `${day}T12:00:00`,
			...(notes ? { notes } : {}),
		});
		return {
			ok: true,
			payment: { id: created.id, amount: created.amount, paymentMethod: created.paymentMethod, paymentDate: day },
		};
	},
});

export const updatePayment = defineTool({
	name: 'update_payment',
	description:
		'Actualiza un pago registrado: monto, método, fecha o notas. Devuelve el pago actualizado.',
	input: z.object({
		paymentId: idSchema('ID del pago'),
		amount: z.number().positive().optional().describe('Nuevo monto'),
		paymentMethod: PAYMENT_METHOD.optional().describe('Nuevo método'),
		// Same noon rule as record_payment.
		paymentDate: DATE_ONLY,
		notes: z.string().optional().describe('Notas'),
	}),
	permission: 'payment:update',
	write: true,
	handler: async ({ paymentId, paymentDate, ...updates }, api) => {
		const clean = Object.fromEntries(Object.entries(updates).filter(([, v]) => v !== undefined));
		if (paymentDate) clean.paymentDate = `${paymentDate}T12:00:00`;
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
