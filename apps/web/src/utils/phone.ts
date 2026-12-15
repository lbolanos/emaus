export {
	sanitizePhoneForWhatsapp,
	toE164Phone,
	buildWhatsAppChatLink,
	buildWhatsAppSendLink,
} from '@repo/utils';

// The source of truth lives in @repo/utils (specs/mcp-server M5.5): web and
// MCP share the same deep-link helpers.
