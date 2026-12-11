export {
	sanitizePhoneForWhatsapp,
	toE164Phone,
	buildWhatsAppChatLink,
	buildWhatsAppSendLink,
} from '@repo/utils';

// La fuente de verdad vive en @repo/utils (specs/mcp-server M5.5): web y MCP
// comparten las mismas funciones de deep link.
