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
