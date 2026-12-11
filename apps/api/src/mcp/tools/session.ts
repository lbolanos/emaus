import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';
import { ApiError } from '../apiClient';

export const whoami = defineTool({
	name: 'whoami',
	description:
		'Quién eres en Emaús: tu usuario, tus roles globales y, por cada retiro al que tienes acceso, tu rol y tus permisos efectivos. Úsala primero para saber qué puedes hacer y con qué IDs.',
	input: z.object({}),
	permission: null,
	write: false,
	handler: async (_input, api) => {
		return api.get('/api-tokens/whoami');
	},
});

export const listMyRetreats = defineTool({
	name: 'list_my_retreats',
	description:
		'Lista los retiros con los que tienes vínculo (rol activo): id, nombre, fechas y tu rol. De aquí salen los retreatId que piden las demás herramientas.',
	input: z.object({}),
	permission: 'retreat:read',
	write: false,
	handler: async (_input, api) => {
		const rows = await api.get('/retreats/attended');
		return rows.map((r: any) => ({
			id: r.retreatId ?? r.id,
			parish: r.parish,
			startDate: r.startDate,
			endDate: r.endDate,
			role: r.roleInRetreat ?? r.role ?? null,
		}));
	},
});

void ApiError;

// Registered into the catalog on import (server.ts imports this module).
registerTool(whoami);
registerTool(listMyRetreats);
