import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

const listInput = {
	retreatId: z.string().describe('ID del retiro'),
	type: z
		.enum(['walker', 'server', 'waiting'])
		.optional()
		.describe('Filtra por tipo: caminante, servidor o en espera'),
	includeCancelled: z.boolean().optional().describe('Incluir cancelados (default: no)'),
	limit: z.number().int().max(200).optional().describe('Tope de resultados (default 100)'),
};

/** Ficha whitelist (never spread): id + name + visible contact info. */
function toRow(p: any) {
	return {
		id: p.id,
		idOnRetreat: p.id_on_retreat ?? p.idOnRetreat ?? null,
		name: [p.firstName, p.lastName].filter(Boolean).join(' '),
		nickname: p.nickname ?? null,
		type: p.type ?? null,
		cellPhone: p.cellPhone ?? null,
		email: p.email ?? null,
		isCancelled: p.isCancelled ?? false,
		retreatId: p.retreatId ?? null,
		table: p.tableMesa ? { id: p.tableMesa.id, name: p.tableMesa.name } : null,
	};
}

export const listParticipants = defineTool({
	name: 'list_participants',
	description:
		'Lista participantes de un retiro con nombre, contacto, tipo y mesa. Filtra por tipo; por defecto excluye cancelados. Para buscar por nombre/teléfono usa search_participants.',
	input: z.object({ ...listInput, offset: z.number().int().optional().describe('Salto para paginar') }),
	permission: 'participant:list',
	write: false,
	handler: async ({ retreatId, type, includeCancelled, limit, offset }, api) => {
		const rows = await api.get('/participants', {
			retreatId,
			...(type ? { type } : {}),
			...(includeCancelled ? { isCancelled: 'true' } : {}),
		});
		const start = offset ?? 0;
		return (Array.isArray(rows) ? rows : [])
			.slice(start, start + (limit ?? 100))
			.map(toRow);
	},
});

export const searchParticipants = defineTool({
	name: 'search_participants',
	description:
		'Busca participantes de un retiro por nombre, apellido, apodo, teléfono o correo (parcial, sin mayúsculas). Devuelve todos los candidatos — no elige por ti.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		query: z.string().describe('Texto a buscar: nombre, apellido, teléfono o correo'),
	}),
	permission: 'participant:list',
	write: false,
	handler: async ({ retreatId, query }, api) => {
		const rows = await api.get('/participants', { retreatId });
		const q = query.toLowerCase();
		return (Array.isArray(rows) ? rows : [])
			.filter((p: any) =>
				[`${p.firstName} ${p.lastName}`, p.nickname, p.cellPhone, p.email]
					.filter(Boolean)
					.some((s: string) => String(s).toLowerCase().includes(q)),
			)
			.slice(0, 50)
			.map(toRow);
	},
});

export const getParticipant = defineTool({
	name: 'get_participant',
	description:
		'Ficha de un participante: datos personales, contacto, pagos resumidos y mesa/cama. No incluye salud ni contactos de emergencia — esos datos no salen por aquí.',
	input: z.object({
		participantId: z.string().describe('ID del participante'),
		retreatId: z
			.string()
			.optional()
			.describe('Retiro desde el que se mira (obligatorio si la persona asiste a varios)'),
	}),
	permission: 'participant:read',
	write: false,
	handler: async ({ participantId, retreatId }, api) => {
		// Without includePayments the API omits the payments relation and the
		// ficha's totals come back as 0 / 'unpaid' for everyone.
		const p = await api.get(`/participants/${participantId}`, {
			includePayments: 'true',
			...(retreatId ? { retreatId } : {}),
		});
		return {
			id: p.id,
			name: [p.firstName, p.lastName].filter(Boolean).join(' '),
			nickname: p.nickname ?? null,
			type: p.type ?? null,
			cellPhone: p.cellPhone ?? null,
			homePhone: p.homePhone ?? null,
			email: p.email ?? null,
			parish: p.parish ?? null,
			birthDate: p.birthDate ?? null,
			isCancelled: p.isCancelled ?? false,
			retreatId: p.retreatId ?? null,
			isScholarship: p.isScholarship ?? false,
			paysAtHouse: p.paysAtHouse ?? false,
			paymentStatus: p.paymentStatus ?? null,
			totalPaid: p.totalPaid ?? null,
			paymentRemaining: p.paymentRemaining ?? null,
			table: p.tableMesa ? { id: p.tableMesa.id, name: p.tableMesa.name } : null,
			bed: p.retreatBed ? { id: p.retreatBed.id, room: p.retreatBed.roomNumber } : null,
		};
	},
});

export const getShirtReport = defineTool({
	name: 'get_shirt_report',
	description:
		'Reporte de prendas del retiro: tipos con tallas y precio, tallas de caminantes para el pedido, carga por participante y total.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'participant:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		// Only what the report is about: the API's rows also carry each
		// participant's phone and country.
		const report = await api.get(`/retreats/${retreatId}/shirt-report`);
		return {
			shirtTypes: (Array.isArray(report?.shirtTypes) ? report.shirtTypes : []).map((t: any) => ({
				id: t.id,
				name: t.name,
				color: t.color ?? null,
				price: t.price ?? null,
				availableSizes: t.availableSizes ?? null,
			})),
			walkerCount: report?.walkerCount ?? null,
			walkerShirts: report?.walkerShirts ?? [],
			totalCharge: report?.totalCharge ?? null,
			estimate: report?.estimate ?? null,
			participants: (Array.isArray(report?.participants) ? report.participants : []).map((p: any) => ({
				id: p.participantId,
				name: [p.firstName, p.lastName].filter(Boolean).join(' '),
				type: p.type ?? null,
				shirts: p.shirts ?? [],
				shirtCharge: p.shirtCharge ?? null,
				shirtOrderConfirmedAt: p.shirtOrderConfirmedAt ?? null,
			})),
		};
	},
});

registerTool(listParticipants);
registerTool(searchParticipants);
registerTool(getParticipant);
registerTool(getShirtReport);

const UPDATE_FIELDS = {
	firstName: z.string().optional().describe('Nombre'),
	lastName: z.string().optional().describe('Apellidos'),
	nickname: z.string().optional().describe('Apodo'),
	cellPhone: z.string().optional().describe('Celular'),
	homePhone: z.string().optional().describe('Teléfono de casa'),
	workPhone: z.string().optional().describe('Teléfono de trabajo'),
	parish: z.string().optional().describe('Parroquia'),
	occupation: z.string().optional().describe('Ocupación'),
	isCancelled: z.boolean().optional().describe('Cancelar participación (soft — no borra la ficha)'),
	type: z.enum(['walker', 'server', 'waiting']).optional().describe('Tipo: caminante, servidor o en espera'),
} as const;

export const updateParticipant = defineTool({
	name: 'update_participant',
	description:
		'Actualiza campos de la ficha de un participante. También cambia el tipo (walker/server/waiting) o cancela la participación (isCancelled). El correo NO se cambia aquí — tiene su propio flujo con verificación. No incluye datos de salud. Si la persona asiste a varios retiros, manda retreatId.',
	input: z.object({
		participantId: z.string().describe('ID del participante'),
		retreatId: z
			.string()
			.optional()
			.describe('Retiro desde el que se edita (obligatorio si la persona asiste a varios)'),
		...UPDATE_FIELDS,
	}),
	permission: 'participant:update',
	write: true,
	handler: async ({ participantId, retreatId, ...fields }, api) => {
		const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
		// The API writes the per-retreat row of this context (else the ficha's
		// primary retreat) and checks participant:update there.
		if (retreatId) clean.contextRetreatId = retreatId;
		const updated = await api.put(`/participants/${participantId}`, clean);
		return {
			ok: true,
			participant: {
				id: updated.id,
				name: `${updated.firstName} ${updated.lastName}`,
				type: updated.type ?? null,
				isCancelled: updated.isCancelled ?? false,
				cellPhone: updated.cellPhone ?? null,
			},
			updatedFields: Object.keys(fields).filter((k) => fields[k as keyof typeof fields] !== undefined),
		};
	},
});

export const checkInParticipant = defineTool({
	name: 'check_in_participant',
	description:
		'Registra la llegada (check-in) de un participante al retiro en recepción. Con checkOut en true deshace el check-in. Devuelve el estado real que guardó el sistema.',
	input: z.object({
		participantId: z.string().describe('ID del participante'),
		retreatId: z.string().describe('ID del retiro'),
		checkOut: z.boolean().optional().describe('True para deshacer el check-in (default: false)'),
		occurredAt: z.string().optional().describe('Hora real de la llegada, ISO 8601 (default: ahora)'),
	}),
	permission: 'participant:update',
	write: true,
	handler: async ({ participantId, retreatId, checkOut, occurredAt }, api) => {
		// The API treats a MISSING checkedIn as false: omitting it would check
		// the participant OUT while this tool reported success.
		const result = await api.put(`/participants/${participantId}/checkin`, {
			retreatId,
			checkedIn: checkOut !== true,
			...(occurredAt ? { occurredAt } : {}),
		});
		return {
			ok: true,
			participant: {
				id: participantId,
				// Reported from what the API stored, never assumed.
				checkedIn: result?.checkedIn === true || result?.checkedIn === 'true',
				checkedInAt: result?.checkedInAt ?? null,
			},
		};
	},
});

registerTool(updateParticipant);
registerTool(checkInParticipant);
