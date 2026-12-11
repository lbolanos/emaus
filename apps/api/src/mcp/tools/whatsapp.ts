import { z } from 'zod4';
import { defineTool, registerTool } from '../toolRegistry';
import { buildWhatsAppSendLink, convertHtmlToWhatsApp } from '@repo/utils';
import { ApiError } from '../apiClient';

export const listMessageTemplates = defineTool({
	name: 'list_message_templates',
	description:
		'Plantillas de mensajes del retiro con su tipo y audiencia. Con una plantilla, prepare_whatsapp_message resuelve las variables.',
	input: z.object({
		retreatId: z.string().describe('ID del retiro'),
	}),
	permission: 'messageTemplate:read',
	write: false,
	handler: async ({ retreatId }, api) => {
		const rows = await api.get('/message-templates');
		return (Array.isArray(rows) ? rows : [])
			.filter((t: any) => !t.retreatId || t.retreatId === retreatId)
			.map((t: any) => ({
				id: t.id,
				name: t.name,
				type: t.type ?? null,
				audience: t.audience ?? null,
				isWhatsApp: !t.isHtml,
			}));
	},
});

export const prepareWhatsAppMessage = defineTool({
	name: 'prepare_whatsapp_message',
	description:
		'Prepara un mensaje de WhatsApp para UN participante: resuelve variables de plantilla o usa texto libre, arma el enlace de WhatsApp y registra el intento en el historial. NO envía nada — devuelve el enlace para que el usuario lo abra y mande desde su WhatsApp.',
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
		const participant = await api.get(`/participants/${participantId}`);
		let message = text ?? '';
		let templateName: string | null = null;
		if (templateId) {
			const template = await api.get(`/message-templates/${templateId}`);
			templateName = template.name ?? null;
			const raw = template.isHtml
				? convertHtmlToWhatsApp(template.message ?? '')
				: template.message ?? '';
			// Resolve the ficha/retreat/table variables (the set M5.6 v1 covers) and
			// detect the ones left unresolved (R22) — they never go out as literals.
			let table: any = null;
			if (participant.tableId) {
				try {
					table = await api.get(`/tables/${participant.tableId}`);
				} catch { void table; }
			}
			const vars: Record<string, string> = {
				'participant.firstName': participant.firstName ?? '',
				'participant.lastName': participant.lastName ?? '',
				'participant.fullName': [participant.firstName, participant.lastName].filter(Boolean).join(' '),
				'participant.nickname': participant.nickname ?? '',
				'participant.cellPhone': participant.cellPhone ?? '',
				'retreat.parish': participant.retreatParish ?? retreatId,
				'table.name': table?.name ?? '',
			};
			message = raw;
			for (const [key, value] of Object.entries(vars)) {
				message = message.split('{' + key + '}').join(value);
			}
			const unresolved = [...message.matchAll(/{([a-zA-Z.]+)}/g)].map((m) => m[1]);
			if (unresolved.length > 0) {
				throw new ApiError(422, 'Variables sin resolver en la plantilla: ' + unresolved.join(', '));
			}
		}
		const url = buildWhatsAppSendLink(participant.cellPhone, message, participant.country ?? 'MX');
		if (!url) {
			throw new ApiError(400, 'El participante no tiene celular válido para WhatsApp');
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
