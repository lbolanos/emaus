import { Request, Response } from 'express';
import { CommunityService, MemberCreateConflictError } from '../services/communityService';
import { RecaptchaService } from '../services/recaptchaService';
import { FlyerAssetError } from '../services/imageService';
import { authorizationService } from '../middleware/authorization';
import { stripSensitiveHealthFields } from './participantController';
import { communityAuditService, CommunityAuditAction } from '../services/communityAuditService';
import {
	createCommunitySchema,
	updateCommunitySchema,
	createCommunityMeetingSchema,
	updateCommunityMeetingSchema,
	importMembersSchema,
	updateMemberStateSchema,
	recordAttendanceSchema,
	inviteCommunityAdminSchema,
	attendanceStatsFiltersSchema,
	mergePreviewQuerySchema,
	RECAPTCHA_ACTIONS,
} from '@repo/types';
import {
	RetreatCommunityMismatchError,
	getAttendanceStats,
	getServerAttendanceForRetreat,
} from '../services/communityAttendanceStats';
import {
	ParticipantMergeError,
	countDuplicateCandidatesForCommunity,
	dismissDuplicatePair,
	findDuplicateCandidatesForCommunity,
	listDuplicateDismissals,
	mergeParticipants,
	previewMerge,
	undoDuplicateDismissal,
} from '../services/participantMergeService';

const communityService = new CommunityService();
const recaptchaService = new RecaptchaService();

/**
 * Express entrega la query como `Record<string, string | string[]>` y manda
 * cadena vacía cuando el cliente limpia un filtro. Los enums y el regex de
 * fecha rechazarían ese `''` con un 400 — el bug recurrente de este repo — así
 * que se normaliza a `undefined` antes de validar. Un valor repetido
 * (`?meetingType=a&meetingType=b`) se queda con el primero en vez de reventar.
 */
const normalizeFilterQuery = (query: Request['query']): Record<string, string | undefined> => {
	const out: Record<string, string | undefined> = {};
	for (const key of ['meetingType', 'seriesId', 'from', 'to', 'retreatId']) {
		const raw = (query as Record<string, unknown>)[key];
		const value = Array.isArray(raw) ? raw[0] : raw;
		out[key] = typeof value === 'string' && value !== '' ? value : undefined;
	}
	return out;
};

export class CommunityController {
	// --- Community CRUD ---

	static async createCommunity(req: Request, res: Response) {
		const userId = (req.user as any).id;
		const community = await communityService.createCommunity(req.body, userId);
		res.status(201).json(community);
	}

	static async getCommunities(req: Request, res: Response) {
		const userId = (req.user as any).id;
		const communities = await communityService.getCommunities(userId);
		res.json(communities);
	}

	static async getCommunityById(req: Request, res: Response) {
		const { id } = req.params;
		const community = await communityService.getCommunityById(id);
		if (!community) {
			return res.status(404).json({ message: 'Community not found' });
		}
		// SECURITY: incluir el rol del viewer en el response para que el frontend
		// pueda ocultar acciones owner-only (editar community, eliminar miembros,
		// gestionar admins). Owner/superadmin ven todo; admin solo lo permitido.
		const user = req.user as any;
		const isSuperadmin = user?.id
			? await authorizationService.hasRole(user.id, 'superadmin')
			: false;
		const viewerRole = user?.id
			? await communityService.getViewerRoleForCommunity(user.id, id, isSuperadmin)
			: null;
		res.json({ ...community, viewerRole });
	}

	static async updateCommunity(req: Request, res: Response) {
		const { id } = req.params;
		const community = await communityService.updateCommunity(id, req.body);
		// Audit log (fire-and-forget)
		void communityAuditService.log({
			action: CommunityAuditAction.UPDATE,
			resourceType: 'community',
			resourceId: id,
			communityId: id,
			actorUserId: (req.user as any)?.id,
			metadata: { changedFields: Object.keys(req.body || {}) },
			ipAddress: req.ip,
			userAgent: req.get('user-agent'),
		});
		res.json(community);
	}

	static async deleteCommunity(req: Request, res: Response) {
		const { id } = req.params;
		await communityService.deleteCommunity(id);
		void communityAuditService.log({
			action: CommunityAuditAction.DELETE,
			resourceType: 'community',
			resourceId: id,
			communityId: id,
			actorUserId: (req.user as any)?.id,
			ipAddress: req.ip,
			userAgent: req.get('user-agent'),
		});
		res.status(204).send();
	}

	// --- Member Management ---

	static async getMembers(req: Request, res: Response) {
		const { id } = req.params;
		const { state } = req.query;
		const user = req.user as any;
		// SECURITY (P2): trimming según el rol del viewer.
		// Admin no-owner solo ve campos básicos del participant.
		const isSuperadmin = user?.id
			? await authorizationService.hasRole(user.id, 'superadmin')
			: false;
		const members = await communityService.getMembersForViewer(
			id,
			{ userId: user?.id, isSuperadmin },
			state as any,
		);
		res.json(members);
	}

	/**
	 * Próximos cumpleaños de la comunidad, para el panel "Cumplen pronto".
	 * `window` en días (1-365, default 30). El service aplica el mismo filtro de
	 * PII que `getMembers`: el año y la edad solo viajan si el viewer es owner.
	 */
	static async getUpcomingBirthdays(req: Request, res: Response) {
		const { id } = req.params;
		const user = req.user as any;
		const isSuperadmin = user?.id
			? await authorizationService.hasRole(user.id, 'superadmin')
			: false;
		const parsedWindow = Number.parseInt(String(req.query.window ?? ''), 10);
		const windowDays =
			Number.isFinite(parsedWindow) && parsedWindow >= 1 && parsedWindow <= 365
				? parsedWindow
				: 30;
		const birthdays = await communityService.getUpcomingBirthdays(
			id,
			{ userId: user?.id, isSuperadmin },
			windowDays,
		);
		res.json(birthdays);
	}

	/**
	 * Alta manual de miembro con reconocimiento de persona existente (dos
	 * fases — ver communityService.createCommunityMember). El 409 de fase 1
	 * lleva `candidates`/`member` SIN datos de contacto (solo nombres), para
	 * que el modal pida confirmación sin exponer un oracle de enumeración.
	 */
	static async createCommunityMember(req: Request, res: Response) {
		const { id: communityId } = req.params;
		const participantData = req.body;
		try {
			const member = await communityService.createCommunityMember(communityId, participantData);

			// Audit: el vínculo (fase 2a) es la operación sensible — fusionar la
			// identidad de la comunidad con un Participant global. El alta nueva
			// se audita simétricamente para tener el par create/linked completo.
			if (member) {
				const linked = Boolean((member as any).linked);
				void communityAuditService.log({
					action: linked
						? CommunityAuditAction.MEMBER_LINKED
						: CommunityAuditAction.MEMBER_CREATE,
					resourceType: 'community_member',
					resourceId: member.id,
					communityId,
					actorUserId: (req.user as any)?.id,
					metadata: linked
						? {
								participantId: member.participantId,
								matchedBy: (member as any).matchedBy,
								changedFields: (member as any).changedFields ?? [],
							}
						: { forceNewParticipant: Boolean(participantData?.forceNewParticipant) },
					ipAddress: req.ip,
					userAgent: req.get('user-agent'),
				});
			}
			res.status(201).json(member);
		} catch (err: any) {
			if (err instanceof MemberCreateConflictError) {
				return res.status(409).json({
					code: err.code,
					message: err.message,
					...err.payload,
				});
			}
			// `.includes` y no `===`: el RAISE ABORT de los triggers llega a veces
			// con el código embebido en un mensaje más largo del driver, no pelado.
			if (
				typeof err?.message === 'string' &&
				err.message.includes('PHONE_DUPLICATE_IN_COMMUNITY')
			) {
				return res.status(409).json({
					code: 'PHONE_DUPLICATE_IN_COMMUNITY',
					message: 'Ya existe otro miembro de esta comunidad con ese teléfono.',
				});
			}
			if (
				typeof err?.message === 'string' &&
				err.message.includes('EMAIL_DUPLICATE_IN_PARTICIPANTS')
			) {
				return res.status(409).json({
					code: 'EMAIL_DUPLICATE_IN_PARTICIPANTS',
					message:
						'Ese correo ya pertenece a otra persona registrada y no puede repetirse. Si es la misma persona, agrégala desde la coincidencia que aparece al intentar el alta.',
				});
			}
			throw err;
		}
	}

	static async importFromRetreat(req: Request, res: Response) {
		const { id } = req.params;
		const { retreatId, participantIds } = req.body;
		try {
			const results = await communityService.importFromRetreat(id, retreatId, participantIds);
			res.status(201).json(results);
		} catch (err) {
			// Rows never throw (they come back as skipped), so this is a failure before
			// any insert: nobody was imported.
			console.error('[communityController] importFromRetreat failed:', err);
			res.status(500).json({
				message: 'No se pudo importar a los participantes. No se agregó a nadie; inténtalo de nuevo.',
			});
		}
	}

	static async getPotentialMembers(req: Request, res: Response) {
		const { id } = req.params;
		const { retreatId } = req.query;
		if (!retreatId || typeof retreatId !== 'string') {
			return res.status(400).json({ message: 'retreatId query parameter is required' });
		}
		const participants = await communityService.getPotentialMembers(id, retreatId);
		// SECURITY: `getPotentialMembers` trae la ficha completa del Participant
		// (medicación, dieta, discapacidad, notas, contactos de emergencia) para
		// armar el picker de "agregar miembro" — solo estaba gateado por
		// `requireCommunityAccess` (cualquier admin de la comunidad, no solo
		// quien tiene participant:health). Mismo gate que /participants.
		const userId = (req.user as any)?.id;
		const canSeeHealth = userId
			? await authorizationService.hasPermission(userId, 'participant:health')
			: false;
		res.json(canSeeHealth ? participants : stripSensitiveHealthFields(participants));
	}

	static async updateMemberState(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		const { state } = req.body;
		const actorUserId = (req.user as any)?.id;
		try {
			const member = await communityService.updateMemberState(
				communityId,
				memberId,
				state,
				actorUserId,
			);
			void communityAuditService.log({
				action: CommunityAuditAction.MEMBER_STATE_CHANGE,
				resourceType: 'community_member',
				resourceId: memberId,
				communityId,
				actorUserId,
				metadata: { newState: state, previousState: (member as any)?.previousState },
				ipAddress: req.ip,
				userAgent: req.get('user-agent'),
			});
			res.json(member);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			throw err;
		}
	}

	static async removeMember(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		try {
			await communityService.removeMember(communityId, memberId);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			throw err;
		}
		void communityAuditService.log({
			action: CommunityAuditAction.MEMBER_REMOVE,
			resourceType: 'community_member',
			resourceId: memberId,
			communityId,
			actorUserId: (req.user as any)?.id,
			ipAddress: req.ip,
			userAgent: req.get('user-agent'),
		});
		res.status(204).send();
	}

	static async updateMemberNotes(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		const { notes } = req.body;
		try {
			const member = await communityService.updateMemberNotes(communityId, memberId, notes);
			res.json(member);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			throw err;
		}
	}

	/**
	 * Actualiza el "overlay" de perfil de un miembro de comunidad
	 * (nombre/apellido/email/teléfono per-community). NO toca el Participant
	 * global.
	 *
	 * SECURITY (owner-only): el middleware en la ruta es
	 * `requireCommunityOwner`, no `requireCommunityAccess`. Un co-admin
	 * podría rerutear notificaciones cambiando `overlay.email = attacker`
	 * — restringimos a owner (o superadmin) para reducir blast radius.
	 *
	 * Validaciones:
	 *  - `validateRequest(updateMemberProfileSchema)` ya validó max-lengths
	 *    y formato de email.
	 *  - El service verifica que el `:memberId` pertenezca a `:id` (cross-
	 *    tenant guard) y rechaza colisión de email scoped a la misma
	 *    comunidad (DB constraint + check de aplicación).
	 *  - Audit log se emite solo cuando hay cambios efectivos (no en
	 *    no-ops); incluye hash truncado del nuevo email para correlación
	 *    sin duplicar PII.
	 */
	static async updateMemberProfile(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		const { firstName, lastName, email, cellPhone, birthDate, joinedAt } = req.body || {};
		try {
			const { member, changedFields } = await communityService.updateMemberProfile(
				communityId,
				memberId,
				{ firstName, lastName, email, cellPhone, birthDate, joinedAt },
			);

			// Audit log: solo cuando el overlay REALMENTE cambió (no en
			// no-ops como re-enviar el mismo nombre). `changedFields` viene
			// del service que compara el valor anterior vs nuevo.
			if (changedFields.length > 0) {
				// Si cambia el email, incluimos un hash corto para correlación
				// (detectar si el mismo email se setea en varios miembros sin
				// duplicar PII en la audit log).
				let emailHash: string | undefined;
				if (changedFields.includes('email') && typeof email === 'string' && email) {
					const { createHash } = await import('crypto');
					emailHash = createHash('sha256')
						.update(email.trim().toLowerCase())
						.digest('hex')
						.slice(0, 12);
				}
				void communityAuditService.log({
					action: CommunityAuditAction.MEMBER_PROFILE_UPDATE,
					resourceType: 'community_member',
					resourceId: memberId,
					communityId,
					actorUserId: (req.user as any)?.id,
					metadata: {
						changedFields,
						overlay: true,
						...(emailHash ? { newEmailHash: emailHash } : {}),
					},
					ipAddress: req.ip,
					userAgent: req.get('user-agent'),
				});
			}

			res.json(member);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			if (err?.message === 'firstName cannot be empty') {
				return res.status(400).json({ message: err.message });
			}
			if (err?.message === 'INVALID_BIRTH_DATE') {
				return res.status(400).json({
					code: 'INVALID_BIRTH_DATE',
					message: 'La fecha de cumpleaños no existe en el calendario.',
				});
			}
			if (err?.message === 'EMAIL_DUPLICATE_IN_COMMUNITY') {
				return res.status(409).json({
					code: 'EMAIL_DUPLICATE_IN_COMMUNITY',
					message: 'Ya existe otro miembro de esta comunidad con ese correo.',
				});
			}
			if (err?.message === 'PHONE_DUPLICATE_IN_COMMUNITY') {
				return res.status(409).json({
					code: 'PHONE_DUPLICATE_IN_COMMUNITY',
					message: 'Ya existe otro miembro de esta comunidad con ese teléfono.',
				});
			}
			throw err;
		}
	}

	/**
	 * Actualiza SOLO el cumpleaños de un miembro.
	 *
	 * Endpoint aparte del perfil porque no comparte su riesgo: el perfil es
	 * owner-only para que un co-admin no pueda rerutear notificaciones
	 * cambiando el correo. Un cumpleaños no redirige nada, y capturarlo es
	 * trabajo de todo el equipo.
	 */
	static async updateMemberBirthday(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		const { birthDate } = req.body;
		try {
			const { member, changedFields } = await communityService.updateMemberProfile(
				communityId,
				memberId,
				{ birthDate },
			);
			if (changedFields.length > 0) {
				void communityAuditService.log({
					action: CommunityAuditAction.MEMBER_PROFILE_UPDATE,
					resourceType: 'community_member',
					resourceId: memberId,
					communityId,
					actorUserId: (req.user as any)?.id,
					metadata: { changedFields, overlay: true },
					ipAddress: req.ip,
					userAgent: req.get('user-agent'),
				});
			}
			res.json(member);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			if (err?.message === 'INVALID_BIRTH_DATE') {
				return res.status(400).json({
					code: 'INVALID_BIRTH_DATE',
					message: 'La fecha de cumpleaños no existe en el calendario.',
				});
			}
			throw err;
		}
	}

	/**
	 * Sube o reemplaza la foto de rostro de un miembro.
	 *
	 * No es owner-only (ver el comentario de la ruta): una foto no puede
	 * rerutear notificaciones, y ponerle cara a los nombres es trabajo de todo
	 * el equipo. Sí queda en el audit log, porque es PII biométrica y conviene
	 * saber quién la subió.
	 */
	static async uploadMemberPhoto(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		const { photoData } = req.body;
		try {
			const member = await communityService.setMemberPhoto(communityId, memberId, photoData);
			void communityAuditService.log({
				action: CommunityAuditAction.MEMBER_PROFILE_UPDATE,
				resourceType: 'community_member',
				resourceId: memberId,
				communityId,
				actorUserId: (req.user as any)?.id,
				// Nunca la imagen ni su URL: solo el hecho.
				metadata: { changedFields: ['photo'], photoAction: 'set' },
				ipAddress: req.ip,
				userAgent: req.get('user-agent'),
			});
			res.json(member);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			// imageService rechaza formatos falsos (magic bytes) y archivos > 2 MB.
			if (/image|formato|size|too large|Invalid/i.test(err?.message || '')) {
				return res.status(400).json({
					code: 'INVALID_PHOTO',
					message: 'La imagen no es válida o pesa más de 2 MB.',
				});
			}
			throw err;
		}
	}

	static async deleteMemberPhoto(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		try {
			const member = await communityService.deleteMemberPhoto(communityId, memberId);
			void communityAuditService.log({
				action: CommunityAuditAction.MEMBER_PROFILE_UPDATE,
				resourceType: 'community_member',
				resourceId: memberId,
				communityId,
				actorUserId: (req.user as any)?.id,
				metadata: { changedFields: ['photo'], photoAction: 'delete' },
				ipAddress: req.ip,
				userAgent: req.get('user-agent'),
			});
			res.json(member);
		} catch (err: any) {
			if (err?.message === 'Member not found in this community') {
				return res.status(404).json({ message: err.message });
			}
			throw err;
		}
	}

	static async getMemberTimeline(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		try {
			const timeline = await communityService.getMemberTimeline(communityId, memberId);
			res.json(timeline);
		} catch (error: any) {
			if (error.message === 'Member not found') {
				return res.status(404).json({ message: 'Member not found' });
			}
			throw error;
		}
	}

	// --- Meeting Management ---

	static async createMeeting(req: Request, res: Response) {
		const { id } = req.params;
		const meeting = await communityService.createMeeting(id, req.body);
		res.status(201).json(meeting);
	}

	static async getMeetings(req: Request, res: Response) {
		const { id } = req.params;
		const meetings = await communityService.getMeetings(id);
		res.json(meetings);
	}

	static async updateMeeting(req: Request, res: Response) {
		const { id: meetingId } = req.params;
		const scope = (req.query.scope as 'this' | 'all' | 'all_future') || 'this';
		try {
			const meeting = await communityService.updateMeeting(meetingId, req.body, scope);
			res.json(meeting);
		} catch (error: any) {
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			throw error;
		}
	}

	static async deleteMeeting(req: Request, res: Response) {
		const { id: meetingId } = req.params;
		const scope = (req.query.scope as 'this' | 'all' | 'all_future') || 'this';
		try {
			await communityService.deleteMeeting(meetingId, scope);
			res.status(204).send();
		} catch (error: any) {
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			throw error;
		}
	}

	static async uploadMeetingPhoto(req: Request, res: Response) {
		const { id: meetingId } = req.params;
		const { photoData } = req.body;
		try {
			const meeting = await communityService.setMeetingPhoto(meetingId, photoData);
			res.json(meeting);
		} catch (error: any) {
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			// Typed rejection from the image pipeline (format/size/MIME): the caller's
			// fault → 400. Anything else (an S3 failure, say) is the server's fault and
			// must surface as a 500 — substring matching the message used to swallow
			// those too whenever the error happened to contain "image".
			if (error instanceof FlyerAssetError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	static async deleteMeetingPhoto(req: Request, res: Response) {
		const { id: meetingId } = req.params;
		try {
			const meeting = await communityService.deleteMeetingPhoto(meetingId);
			res.json(meeting);
		} catch (error: any) {
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			throw error;
		}
	}

	static async uploadFlyerBackground(req: Request, res: Response) {
		const { id: communityId } = req.params;
		const { imageDataUrl, preset } = req.body;
		try {
			// Preset del catálogo: URL pública directa, sin subida a storage.
			const community = preset
				? await communityService.setFlyerBackgroundUrl(communityId, `/${preset}`)
				: await communityService.setFlyerBackground(communityId, imageDataUrl);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: 'Community not found' });
			}
			// Same contract as uploadMeetingPhoto: typed rejections are a 400, real
			// server faults (storage, processing) stay a 500.
			if (error instanceof FlyerAssetError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	static async deleteFlyerBackground(req: Request, res: Response) {
		const { id: communityId } = req.params;
		try {
			const community = await communityService.clearFlyerBackground(communityId);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: 'Community not found' });
			}
			throw error;
		}
	}

	static async setFlyerCardOpacity(req: Request, res: Response) {
		const { id: communityId } = req.params;
		const { opacity } = req.body;
		try {
			const community = await communityService.setFlyerCardOpacity(communityId, opacity);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: 'Community not found' });
			}
			throw error;
		}
	}

	static async setFlyerOptions(req: Request, res: Response) {
		const { id: communityId } = req.params;
		const { flyerOptions } = req.body;
		try {
			const community = await communityService.setFlyerOptions(communityId, flyerOptions);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: 'Community not found' });
			}
			throw error;
		}
	}

	static async clearFlyerOptions(req: Request, res: Response) {
		const { id: communityId } = req.params;
		try {
			const community = await communityService.clearFlyerOptions(communityId);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: 'Community not found' });
			}
			throw error;
		}
	}

	// --- Recurrence Instance Management ---

	static async getMyCommunities(req: Request, res: Response) {
		try {
			const userId = (req.user as any)?.id;
			if (!userId) return res.status(401).json({ message: 'Not authenticated' });
			const data = await communityService.getMyCommunitiesWithMeetings(userId);
			res.json(data);
		} catch (error: any) {
			res.status(500).json({ message: error.message || 'Failed to fetch communities' });
		}
	}

	static async notifyMembersOfMeeting(req: Request, res: Response) {
		const { id: communityId, meetingId } = req.params;
		try {
			// Pasar expectedCommunityId al service para defense-in-depth (cross-tenant block)
			communityService.notifyMembersOfMeeting(meetingId, communityId).catch((err) => {
				console.error('[notifyMembersOfMeeting controller]', err);
			});
			res.status(202).json({ message: 'Notification queued' });
		} catch (error: any) {
			res.status(500).json({ message: error.message || 'Failed to queue notification' });
		}
	}

	static async createNextMeetingInstance(req: Request, res: Response) {
		const { id: meetingId } = req.params;
		// Default: notificar a miembros. ?notify=false suprime el email (caller que quiere
		// crear instancia silenciosa, e.g. backfill o testing).
		const notify = req.query.notify !== 'false';

		try {
			const { meeting, isPastDate } = await communityService.createNextMeetingInstance(meetingId, {
				notify,
			});
			res.status(201).json({ ...meeting, isPastDate });
		} catch (error: any) {
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			if (error.message === 'Meeting is not a recurrence template') {
				return res.status(400).json({ message: 'Meeting is not a recurrence template' });
			}
			if (
				error.message.includes('Failed to calculate') ||
				error.message.includes('Maximum number') ||
				error.message.includes('already exists')
			) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	// --- Attendance Tracking ---

	static async recordAttendance(req: Request, res: Response) {
		const { meetingId } = req.params;
		const records = req.body;
		const attendance = await communityService.recordAttendance(meetingId, records);
		res.status(201).json(attendance);
	}

	static async recordSingleAttendance(req: Request, res: Response) {
		const { id: communityId, meetingId } = req.params;
		const { memberId, attended, occurredAt } = req.body;

		try {
			const attendance = await communityService.recordSingleAttendance(
				communityId,
				meetingId,
				memberId,
				attended,
				occurredAt,
			);
			res.status(201).json(attendance);
		} catch (error: any) {
			if (error.message === 'Member not found') {
				return res.status(404).json({ message: 'Member not found' });
			}
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			throw error;
		}
	}

	static async getAttendance(req: Request, res: Response) {
		const { meetingId } = req.params;
		const attendance = await communityService.getAttendance(meetingId);
		res.json(attendance);
	}

	static async getMemberAttendance(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		try {
			const attendance = await communityService.getMemberAttendance(communityId, memberId);
			res.json(attendance);
		} catch (error: any) {
			if (error.message === 'Member not found') {
				return res.status(404).json({ message: 'Member not found' });
			}
			throw error;
		}
	}

	static async bulkRecordMemberAttendance(req: Request, res: Response) {
		const { id: communityId, memberId } = req.params;
		const { records } = req.body;
		try {
			const result = await communityService.bulkRecordMemberAttendance(
				communityId,
				memberId,
				records,
			);
			res.status(201).json(result);
		} catch (error: any) {
			if (error.message === 'Member not found') {
				return res.status(404).json({ message: 'Member not found' });
			}
			throw error;
		}
	}

	// --- Public Attendance (No Auth Required) ---

	static async getPublicCommunities(req: Request, res: Response) {
		const communities = await communityService.getPublicCommunities();
		res.json(communities);
	}

	static async getPublicMeetings(req: Request, res: Response) {
		const meetings = await communityService.getPublicMeetings();
		res.json(meetings);
	}

	// The public sheet is opened through a link that carries the meeting's
	// token (round 5, B2): `?t=`. Without it, or with a wrong one, the answer is
	// the same 404 as for an unknown meeting.
	private static sheetToken(req: Request): string {
		const token = (req.query as { t?: unknown }).t;
		return typeof token === 'string' ? token : '';
	}

	static async getAttendanceSheetLink(req: Request, res: Response) {
		const { id: communityId, meetingId } = req.params;
		try {
			res.json(await communityService.getAttendanceSheetLink(communityId, meetingId));
		} catch (error) {
			if ((error as Error)?.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			console.error('[communityController] getAttendanceSheetLink failed:', error);
			return res.status(500).json({ message: 'No se pudo generar el enlace' });
		}
	}

	static async getPublicAttendanceData(req: Request, res: Response) {
		const { communityId, meetingId } = req.params;
		const data = await communityService.getPublicAttendanceData(
			communityId,
			meetingId,
			CommunityController.sheetToken(req),
		);

		if (!data) {
			return res.status(404).json({ message: 'Community or meeting not found' });
		}

		res.json(data);
	}

	static async recordPublicAttendance(req: Request, res: Response) {
		const { communityId, meetingId } = req.params;
		const { memberId, attended, recaptchaToken } = req.body;

		// Verify reCAPTCHA token for public attendance recording
		const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
			action: RECAPTCHA_ACTIONS.PUBLIC_ATTENDANCE_TOGGLE,
			minScore: 0.5,
		});

		if (!recaptchaResult.valid) {
			return res
				.status(400)
				.json({ message: recaptchaResult.error || 'reCAPTCHA verification failed' });
		}

		try {
			if (
				!(await communityService.isAttendanceSheetTokenValid(
					communityId,
					meetingId,
					CommunityController.sheetToken(req),
				))
			) {
				return res.status(404).json({ message: 'Community or meeting not found' });
			}
			await communityService.recordSingleAttendance(communityId, meetingId, memberId, attended);
			res.json({ success: true, memberId, attended });
		} catch (error: any) {
			if (error.message === 'Member not found') {
				return res.status(404).json({ message: 'Member not found' });
			}
			if (error.message === 'Meeting not found') {
				return res.status(404).json({ message: 'Meeting not found' });
			}
			throw error;
		}
	}

	// --- Dashboard & Analytics ---

	static async getDashboardStats(req: Request, res: Response) {
		const { id } = req.params;
		const stats = await communityService.getDashboardStats(id);
		res.json(stats);
	}

	/**
	 * Asistencia agregada, filtrable por tipo de reunión. Responde la pregunta
	 * "¿quién viene de verdad a las preparaciones?" que el coordinador necesita
	 * para armar las mesas.
	 */
	static async getAttendanceStats(req: Request, res: Response) {
		const { id } = req.params;
		const filters = attendanceStatsFiltersSchema.parse(normalizeFilterQuery(req.query));
		try {
			const stats = await getAttendanceStats(id, filters);
			res.json(stats);
		} catch (error) {
			// El filtro por retiro cruza dos padrones: si el retiro no es de esta
			// comunidad, es un 400 explicado, no un 500.
			if (error instanceof RetreatCommunityMismatchError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	/**
	 * La misma tasa, proyectada sobre el equipo servidor de un retiro.
	 *
	 * El `communityId` va en la ruta (protegido por `requireCommunityAccess`) y NO
	 * se deduce del retiro: la asistencia es dato de la comunidad, así que quien
	 * la lea tiene que administrar ESA comunidad. Deducirla del `retreatId`
	 * dejaría el recurso validando el objeto menos específico de la ruta.
	 */
	static async getRetreatServerAttendance(req: Request, res: Response) {
		const { id, retreatId } = req.params;
		try {
			const result = await getServerAttendanceForRetreat(id, retreatId);
			res.json(result);
		} catch (error) {
			if (error instanceof RetreatCommunityMismatchError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	/**
	 * Duplicados candidatos en el ámbito de esta comunidad: su padrón más los
	 * participantes de sus retiros. Sólo PROPONE — la normalización de nombres
	 * dobla la ñ, así que "Peña" y "Pena" salen juntos y decide una persona.
	 */
	static async getDuplicateCandidates(req: Request, res: Response) {
		const candidates = await findDuplicateCandidatesForCommunity(req.params.id);
		res.json(candidates);
	}

	/**
	 * Cuántos pares pendientes, para el badge del botón "Duplicados": mismo
	 * criterio que el listado (loadDuplicateGroups), sin el enriquecimiento
	 * por ficha que sólo sirve para elegir superviviente.
	 */
	static async getDuplicateCount(req: Request, res: Response) {
		const count = await countDuplicateCandidatesForCommunity(req.params.id);
		res.json({ count });
	}

	/**
	 * Descartar un falso positivo: "no son la misma persona". El par deja de
	 * proponerse (lista, badge, hint) hasta que se deshaga el descarte.
	 * Idempotente: repetirlo devuelve la fila existente.
	 */
	static async dismissDuplicatePair(req: Request, res: Response) {
		try {
			const { participantAId, participantBId } = req.body ?? {};
			const dismissal = await dismissDuplicatePair(
				req.params.id,
				participantAId,
				participantBId,
				(req.user as any)?.id ?? null,
			);
			res.json(dismissal);
		} catch (error) {
			if (error instanceof ParticipantMergeError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	/** Pares descartados, con nombres: la sección con Deshacer. */
	static async listDuplicateDismissals(req: Request, res: Response) {
		res.json(await listDuplicateDismissals(req.params.id));
	}

	/** Deshacer un descarte: el par vuelve a proponerse. */
	static async undoDuplicateDismissal(req: Request, res: Response) {
		try {
			await undoDuplicateDismissal(req.params.id, req.params.dismissalId);
			res.status(204).end();
		} catch (error) {
			if (error instanceof ParticipantMergeError) {
				return res.status(404).json({ message: error.message });
			}
			throw error;
		}
	}

	/** Qué pasaría al fusionar, sin tocar nada. */
	static async previewParticipantMerge(req: Request, res: Response) {
		try {
			// Sin esto, un `keepId` ausente se convertía en la cadena "undefined" y el
			// error que llegaba al usuario era "alguna de las dos fichas no existe",
			// que no dice cuál es el problema.
			const parsed = mergePreviewQuerySchema.safeParse({
				keepId: req.query.keepId,
				mergeId: req.query.mergeId,
			});
			if (!parsed.success) {
				return res.status(400).json({
					message: 'Faltan o son inválidos los ids a comparar (keepId, mergeId)',
				});
			}
			res.json(await previewMerge(parsed.data.keepId, parsed.data.mergeId));
		} catch (error) {
			if (error instanceof ParticipantMergeError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	/**
	 * Fusiona dos fichas. Reapunta todas las referencias al superviviente y deja
	 * al absorbido como lápida.
	 *
	 * SECURITY: va sobre `requireCommunityOwner`, no sobre el acceso normal a la
	 * comunidad. Es cirugía de identidad global —toca 23 columnas de 19 tablas y
	 * afecta a retiros de otras comunidades— así que el permiso más específico
	 * que se puede exigir aquí es el más alto de la comunidad.
	 */
	static async mergeParticipantDuplicates(req: Request, res: Response) {
		const { id: communityId } = req.params;
		const { keepId, mergeId, matchedBy } = req.body ?? {};
		try {
			const result = await mergeParticipants(keepId, mergeId);

			// Audit fire-and-forget, DESPUÉS de que el merge resuelva y fuera de
			// su transacción: un audit caído no puede tirar atrás una fusión ya
			// hecha (mismo patrón que updateMemberProfile). Metadata compacta:
			// el detalle completo vive en las columnas reapuntadas y en la
			// lápida `mergedIntoParticipantId`.
			const totalRowsMoved = result.moves.reduce((sum, move) => sum + move.rows, 0);
			void communityAuditService.log({
				action: CommunityAuditAction.PARTICIPANT_MERGE,
				resourceType: 'participant',
				resourceId: keepId,
				communityId,
				actorUserId: (req.user as any)?.id,
				metadata: {
					keepId,
					mergeId,
					...(matchedBy ? { matchedBy } : {}),
					totalRowsMoved,
					attendanceMoved: result.attendanceMoved,
					attendanceMerged: result.attendanceMerged,
				},
				ipAddress: req.ip,
				userAgent: req.get('user-agent'),
			});

			res.json(result);
		} catch (error) {
			if (error instanceof ParticipantMergeError) {
				return res.status(400).json({ message: error.message });
			}
			throw error;
		}
	}

	// --- Admin Management ---

	/**
	 * CommunityAdmin.toJSON() elimina `invitationToken` para no filtrarlo en
	 * respuestas genéricas. Pero el OWNER (o superadmin) sí necesita el token para
	 * construir el enlace de invitación (`/accept-community-invitation/{token}`).
	 *
	 * SECURITY: el token es un secreto de la invitación pendiente; solo debe
	 * exponerse a owner/superadmin, NO a co-admins (un admin no-owner no genera ni
	 * gestiona invitaciones). Llamar a esta función solo tras verificar ese rol.
	 */
	private static serializeAdminWithToken(admin: any) {
		if (!admin) return admin;
		return {
			id: admin.id,
			communityId: admin.communityId,
			userId: admin.userId,
			role: admin.role,
			status: admin.status,
			invitedBy: admin.invitedBy,
			invitedAt: admin.invitedAt,
			acceptedAt: admin.acceptedAt,
			invitationToken: admin.invitationToken ?? null,
			invitationExpiresAt: admin.invitationExpiresAt ?? null,
			user: admin.user,
			inviter: admin.inviter,
		};
	}

	static async inviteAdmin(req: Request, res: Response) {
		const { id } = req.params;
		const { email } = req.body;
		const userId = (req.user as any).id;
		const invitation = await communityService.inviteAdmin(id, email, userId);
		void communityAuditService.log({
			action: CommunityAuditAction.ADMIN_INVITE,
			resourceType: 'community_admin',
			resourceId: (invitation as any)?.id,
			communityId: id,
			actorUserId: userId,
			metadata: { invitedEmail: email },
			ipAddress: req.ip,
			userAgent: req.get('user-agent'),
		});
		res.status(201).json(CommunityController.serializeAdminWithToken(invitation));
	}

	static async addAdmin(req: Request, res: Response) {
		const { id } = req.params;
		const { userId } = req.body;
		const actorUserId = (req.user as any).id;
		try {
			const admin = await communityService.addAdminDirect(id, userId, actorUserId);
			void communityAuditService.log({
				action: CommunityAuditAction.ADMIN_ADD,
				resourceType: 'community_admin',
				resourceId: (admin as any)?.id,
				communityId: id,
				actorUserId,
				metadata: { addedUserId: userId, direct: true },
				ipAddress: req.ip,
				userAgent: req.get('user-agent'),
			});
			res.status(201).json(admin);
		} catch (err: any) {
			if (err?.message === 'User not found') {
				return res.status(404).json({ message: 'Usuario no encontrado' });
			}
			return res
				.status(400)
				.json({ message: err?.message || 'No se pudo agregar el administrador' });
		}
	}

	static async getAdmins(req: Request, res: Response) {
		const { id } = req.params;
		const admins = await communityService.getAdmins(id);
		// SECURITY: el invitationToken de las invitaciones pendientes es un secreto.
		// Solo el owner (o superadmin) lo recibe — para que su botón "copiar enlace"
		// funcione tras recargar. requireCommunityAccess deja pasar también a co-admins
		// no-owner; a ellos se les devuelve la entidad cruda, cuyo toJSON() elimina el token.
		// req.communityAdmin === null ⇒ superadmin; .role === 'owner' ⇒ owner.
		const requester = (req as any).communityAdmin;
		const isOwnerOrSuperadmin = requester === null || requester?.role === 'owner';
		if (isOwnerOrSuperadmin) {
			res.json(admins.map((a) => CommunityController.serializeAdminWithToken(a)));
		} else {
			res.json(admins);
		}
	}

	static async acceptInvitation(req: Request, res: Response) {
		const { token, recaptchaToken } = req.body;

		// Verify reCAPTCHA token for public invitation acceptance
		const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
			action: RECAPTCHA_ACTIONS.COMMUNITY_INVITATION_ACCEPT,
			minScore: 0.5,
		});

		if (!recaptchaResult.valid) {
			return res
				.status(400)
				.json({ message: recaptchaResult.error || 'reCAPTCHA verification failed' });
		}

		const userId = (req.user as any).id;
		try {
			const admin = await communityService.acceptInvitation(token, userId);
			res.json(admin);
		} catch (err: any) {
			// Translate service-level codes to HTTP responses.
			// 403 EMAIL_NOT_VERIFIED, 410 INVITATION_EXPIRED, 400 generic.
			if (err?.code === 'EMAIL_NOT_VERIFIED') {
				return res.status(403).json({
					message: 'Debes verificar tu correo antes de aceptar invitaciones.',
					error: 'EMAIL_NOT_VERIFIED',
				});
			}
			if (err?.code === 'INVITATION_EXPIRED') {
				return res.status(410).json({
					message: 'Esta invitación ha expirado. Solicita una nueva.',
					error: 'INVITATION_EXPIRED',
				});
			}
			return res.status(400).json({ message: err?.message || 'Invalid invitation' });
		}
	}

	static async getInvitationStatus(req: Request, res: Response) {
		const { token } = req.params;
		const status = await communityService.getInvitationStatus(token);
		if (!status) {
			return res.status(404).json({ message: 'Invitation not found' });
		}
		res.json(status);
	}

	static async revokeAdmin(req: Request, res: Response) {
		const { id, userId } = req.params;
		await communityService.revokeAdmin(id, userId);
		void communityAuditService.log({
			action: CommunityAuditAction.ADMIN_REVOKE,
			resourceType: 'community_admin',
			resourceId: userId,
			communityId: id,
			actorUserId: (req.user as any)?.id,
			ipAddress: req.ip,
			userAgent: req.get('user-agent'),
		});
		res.status(204).send();
	}

	// --- Public Join Request ---

	static async publicJoinRequest(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const { firstName, lastName, email, cellPhone, recaptchaToken } = req.body;

			// Verify reCAPTCHA token
			const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
				action: RECAPTCHA_ACTIONS.COMMUNITY_JOIN,
				minScore: 0.5,
			});

			if (!recaptchaResult.valid) {
				return res
					.status(400)
					.json({ message: recaptchaResult.error || 'reCAPTCHA verification failed' });
			}

			// Validate required fields
			if (!firstName || !lastName || !email || !cellPhone) {
				return res.status(400).json({
					message: 'First name, last name, email, and cell phone are required',
				});
			}

			// Validate email format
			const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
			if (!emailRegex.test(email)) {
				return res.status(400).json({ message: 'Invalid email format' });
			}

			// Validate phone format
			const phoneRegex = /^[+]?[\d\s()-]+$/;
			if (!phoneRegex.test(cellPhone)) {
				return res.status(400).json({ message: 'Invalid phone format' });
			}

			// Check for duplicate email in this community
			const existingMember = await communityService.findMemberByEmailAndCommunity(email, id);
			if (existingMember) {
				return res.status(409).json({
					message: 'Already a member of this community',
				});
			}

			try {
				const member = await communityService.createPublicJoinRequest(id, {
					firstName,
					lastName,
					email,
					cellPhone,
					birthDate: req.body?.birthDate,
				});
				return res.status(201).json(member);
			} catch (err: any) {
				// Race condition o duplicado detectado dentro de la transacción
				if (err?.code === 'ALREADY_MEMBER') {
					return res.status(409).json({ message: 'Already a member of this community' });
				}
				throw err;
			}
		} catch (error) {
			// Public route: the reason stays in the server log.
			console.error('[communityService] public join request failed:', error);
			res.status(500).json({ message: 'No se pudo enviar la solicitud. Inténtalo más tarde.' });
		}
	}

	// --- Public Community Registration ---

	static async publicRegisterCommunity(req: Request, res: Response) {
		try {
			const { recaptchaToken, ...data } = req.body;

			const recaptchaResult = await recaptchaService.verifyToken(recaptchaToken, {
				action: RECAPTCHA_ACTIONS.COMMUNITY_REGISTER,
				minScore: 0.5,
			});

			if (!recaptchaResult.valid) {
				return res
					.status(400)
					.json({ message: recaptchaResult.error || 'reCAPTCHA verification failed' });
			}

			const community = await communityService.publicRegisterCommunity(data);

			// No exponemos toda la entidad: solo confirmación.
			res.status(201).json({
				id: community.id,
				status: community.status,
				message: 'Tu comunidad fue registrada. Un administrador la revisará antes de publicarla.',
			});
		} catch (error: any) {
			console.error('Error registering community publicly:', error);
			res.status(500).json({
				message: error.message || 'Failed to register community',
			});
		}
	}

	static async listPendingCommunities(_req: Request, res: Response) {
		try {
			const communities = await communityService.listPendingCommunities();
			res.json(communities);
		} catch (error: any) {
			res.status(500).json({ message: error.message || 'Failed to list pending communities' });
		}
	}

	static async approveCommunity(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const userId = (req.user as any).id;
			const community = await communityService.approveCommunity(id, userId);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: error.message });
			}
			res.status(500).json({ message: error.message || 'Failed to approve community' });
		}
	}

	static async rejectCommunity(req: Request, res: Response) {
		try {
			const { id } = req.params;
			const { rejectionReason } = req.body || {};
			const userId = (req.user as any).id;
			const community = await communityService.rejectCommunity(id, userId, rejectionReason);
			res.json(community);
		} catch (error: any) {
			if (error.message === 'Community not found') {
				return res.status(404).json({ message: error.message });
			}
			res.status(500).json({ message: error.message || 'Failed to reject community' });
		}
	}
}
