import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';
import {
	buildWhatsAppSendLink,
	convertHtmlToWhatsApp,
	findEmptyVariables,
	replaceAllVariables,
	type TableData,
} from '@repo/utils';
import { ApiError } from '../apiClient';

/**
 * Variables the template engine may leave in the text: unresolved ones (no
 * context, e.g. {community.*} or {spouse.*}) and unknown ones alike. They must
 * never reach a walker as literals (R22).
 */
const PLACEHOLDER = /\{([^{}\s]+)\}/g;

/**
 * The one table variable that needs every walker's phones and emergency
 * contacts. Those belong to third parties and do not pass through here (spec
 * A2): the web sends that briefing, from Mesas.
 */
const TABLE_ROSTER_VARIABLE = '{table.walkersRoster}';

const fullName = (person: any): string => [person?.firstName, person?.lastName].filter(Boolean).join(' ');

/**
 * The table the participant sits at (or leads) in this retreat, with NAMES
 * only. The engine expects the web's shape (`liderName`, not `lider`).
 */
async function tableOf(api: any, retreatId: string, participantId: string): Promise<TableData | null> {
	let tables: any[] = [];
	try {
		tables = await api.get(`/tables/retreat/${retreatId}`);
	} catch {
		// Without table:list there is no table context; {table.*} stays unresolved.
		return null;
	}
	const table = tables.find(
		(t: any) =>
			(t.walkers ?? []).some((w: any) => w.id === participantId) ||
			t.liderId === participantId ||
			t.colider1Id === participantId ||
			t.colider2Id === participantId,
	);
	if (!table) return null;
	return {
		name: table.name,
		liderName: fullName(table.lider),
		colider1Name: fullName(table.colider1),
		colider2Name: fullName(table.colider2),
		walkers: (table.walkers ?? []).map((w: any) => ({ firstName: w.firstName, lastName: w.lastName })),
	};
}

export const listMessageTemplates = defineTool({
	name: 'list_message_templates',
	description:
		'Plantillas de mensajes propias del retiro, con su tipo (bienvenida, recordatorio de pago, …). Con una de ellas, prepare_whatsapp_message resuelve las variables.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'messageTemplate:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		// The listing holds the retreat's OWN templates only, and the API
		// refuses it without retreatId ("retreatId is required").
		const rows = await api.get('/message-templates', { retreatId });
		return (Array.isArray(rows) ? rows : []).map((t: any) => ({
			id: t.id,
			name: t.name,
			type: t.type ?? null,
			isDefault: t.isDefault === true,
		}));
	},
});

export const prepareWhatsAppMessage = defineTool({
	name: 'prepare_whatsapp_message',
	description:
		'Prepara un mensaje de WhatsApp para UN participante del retiro: resuelve las variables de una plantilla o usa texto libre, y arma el enlace de WhatsApp. NO envía nada — devuelve el enlace para que el usuario lo abra y mande desde su WhatsApp. Si una variable no se puede resolver, no arma el enlace y dice cuál.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
		participantId: z.string().describe('ID del participante destinatario'),
		text: z.string().optional().describe('Texto libre del mensaje (usa este o templateId)'),
		templateId: z.string().optional().describe('ID de la plantilla (usa esta o text)'),
	}),
	permission: 'participant:update',
	write: true,
	handler: async ({ retreatId, participantId, text, templateId }, api) => {
		if (!text && !templateId) {
			throw new ApiError(400, 'Se requiere text o templateId');
		}
		// includePayments: the payment variables ({participant.totalPaid}, …)
		// read the payments relation, which the API omits by default.
		const participant = await api.get(`/participants/${participantId}`, {
			includePayments: 'true',
			retreatId,
		});
		if (participant.retreatId && participant.retreatId !== retreatId) {
			throw new ApiError(400, 'El participante no pertenece a ese retiro');
		}
		if (!participant.cellPhone) {
			throw new ApiError(400, 'El participante no tiene celular para WhatsApp');
		}

		let message = text ?? '';
		let templateName: string | null = null;
		if (templateId) {
			const template = await api.get(`/message-templates/${templateId}`);
			templateName = template.name ?? null;
			if (!template.message) {
				throw new ApiError(422, 'La plantilla no tiene mensaje');
			}
			if (template.message.includes(TABLE_ROSTER_VARIABLE)) {
				throw new ApiError(
					422,
					'Esa plantilla usa {table.walkersRoster}, el briefing de mesa con teléfonos y contactos de emergencia de cada caminante. Se envía desde la web: Mesas → enviar briefing.',
				);
			}
			const retreat = participant.retreat ?? (await api.get(`/retreats/${retreatId}`));
			// Table context only when the participant sits at a table. It must
			// arrive as undefined otherwise: for null the engine fills {table.*}
			// with SAMPLE data ("Mesa 01", "Juan Pérez"), which would go into a
			// real message. Undefined leaves the variables in place, and the
			// check below refuses the message naming them.
			const table = await tableOf(api, retreatId, participantId);
			// Same engine as the web (MessageDialog): variables are replaced on
			// the stored message — templates mix HTML (email) and plain text in
			// the same column — and the result is converted to WhatsApp text.
			const resolved = replaceAllVariables(
				template.message,
				participant,
				retreat,
				undefined,
				undefined,
				table ?? undefined,
			);
			const unresolved = [...new Set([...resolved.matchAll(PLACEHOLDER)].map((m) => m[1]))];
			const empty = findEmptyVariables(template.message, participant, retreat, undefined, undefined, table);
			const missing = [...new Set([...unresolved, ...empty])].sort();
			if (missing.length > 0) {
				throw new ApiError(
					422,
					'No se pudo preparar el mensaje; variables sin resolver: ' + missing.join(', '),
				);
			}
			message = convertHtmlToWhatsApp(resolved);
		}

		// The ficha's country decides the calling code; the API keeps it as free text.
		const url = buildWhatsAppSendLink(participant.cellPhone, message, participant.country ?? 'MX');
		if (!url) {
			throw new ApiError(400, 'El celular del participante no es válido para WhatsApp');
		}
		// Log it to the participant history (R23) — same as the web does when the link is opened.
		await api.post('/participant-communications', {
			participantId,
			retreatId: participant.retreatId ?? retreatId,
			messageType: 'whatsapp',
			recipientContact: participant.cellPhone,
			recipientName: `${participant.firstName} ${participant.lastName}`,
			messageContent: message,
			...(templateId ? { templateId } : {}),
			...(templateName ? { templateName } : {}),
		});
		return {
			ok: true,
			to: `${participant.firstName} ${participant.lastName}`,
			phone: participant.cellPhone,
			url,
			message,
			...(templateName ? { templateName } : {}),
			note: 'El mensaje NO se envió — abre el enlace para mandarlo desde WhatsApp.',
		};
	},
});

registerTool(listMessageTemplates);
registerTool(prepareWhatsAppMessage);
