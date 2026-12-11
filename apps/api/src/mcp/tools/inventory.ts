import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

export const getInventory = defineTool({
	name: 'get_inventory',
	description:
		'Inventario del retiro: item, cantidad requerida vs actual, categoría y caja. Con onlyAlerts solo devuelve los faltantes.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		onlyAlerts: z.boolean().optional().describe('Solo items con faltante (default: todo)'),
	}),
	permission: 'retreatInventory:read',
	write: false,
	handler: async ({ retreatId, onlyAlerts }, api) => {
		if (onlyAlerts) {
			// The alerts route answers a flat shape of its own.
			const alerts = await api.get(`/inventory/retreat/${retreatId}/alerts`);
			return (Array.isArray(alerts) ? alerts : []).map((a: any) => ({
				id: a.id,
				name: a.itemName ?? null,
				category: a.categoryName ?? null,
				unit: a.unit ?? null,
				requiredQuantity: a.requiredQuantity ?? null,
				currentQuantity: a.currentQuantity ?? null,
				missing: a.deficit ?? null,
				boxLabel: a.boxLabel ?? null,
			}));
		}
		const rows = await api.get(`/inventory/retreat/${retreatId}`);
		return (Array.isArray(rows) ? rows : []).map((row: any) => ({
			id: row.id,
			name: row.customName ?? row.inventoryItem?.name ?? null,
			category: row.customCategory?.name ?? row.inventoryItem?.category?.name ?? null,
			unit: row.customUnit ?? row.inventoryItem?.unit ?? null,
			requiredQuantity: row.requiredQuantity ?? null,
			currentQuantity: row.currentQuantity ?? null,
			isSufficient: row.isSufficient === true,
			status: row.status ?? null,
			boxLabel: row.boxLabel ?? null,
		}));
	},
});

registerTool(getInventory);

export const updateInventoryQuantity = defineTool({
	name: 'update_inventory_quantity',
	description:
		'Actualiza la cantidad actual de un item del inventario del retiro. Con notes registra por qué cambió.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		itemId: z.string().describe('ID del item en el inventario del retiro (el id que devuelve get_inventory)'),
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
				name: updated.customName ?? updated.inventoryItem?.name ?? null,
				currentQuantity: updated.currentQuantity ?? currentQuantity,
			},
		};
	},
});

registerTool(updateInventoryQuantity);
