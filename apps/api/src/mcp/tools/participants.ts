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

/** Whitelist del ficha (nunca spread): id + nombre + contacto visible. */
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
	}),
	permission: 'participant:read',
	write: false,
	handler: async ({ participantId }, api) => {
		const p = await api.get(`/participants/${participantId}`);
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
		'Reporte de playeras del retiro: tallas por tipo (caminante/servidor) y totales para el pedido.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'participant:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		return api.get(`/retreats/${retreatId}/shirt-report`);
	},
});

registerTool(listParticipants);
registerTool(searchParticipants);
registerTool(getParticipant);
registerTool(getShirtReport);
