import { Router } from 'express';
import participantRoutes from './participantRoutes';

import authRoutes from './authRoutes';
import houseRoutes from './houseRoutes';
import retreatBedRoutes from './retreatBedRoutes';
import retreatRoutes from './retreatRoutes';
import flyerAssetRoutes from './flyerAssetRoutes';
import flyerTemplateRoutes from './flyerTemplateRoutes';
import responsabilityRoutes from './responsabilityRoutes';
import retreatResponsabilityRoutes from './retreatResponsabilityRoutes';
import tableMesaRoutes from './tableMesaRoutes';
import messageTemplateRoutes from './messageTemplateRoutes';
import globalMessageTemplateRoutes from './globalMessageTemplateRoutes';
import inventoryRoutes from './inventoryRoutes';
import retreatRoleRoutes from './retreatRoleRoutes';
import roleRequestRoutes from './roleRequestRoutes';
import permissionOverrideRoutes from './permissionOverrideRoutes';
import auditRoutes from './auditRoutes';
import domainAuditRoutes from './domainAuditRoutes';
import permissionInheritanceRoutes from './permissionInheritanceRoutes';
import userManagementRoutes from './userManagementRoutes';
import invitationRoutes from './invitationRoutes';
import paymentRoutes from './paymentRoutes';
import participantDebtRoutes from './participantDebtRoutes';
import participantCommunicationRoutes from './participantCommunicationRoutes';
import communityCommunicationRoutes from './communityCommunicationRoutes';
import telemetryRoutes from './telemetryRoutes';
import tagRoutes from './tagRoutes';
import savedSegmentRoutes from './savedSegmentRoutes';
import messageSequenceRoutes from './messageSequenceRoutes';
import waBridgeRoutes from './waBridgeRoutes';
import globalMessageSequenceRoutes from './globalMessageSequenceRoutes';
import crmRoutes from './crmRoutes';
import serviceTeamRoutes from './serviceTeamRoutes';
import communityRoutes from './communityRoutes';
import newsletterRoutes from './newsletterRoutes';
import ogRoutes from './ogRoutes';
import userSocialRoutes from './userSocial.routes';
import testimonialRoutes from './testimonial.routes';
import participantHistoryRoutes from './retreatParticipant.routes';
import aiChatRoutes from './aiChatRoutes';
import ttsRoutes from './ttsRoutes';
import visionAssignmentRoutes from './visionAssignmentRoutes';
import santisimoRoutes from './santisimoRoutes';
import scheduleTemplateRoutes from './scheduleTemplateRoutes';
import responsabilityAttachmentRoutes from './responsabilityAttachmentRoutes';
import retreatScheduleRoutes from './retreatScheduleRoutes';
import preRetreatTaskTemplateRoutes from './preRetreatTaskTemplateRoutes';
import retreatPreRetreatTaskRoutes from './retreatPreRetreatTaskRoutes';
import retreatPreparationRoutes from './retreatPreparationRoutes';
import shirtTypeRoutes from './shirtTypeRoutes';
import apiTokenRoutes from './apiTokenRoutes';
import letterRoutes from './letterRoutes';
import letterWebhookRoutes from './letterWebhookRoutes';
import { applyCsrfProtectionExcept } from '../middleware/routeCsrf';

const router = Router();

// Health check (public, no auth/CSRF)
router.get('/health', (_req, res) => {
	res.json({ status: 'ok', timestamp: new Date().toISOString(), service: 'emaus-api' });
});

// Rutas de autenticación (sin CSRF para permitir login/logout)
router.use('/auth', authRoutes);

// Aplicar CSRF a todas las demás rutas
applyCsrfProtectionExcept(router, [
	'/auth',
	'/csrf-token',
	'/communities/public',
	'/communities/invitations',
	'/communities/*/join-public',
	'/newsletter/subscribe',
	'/landing/testimonials',
	'/participants/new',
	'/participants/confirm-registration',
	'/participants/email-proof',
	'/santisimo/public',
	'/schedule/public',
	'/retreat-preparations/public',
	// El reporte de error del cliente viaja por sendBeacon, que no permite
	// poner cabeceras (y por tanto no puede llevar el token CSRF).
	// Con barra final: la comparación es startsWith, y sin ella una ruta
	// futura tipo /telemetry/publicaciones quedaría exenta sin que nadie lo pida.
	'/telemetry/public/',
	// Webhook del Worker de Cloudflare (cartas de familias): el remitente es un
	// MTA, no un browser con sesión — la auth es el header secret.
	'/letters/webhook',
	// Upload público de comprobantes por link de capacidad (sin sesión: el token
	// ES la capability; limiter propio + IAM/prefijo privado).
	'/payments/public/receipt-link',
]);

// Resto de las rutas (con protección CSRF)
router.use('/participants', participantRoutes);
router.use('/houses', houseRoutes);
router.use('/retreats', retreatRoutes);
router.use('/flyer-assets', flyerAssetRoutes);
router.use('/flyer-templates', flyerTemplateRoutes);
router.use('/retreat-roles', retreatRoleRoutes);
router.use('/role-requests', roleRequestRoutes);
router.use('/permission-overrides', permissionOverrideRoutes);
router.use('/permission-inheritance', permissionInheritanceRoutes);
router.use('/audit', auditRoutes);
router.use('/domain-audit', domainAuditRoutes);
// MCP tokens (specs/mcp-server): ANTES de shirtTypeRoutes (blanket gate).
router.use('/api-tokens', apiTokenRoutes);
router.use('/responsibilities', responsabilityRoutes);
router.use('/retreat-responsibilities', retreatResponsabilityRoutes);
router.use(retreatBedRoutes);
router.use('/tables', tableMesaRoutes);
router.use('/message-templates', messageTemplateRoutes);
router.use('/global-message-templates', globalMessageTemplateRoutes);
router.use('/inventory', inventoryRoutes);
router.use('/user-management', userManagementRoutes);
router.use('/invitations', invitationRoutes);
router.use('/payments', paymentRoutes);
router.use('/participant-debts', participantDebtRoutes);
router.use('/participant-communications', participantCommunicationRoutes);
router.use('/community-communications', communityCommunicationRoutes);
router.use('/telemetry', telemetryRoutes);
router.use('/tags', tagRoutes);
router.use('/saved-segments', savedSegmentRoutes);
router.use('/message-sequences', messageSequenceRoutes);
// Read-only WhatsApp bridge (specs/whatsapp-inbox)
router.use('/wa-bridge', waBridgeRoutes);
router.use('/global-message-sequences', globalMessageSequenceRoutes);
router.use('/crm', crmRoutes);
router.use('/service-teams', serviceTeamRoutes);
router.use('/communities', communityRoutes);
router.use('/newsletter', newsletterRoutes);
router.use('/og', ogRoutes);
router.use('/social', userSocialRoutes);
router.use(testimonialRoutes);
router.use(participantHistoryRoutes);
router.use('/ai-chat', aiChatRoutes);
router.use('/tts', ttsRoutes);
router.use('/vision-assignment', visionAssignmentRoutes);
router.use('/santisimo', santisimoRoutes);
router.use('/schedule-templates', scheduleTemplateRoutes);
router.use('/responsability-attachments', responsabilityAttachmentRoutes);
router.use('/schedule', retreatScheduleRoutes);
router.use('/pre-retreat-task-templates', preRetreatTaskTemplateRoutes);
router.use('/pre-retreat-tasks', retreatPreRetreatTaskRoutes);
router.use('/retreat-preparations', retreatPreparationRoutes);
// Cartas de familias. VAN ANTES de shirtTypeRoutes: ese router tiene un
// `router.use(isAuthenticated)` SIN path y montado sin prefijo — todo lo que
// vaya después exige sesión, y el webhook de cartas es público (secret en
// header). El webhook va prefix-less con su path completo; letterRoutes se
// monta con prefijo /letters (sus paths internos NO llevan el segmento).
router.use(letterWebhookRoutes);
router.use('/letters', letterRoutes);
router.use(shirtTypeRoutes);

export default router;
