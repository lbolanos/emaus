import { Router } from 'express';
import { CommunityController } from '../controllers/communityController';
import { CommunityFaceController } from '../controllers/communityFaceController';
import { idempotency } from '../middleware/idempotency';
import { isAuthenticated } from '../middleware/isAuthenticated';
import { validateRequest } from '../middleware/validateRequest';
import {
	requirePermission,
	requireRole,
	requireCommunityAccess,
	requireCommunityOwner,
	requireCommunityMeetingAccess,
	requireRetreatAccessOrCreator,
} from '../middleware/authorization';
import {
	publicCommunityRegisterLimiter,
	meetingNotifyLimiter,
	memberCreateLimiter,
	faceMatchLimiter,
	publicAlbumLimiter,
	publicJoinLimiter,
} from '../middleware/rateLimiting';
import {
	createCommunitySchema,
	updateCommunitySchema,
	createCommunityMeetingSchema,
	updateCommunityMeetingSchema,
	setCommunityMeetingPhotoSchema,
	setCommunityFlyerBackgroundSchema,
	deleteCommunityFlyerBackgroundSchema,
	setCommunityFlyerCardOpacitySchema,
	setCommunityFlyerOptionsSchema,
	deleteCommunityFlyerOptionsSchema,
	importMembersSchema,
	createCommunityMemberSchema,
	updateMemberStateSchema,
	updateMemberProfileSchema,
	updateMemberBirthdaySchema,
	setCommunityMemberPhotoSchema,
	deleteCommunityMemberPhotoSchema,
	recordAttendanceSchema,
	recordSingleAttendanceSchema,
	setCommunityFaceRecognitionSchema,
	setMemberFaceRecognitionOptOutSchema,
	faceMatchSchema,
	faceMatchConfirmSchema,
	albumMeetingParamsSchema,
	bulkMemberAttendanceSchema,
	inviteCommunityAdminSchema,
	addCommunityAdminSchema,
	publicRegisterCommunitySchema,
	rejectCommunitySchema,
	communityAttendanceStatsQuerySchema,
	serverAttendanceQuerySchema,
	mergeParticipantsSchema,
	dismissDuplicatePairSchema,
	undoDuplicateDismissalSchema,
} from '@repo/types';

const router = Router();

// Public invitation routes
router.get('/invitations/status/:token', (req, res) =>
	CommunityController.getInvitationStatus(req, res),
);
router.post('/invitations/accept', (req, res) => CommunityController.acceptInvitation(req, res));

router.get('/public', (req, res) => CommunityController.getPublicCommunities(req, res));
router.get('/public/meetings', (req, res) => CommunityController.getPublicMeetings(req, res));

// Public attendance routes (NO AUTH required). The URL carries the meeting's
// token (`?t=`): since round 5 (B2) the ids alone open nothing.
router.get('/public/attendance/:communityId/:meetingId', (req, res) =>
	CommunityController.getPublicAttendanceData(req, res),
);
router.post('/public/attendance/:communityId/:meetingId', (req, res) =>
	CommunityController.recordPublicAttendance(req, res),
);

// Public meeting album (NO AUTH). Unlisted link: the 128-bit token is the only credential.
// Registered before every `/:id` route so `public` is never read as a community id.
router.get('/public/album/:token', publicAlbumLimiter, (req, res, next) =>
	CommunityFaceController.getPublicAlbum(req, res).catch(next),
);

// Public community registration (NO AUTH required) — pending superadmin approval
router.post(
	'/public/register',
	publicCommunityRegisterLimiter,
	validateRequest(publicRegisterCommunitySchema),
	(req, res) => CommunityController.publicRegisterCommunity(req, res),
);

// Public join request route (NO AUTH required)
router.post('/:id/join-public', publicJoinLimiter, (req, res) =>
	CommunityController.publicJoinRequest(req, res),
);

// All other community routes require authentication
router.use(isAuthenticated);

// G4: Vista del miembro — comunidades del usuario actual con próximas reuniones
router.get('/my', (req, res) => CommunityController.getMyCommunities(req, res));

// Superadmin moderation routes for public community registrations
router.get('/pending', requireRole('superadmin'), (req, res) =>
	CommunityController.listPendingCommunities(req, res),
);
router.post('/:id/approve', requireRole('superadmin'), (req, res) =>
	CommunityController.approveCommunity(req, res),
);
router.post(
	'/:id/reject',
	requireRole('superadmin'),
	validateRequest(rejectCommunitySchema),
	(req, res) => CommunityController.rejectCommunity(req, res),
);

// Communities CRUD
// Get communities - any authenticated user can get their own communities (service filters by admin status)
router.get('/', (req, res) => CommunityController.getCommunities(req, res));
router.post(
	'/',
	requirePermission('community:create'),
	validateRequest(createCommunitySchema),
	(req, res) => CommunityController.createCommunity(req, res),
);
router.get('/:id', requireCommunityAccess(), (req, res) =>
	CommunityController.getCommunityById(req, res),
);
// SECURITY: editar metadata de la community es owner-only. assignParsedBody:
// updateCommunitySchema omite la identidad del flyer (fondos/opacidad/diseño
// viajan por sus endpoints dedicados), pero validateRequest solo VALIDA — sin
// asignar el body parseado, las keys omitidas llegan crudas al controller y el
// omit es decorativo.
router.put(
	'/:id',
	requireCommunityOwner(),
	validateRequest(updateCommunitySchema, { assignParsedBody: true }),
	(req, res) => CommunityController.updateCommunity(req, res),
);
router.delete('/:id', requirePermission('community:delete'), (req, res) =>
	CommunityController.deleteCommunity(req, res),
);

// Members
router.get('/:id/members', requireCommunityAccess(), (req, res) =>
	CommunityController.getMembers(req, res),
);
// SECURITY: the roster belongs to the retreat, not the community. Without the
// retreat check, any community admin could list any retreat's people (and import
// them) by passing its id. Same rule as the retreat list the import modal offers.
router.get(
	'/:id/members/potential',
	requireCommunityAccess(),
	requireRetreatAccessOrCreator('retreatId', 'query'),
	(req, res) => CommunityController.getPotentialMembers(req, res),
);
// Próximos cumpleaños (panel "Cumplen pronto"). Lectura para cualquier admin de
// la comunidad: felicitar no requiere ser owner. El año de nacimiento y la edad
// los filtra el service según el rol.
router.get('/:id/birthdays', requireCommunityAccess(), (req, res) =>
	CommunityController.getUpcomingBirthdays(req, res),
);
// SECURITY: rate limit antes del handler — este endpoint responde 409 con
// nombres de personas globales al matchear teléfono/email; sin limiter un
// admin puede scriptear probes de enumeración. validateRequest: antes este
// alta tomaba req.body crudo (único alta de miembros sin Zod).
router.post(
	'/:id/members/create',
	memberCreateLimiter,
	requireCommunityAccess(),
	validateRequest(createCommunityMemberSchema),
	(req, res) => CommunityController.createCommunityMember(req, res),
);
router.post(
	'/:id/members/import',
	requireCommunityAccess(),
	requireRetreatAccessOrCreator('retreatId', 'body'),
	validateRequest(importMembersSchema),
	(req, res) => CommunityController.importFromRetreat(req, res),
);
router.put(
	'/:id/members/:memberId',
	requireCommunityAccess(),
	validateRequest(updateMemberStateSchema),
	(req, res) => CommunityController.updateMemberState(req, res),
);
// SECURITY: remover miembros es owner-only (destructivo)
router.delete('/:id/members/:memberId', requireCommunityOwner(), (req, res) =>
	CommunityController.removeMember(req, res),
);
router.patch('/:id/members/:memberId/notes', requireCommunityAccess(), (req, res) =>
	CommunityController.updateMemberNotes(req, res),
);
// SECURITY: edición de perfil overlay es owner-only.
// Aunque el cambio NO toca `participants` (no es account takeover),
// un co-admin malicioso podría setear `overlay.email = attacker@x.com` en
// un miembro y rerutear todas las notificaciones de la comunidad hacia él.
// Restringir a owner reduce el blast radius — el owner es responsable de
// invitar/revocar admins y por construcción se asume más confiable.
router.patch(
	'/:id/members/:memberId/profile',
	requireCommunityOwner(),
	validateRequest(updateMemberProfileSchema),
	(req, res) => CommunityController.updateMemberProfile(req, res),
);
// Cumpleaños: NO es owner-only, a diferencia del perfil. Cambiar una fecha de
// nacimiento no puede rerutear nada, y capturar las que faltan es trabajo de
// todo el equipo de coordinadores, no solo del owner.
router.patch(
	'/:id/members/:memberId/birthday',
	requireCommunityAccess(),
	validateRequest(updateMemberBirthdaySchema),
	(req, res) => CommunityController.updateMemberBirthday(req, res),
);
// Foto de rostro del miembro. A diferencia del perfil (owner-only por el riesgo
// de rerutear notificaciones cambiando el correo), esto es `requireCommunityAccess`:
// una foto no redirige nada, y poner cara a los nombres es trabajo de todo el
// equipo de servidores, no solo del owner.
router.post(
	'/:id/members/:memberId/photo',
	requireCommunityAccess(),
	validateRequest(setCommunityMemberPhotoSchema),
	(req, res, next) => CommunityController.uploadMemberPhoto(req, res).catch(next),
);
router.delete(
	'/:id/members/:memberId/photo',
	requireCommunityAccess(),
	validateRequest(deleteCommunityMemberPhotoSchema),
	(req, res, next) => CommunityController.deleteMemberPhoto(req, res).catch(next),
);
router.get('/:id/members/:memberId/timeline', requireCommunityAccess(), (req, res) =>
	CommunityController.getMemberTimeline(req, res),
);
// Asistencia por miembro (a través de reuniones)
router.get('/:id/members/:memberId/attendance', requireCommunityAccess(), (req, res) =>
	CommunityController.getMemberAttendance(req, res),
);
router.post(
	'/:id/members/:memberId/attendance/bulk',
	requireCommunityAccess(),
	validateRequest(bulkMemberAttendanceSchema),
	(req, res) => CommunityController.bulkRecordMemberAttendance(req, res),
);

// Meetings
router.get('/:id/meetings', requireCommunityAccess(), (req, res) =>
	CommunityController.getMeetings(req, res),
);
// assignParsedBody on both meeting writes: the controllers hand req.body straight to the
// repository, so without it any column travelled through — communityId (moving the meeting
// into another community), photoUrl, albumToken/albumPublishedAt — despite the schemas.
router.post(
	'/:id/meetings',
	requireCommunityAccess(),
	validateRequest(createCommunityMeetingSchema, { assignParsedBody: true }),
	(req, res) => CommunityController.createMeeting(req, res),
);
router.put(
	'/meetings/:id',
	requireCommunityMeetingAccess(),
	validateRequest(updateCommunityMeetingSchema, { assignParsedBody: true }),
	(req, res) => CommunityController.updateMeeting(req, res),
);
router.delete('/meetings/:id', requireCommunityMeetingAccess(), (req, res) =>
	CommunityController.deleteMeeting(req, res),
);
router.post('/meetings/:id/next-instance', requireCommunityMeetingAccess(), (req, res) =>
	CommunityController.createNextMeetingInstance(req, res),
);

// Foto única de la reunión. Autorización contra la comunidad REAL del meeting
// (requireCommunityMeetingAccess resuelve el :id como meetingId) — mismo patrón
// que el PUT/DELETE de la reunión, evita IDOR cross-tenant.
router.put(
	'/meetings/:id/photo',
	requireCommunityMeetingAccess(),
	validateRequest(setCommunityMeetingPhotoSchema),
	// Forward async rejections to the error handler. Sin el .catch(next) un fallo
	// de S3 (p.ej. AccessDenied) se convierte en unhandledRejection y Node mata el
	// proceso → pm2 reinicia → 503. Con esto devuelve 500 y la API sigue viva.
	(req, res, next) => CommunityController.uploadMeetingPhoto(req, res).catch(next),
);
router.delete('/meetings/:id/photo', requireCommunityMeetingAccess(), (req, res, next) =>
	CommunityController.deleteMeetingPhoto(req, res).catch(next),
);

// Fondo personalizado del flyer de reunión (identidad visual de la comunidad).
// Mismo criterio de acceso que la foto de miembro: es trabajo del equipo de
// servidores, no redirige nada ni expone datos.
router.put(
	'/:id/flyer-background',
	requireCommunityAccess(),
	validateRequest(setCommunityFlyerBackgroundSchema),
	(req, res, next) => CommunityController.uploadFlyerBackground(req, res).catch(next),
);
router.delete(
	'/:id/flyer-background',
	requireCommunityAccess(),
	validateRequest(deleteCommunityFlyerBackgroundSchema),
	(req, res, next) => CommunityController.deleteFlyerBackground(req, res).catch(next),
);
router.put(
	'/:id/flyer-card-opacity',
	requireCommunityAccess(),
	validateRequest(setCommunityFlyerCardOpacitySchema),
	(req, res, next) => CommunityController.setFlyerCardOpacity(req, res).catch(next),
);

// Diseño completo del flyer "Personalizado" (4º estilo). Mismo criterio de
// acceso que el fondo: identidad visual de la comunidad, trabajo del equipo de
// servidores. El PUT reemplaza la columna entera; el DELETE la deja en NULL.
router.put(
	'/:id/flyer-options',
	requireCommunityAccess(),
	validateRequest(setCommunityFlyerOptionsSchema),
	(req, res, next) => CommunityController.setFlyerOptions(req, res).catch(next),
);
router.delete(
	'/:id/flyer-options',
	requireCommunityAccess(),
	validateRequest(deleteCommunityFlyerOptionsSchema),
	(req, res, next) => CommunityController.clearFlyerOptions(req, res).catch(next),
);

// G3: Re-disparar notificación a miembros sobre una reunión (botón "Notificar").
// SECURITY: usar requireCommunityMeetingAccess para que la autorización se resuelva
// contra la comunidad REAL del meeting, no contra el :id del URL — evita IDOR
// cross-tenant donde un admin de comunidad A podría disparar emails a comunidad B
// usando un meetingId de B.
router.post(
	'/:id/meetings/:meetingId/notify',
	meetingNotifyLimiter,
	requireCommunityMeetingAccess('meetingId'),
	(req, res) => CommunityController.notifyMembersOfMeeting(req, res),
);

// Attendance
router.get('/:id/meetings/:meetingId/attendance', requireCommunityAccess(), (req, res) =>
	CommunityController.getAttendance(req, res),
);
router.post(
	'/:id/meetings/:meetingId/attendance',
	requireCommunityAccess(),
	validateRequest(recordAttendanceSchema),
	(req, res) => CommunityController.recordAttendance(req, res),
);
// idempotency: the offline queue resends the same tap with the same key (FR-9).
router.post(
	'/:id/meetings/:meetingId/attendance/single',
	requireCommunityAccess(),
	validateRequest(recordSingleAttendanceSchema),
	idempotency,
	(req, res, next) => CommunityController.recordSingleAttendance(req, res).catch(next),
);

// Face recognition (specs/community-attendance-faces). Every route is scoped by the
// community in the URL and the service checks the meeting/members belong to it (FR-23).
// SECURITY: the community switch is owner-only (it decides whether member photos are sent to
// a third-party model); the rest is `requireCommunityAccess` like the member photo.
router.patch(
	'/:id/face-recognition',
	requireCommunityOwner(),
	validateRequest(setCommunityFaceRecognitionSchema),
	(req, res, next) => CommunityFaceController.setEnabled(req, res).catch(next),
);
router.patch(
	'/:id/members/:memberId/face-recognition',
	requireCommunityAccess(),
	validateRequest(setMemberFaceRecognitionOptOutSchema),
	(req, res, next) => CommunityFaceController.setMemberOptOut(req, res).catch(next),
);
router.post(
	'/:id/meetings/:meetingId/face-match',
	faceMatchLimiter,
	requireCommunityAccess(),
	validateRequest(faceMatchSchema),
	(req, res, next) => CommunityFaceController.faceMatch(req, res).catch(next),
);
router.post(
	'/:id/meetings/:meetingId/face-match/confirm',
	requireCommunityAccess(),
	validateRequest(faceMatchConfirmSchema),
	(req, res, next) => CommunityFaceController.confirm(req, res).catch(next),
);

// The public attendance sheet's link (round 5, B2): whoever can open the
// meeting gets the URL with its token. The sheet itself only answers to it.
router.get(
	'/:id/meetings/:meetingId/attendance-link',
	requireCommunityAccess(),
	validateRequest(albumMeetingParamsSchema),
	(req, res, next) => CommunityController.getAttendanceSheetLink(req, res).catch(next),
);

// Public album publish / unpublish (community admins).
router.post(
	'/:id/meetings/:meetingId/album',
	requireCommunityAccess(),
	validateRequest(albumMeetingParamsSchema),
	(req, res, next) => CommunityFaceController.publishAlbum(req, res).catch(next),
);
router.delete(
	'/:id/meetings/:meetingId/album',
	requireCommunityAccess(),
	validateRequest(albumMeetingParamsSchema),
	(req, res, next) => CommunityFaceController.unpublishAlbum(req, res).catch(next),
);

// Dashboard
router.get('/:id/dashboard', requireCommunityAccess(), (req, res) =>
	CommunityController.getDashboardStats(req, res),
);

// Estadísticas de asistencia por tipo de reunión
router.get(
	'/:id/attendance-stats',
	requireCommunityAccess(),
	validateRequest(communityAttendanceStatsQuerySchema),
	(req, res) => CommunityController.getAttendanceStats(req, res),
);

// La misma tasa proyectada sobre el equipo servidor de un retiro.
// SECURITY: cuelga de `requireCommunityAccess()` sobre el `:id` de la COMUNIDAD,
// no del retiro. La asistencia es dato de la comunidad: leerla exige ser admin
// activo de esa comunidad, no basta con coordinar el retiro. El servicio además
// verifica que `retreat.communityId` sea esta comunidad.
router.get(
	'/:id/server-attendance/:retreatId',
	requireCommunityAccess(),
	validateRequest(serverAttendanceQuerySchema),
	(req, res) => CommunityController.getRetreatServerAttendance(req, res),
);

// Fusión de participantes duplicados.
// SECURITY: owner-only. Reapunta 23 columnas de 19 tablas y afecta retiros de
// otras comunidades: es cirugía de identidad global, no una edición de padrón.
router.get('/:id/duplicates', requireCommunityOwner(), (req, res) =>
	CommunityController.getDuplicateCandidates(req, res),
);
// El badge del botón: mismo criterio que el listado, sin su costo por ficha.
router.get('/:id/duplicates/count', requireCommunityOwner(), (req, res) =>
	CommunityController.getDuplicateCount(req, res),
);
router.get('/:id/duplicates/preview', requireCommunityOwner(), (req, res) =>
	CommunityController.previewParticipantMerge(req, res),
);
router.post(
	'/:id/duplicates/merge',
	requireCommunityOwner(),
	validateRequest(mergeParticipantsSchema),
	(req, res) => CommunityController.mergeParticipantDuplicates(req, res),
);
// Descartes de falsos positivos: mismo permiso que el listado — el owner es
// quien ve los pares y decide que no lo son.
router.post(
	'/:id/duplicates/dismiss',
	requireCommunityOwner(),
	validateRequest(dismissDuplicatePairSchema),
	(req, res) => CommunityController.dismissDuplicatePair(req, res),
);
router.get('/:id/duplicates/dismissals', requireCommunityOwner(), (req, res) =>
	CommunityController.listDuplicateDismissals(req, res),
);
router.delete(
	'/:id/duplicates/dismissals/:dismissalId',
	requireCommunityOwner(),
	validateRequest(undoDuplicateDismissalSchema),
	(req, res) => CommunityController.undoDuplicateDismissal(req, res),
);

// Admins
router.get('/:id/admins', requireCommunityAccess(), (req, res) =>
	CommunityController.getAdmins(req, res),
);
// SECURITY: gestión de admins es owner-only — un admin no puede invitar más admins
router.post(
	'/:id/admins/invite',
	requireCommunityOwner(),
	validateRequest(inviteCommunityAdminSchema),
	(req, res) => CommunityController.inviteAdmin(req, res),
);
// Acceso directo (1 clic): el owner elige un usuario existente y queda activo de inmediato.
router.post(
	'/:id/admins/add',
	requireCommunityOwner(),
	validateRequest(addCommunityAdminSchema),
	(req, res) => CommunityController.addAdmin(req, res),
);
router.delete('/:id/admins/:userId', requireCommunityOwner(), (req, res) =>
	CommunityController.revokeAdmin(req, res),
);

export default router;
