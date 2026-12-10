import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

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

export const assignWalkerToTable = defineTool({
	name: 'assign_walker_to_table',
	description:
		'Asigna un caminante a una mesa. Falla si no es caminante, está cancelado o la mesa ya tiene 7. Devuelve la mesa resultante.',
	input: z.object({
		tableId: z.string().describe('ID de la mesa destino'),
		participantId: z.string().describe('ID del participante (caminante)'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ tableId, participantId }, api) => {
		const updated = await api.post(`/tables/${tableId}/walkers`, { participantId });
		return {
			ok: true,
			table: { id: updated.id, name: updated.name },
			walkersCount: (updated.walkers ?? []).filter((w: any) => !w.isCancelled).length,
		};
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
		return {
			ok: true,
			table: { id: updated.id ?? tableId, name: updated.name ?? null },
			walkersCount: (updated.walkers ?? []).filter((w: any) => !w.isCancelled).length,
		};
	},
});

export const moveWalkerToTable = defineTool({
	name: 'move_walker_to_table',
	description:
		'Mueve un caminante a otra mesa: lo quita de su mesa actual y lo asigna a la nueva. Si la nueva asignación falla, lo regresa a su mesa original y reporta el error.',
	input: z.object({
		participantId: z.string().describe('ID del caminante'),
		toTableId: z.string().describe('ID de la mesa destino'),
	}),
	permission: 'table:update',
	write: true,
	handler: async ({ participantId, toTableId }, api) => {
		const participant = await api.get(`/participants/${participantId}`);
		const fromTableId = participant.tableMesa?.id ?? null;
		if (fromTableId) {
			await api.delete(`/tables/${fromTableId}/walkers/${participantId}`);
		}
		try {
			const updated = await api.post(`/tables/${toTableId}/walkers`, { participantId });
			return {
				ok: true,
				fromTableId,
				table: { id: updated.id, name: updated.name },
				walkersCount: (updated.walkers ?? []).filter((w: any) => !w.isCancelled).length,
			};
		} catch (error) {
			if (fromTableId) {
				await api.post(`/tables/${fromTableId}/walkers`, { participantId });
			}
			const { messageFor } = await import('../errors');
			return { ok: false, error: messageFor(error), fromTableId };
		}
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
