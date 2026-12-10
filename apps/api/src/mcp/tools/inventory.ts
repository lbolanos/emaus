import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const getInventory = defineTool({
	name: 'get_inventory',
	description:
		'Inventario del retiro: item, cantidad requerida vs actual, categoría y notas. Con alerts:true solo devuelve los faltantes.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		onlyAlerts: z.boolean().optional().describe('Solo items con faltante (default: todo)'),
	}),
	permission: 'retreatInventory:read',
	write: false,
	handler: async ({ retreatId, onlyAlerts }, api) => {
		if (onlyAlerts) {
			return api.get(`/inventory/retreat/${retreatId}/alerts`);
		}
		return api.get(`/inventory/retreat/${retreatId}`);
	},
});

registerTool(getInventory);

export const updateInventoryQuantity = defineTool({
	name: 'update_inventory_quantity',
	description:
		'Actualiza la cantidad actual de un item del inventario del retiro. Con notes registra por qué cambió.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		itemId: z.string().describe('ID del item en el inventario del retiro'),
		currentQuantity: z.number().int().min(0).describe('Cantidad actual'),
		notes: z.string().optional().describe('Nota del cambio'),
	}),
	permission: 'retreatInventory:update',
	write: true,
	handler: async ({ retreatId, itemId, currentQuantity, notes }, api) => {
		const updated = await api.put(`/inventory/retreat/${retreatId}/${itemId}`, {
			currentQuantity,
			...(notes ? { notes } : {}),
		});
		return {
			ok: true,
			item: {
				id: updated.id ?? itemId,
				name: updated.item?.name ?? updated.name ?? null,
				currentQuantity: updated.currentQuantity ?? currentQuantity,
			},
		};
	},
});

registerTool(updateInventoryQuantity);
