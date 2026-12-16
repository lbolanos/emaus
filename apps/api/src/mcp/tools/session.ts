import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';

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
		'Lista los retiros que puedes operar (rol activo o retiros que creaste): id, nombre, fechas, casa, tu rol y cuántas personas de cada retiro pidieron no usar el asistente. De aquí salen los retreatId que piden las demás herramientas. Si aiAssistantRefusals es mayor que 0, las demás herramientas no pueden operar ese retiro: díselo al administrador, que sí puede trabajar en la web.',
	input: z.object({}),
	permission: 'retreat:read',
	write: false,
	handler: async (_input, api) => {
		// GET /retreats is the operable set (active membership or creator).
		// /retreats/attended is NOT: it lists retreats attended as a
		// participant and carries no role.
		const [retreats, me] = await Promise.all([api.get('/retreats'), api.get('/api-tokens/whoami')]);
		const isSuperadmin = (me?.globalRoles ?? []).includes('superadmin');
		const roleByRetreat = new Map<string, string>(
			(me?.retreats ?? []).map((r: any) => [r.retreatId, r.role]),
		);
		return (Array.isArray(retreats) ? retreats : []).map((r: any) => ({
			id: r.id,
			parish: r.parish,
			startDate: r.startDate,
			endDate: r.endDate,
			house: r.house?.name ?? null,
			role: roleByRetreat.get(r.id) ?? (isSuperadmin ? 'superadmin' : null),
			aiAssistantRefusals: r.aiAssistantRefusals ?? 0,
		}));
	},
});

// Registered into the catalog on import (server.ts imports this module).
registerTool(whoami);
registerTool(listMyRetreats);
