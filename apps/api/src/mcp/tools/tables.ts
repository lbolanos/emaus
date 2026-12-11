import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';
import { ApiError } from '../apiClient';

const TYPE_LABEL: Record<string, string> = {
	walker: 'caminante',
	server: 'servidor',
	partial_server: 'servidor parcial',
	waiting: 'en espera',
};

/**
 * The participant as the table's retreat sees them. The API answers a wrong
 * type or a cancelled participant with a bare 500, so the rule is checked
 * here first and reported as something the user can fix.
 */
async function participantAtTable(
	api: any,
	tableId: string,
	participantId: string,
	requiredType: 'walker' | 'server',
) {
	const table = await api.get(`/tables/${tableId}`);
	const participant = await api.get(`/participants/${participantId}`, { retreatId: table.retreatId });
	const type = TYPE_LABEL[participant.type] ?? participant.type ?? 'sin tipo';
	const who = `${[participant.firstName, participant.lastName].filter(Boolean).join(' ')} (${type})`;
	if (participant.type !== requiredType) {
		throw new ApiError(
			400,
			requiredType === 'walker'
				? `Solo los caminantes se sientan en una mesa y ${who} no es caminante en ese retiro.`
				: `Solo los servidores pueden ser líder o colíder de mesa y ${who} no es servidor en ese retiro.`,
		);
	}
	if (participant.isCancelled) {
		throw new ApiError(409, `${who} está cancelado en ese retiro.`);
	}
	return participant;
}

export const getTableAssignments = defineTool({
	name: 'get_table_assignments',
	description:
		'Mesas de un retiro con sus líderes y caminantes. Úsala para ver cómo están armadas las mesas o antes de mover a alguien.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'table:list',
	write: false,
	handler: async ({ retreatId }, api) => {
		const tables = await api.get(`/tables/retreat/${retreatId}`);
		return tables.map((t: any) => ({
			id: t.id,
			name: t.name,
			lider: t.lider ? { id: t.lider.id, name: `${t.lider.firstName} ${t.lider.lastName}` } : null,
			colider1: t.colider1 ? { id: t.colider1.id, name: `${t.colider1.firstName} ${t.colider1.lastName}` } : null,
			colider2: t.colider2 ? { id: t.colider2.id, name: `${t.colider2.firstName} ${t.colider2.lastName}` } : null,
			walkers: (t.walkers ?? []).map((w: any) => ({
				id: w.id,
				name: `${w.firstName} ${w.lastName}`,
				isCancelled: w.isCancelled ?? false,
			})),
			walkersCount: (t.walkers ?? []).filter((w: any) => !w.isCancelled).length,
		}));
	},
});

registerTool(getTableAssignments);

const assignedTable = (updated: any, fallbackId: string) => ({
	ok: true,
	table: { id: updated.id ?? fallbackId, name: updated.name ?? null },
	walkersCount: (updated.walkers ?? []).filter((w: any) => !w.isCancelled).length,
});

export const assignWalkerToTable = defineTool({
	name: 'assign_walker_to_table',
	description:
		'Asigna un caminante a una mesa. Falla si no es caminante del retiro o está cancelado. Devuelve la mesa resultante.',
	input: z.object({
		tableId: z.string().describe('ID de la mesa destino'),
		participantId: z.string().describe('ID del participante (caminante)'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ tableId, participantId }, api) => {
		await participantAtTable(api, tableId, participantId, 'walker');
		const updated = await api.post(`/tables/${tableId}/walkers`, { participantId });
		return assignedTable(updated, tableId);
	},
});

export const unassignWalkerFromTable = defineTool({
	name: 'unassign_walker_from_table',
	description:
		'Quita a un caminante de su mesa. Devuelve la mesa resultante.',
	input: z.object({
		tableId: z.string().describe('ID de la mesa'),
		walkerId: z.string().describe('ID del caminante a quitar'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ tableId, walkerId }, api) => {
		const updated = await api.delete(`/tables/${tableId}/walkers/${walkerId}`);
		return assignedTable(updated, tableId);
	},
});

// A walker's table is one column on their per-retreat row: assigning them to
// a new table of the retreat already moves them. Nothing is removed first,
// so there is no half-moved state to roll back from.
export const moveWalkerToTable = defineTool({
	name: 'move_walker_to_table',
	description:
		'Mueve un caminante a otra mesa del mismo retiro: la mesa anterior queda libre. Si la nueva asignación falla, el caminante no se mueve. Devuelve la mesa de origen y la de destino.',
	input: z.object({
		participantId: z.string().describe('ID del caminante'),
		toTableId: z.string().describe('ID de la mesa destino'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ participantId, toTableId }, api) => {
		const participant = await participantAtTable(api, toTableId, participantId, 'walker');
		const fromTableId = participant.tableMesa?.id ?? null;
		const updated = await api.post(`/tables/${toTableId}/walkers`, { participantId });
		return { ...assignedTable(updated, toTableId), fromTableId };
	},
});

export const setTableLeader = defineTool({
	name: 'set_table_leader',
	description:
		'Asigna un servidor como líder, colíder 1 o colíder 2 de una mesa.',
	input: z.object({
		tableId: z.string().describe('ID de la mesa'),
		role: z.enum(['lider', 'colider1', 'colider2']).describe('Puesto a asignar'),
		participantId: z.string().describe('ID del servidor'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ tableId, role, participantId }, api) => {
		await participantAtTable(api, tableId, participantId, 'server');
		const updated = await api.post(`/tables/${tableId}/leader/${role}`, { participantId });
		return {
			ok: true,
			table: { id: updated.id, name: updated.name },
			role,
			leader: updated[role] ? `${updated[role].firstName} ${updated[role].lastName}` : null,
		};
	},
});

export const removeTableLeader = defineTool({
	name: 'remove_table_leader',
	description:
		'Desasigna el líder, colíder 1 o colíder 2 de una mesa.',
	input: z.object({
		tableId: z.string().describe('ID de la mesa'),
		role: z.enum(['lider', 'colider1', 'colider2']).describe('Puesto a desasignar'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ tableId, role }, api) => {
		const updated = await api.delete(`/tables/${tableId}/leader/${role}`);
		return {
			ok: true,
			table: { id: updated.id ?? tableId, name: updated.name ?? null },
			role,
		};
	},
});

registerTool(assignWalkerToTable);
registerTool(unassignWalkerFromTable);
registerTool(moveWalkerToTable);
registerTool(setTableLeader);
registerTool(removeTableLeader);
