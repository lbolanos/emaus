import crypto from 'crypto';
import { AppDataSource } from '../data-source';
import { Community } from '../entities/community.entity';
import { CommunityMember } from '../entities/communityMember.entity';
import { CommunityMeeting } from '../entities/communityMeeting.entity';
import { CommunityMeetingPhotoTag } from '../entities/communityMeetingPhotoTag.entity';
import { invalidateFaceGallery } from './faceMatchService';
import { CommunityAdmin } from '../entities/communityAdmin.entity';
import { CommunityAttendance } from '../entities/communityAttendance.entity';
import { User } from '../entities/user.entity';
import { UserRole } from '../entities/userRole.entity';
import { Participant } from '../entities/participant.entity';
import { Retreat } from '../entities/retreat.entity';
import { RetreatParticipant } from '../entities/retreatParticipant.entity';
import {
	MemberState,
	type ImportMembersSkip,
	type MemberCandidate,
	type MeetingFlyerOptions,
} from '@repo/types';
import { In, MoreThanOrEqual, Not, type FindOptionsSelect } from 'typeorm';
import { calculateNextOccurrence, nextWeekdayOccurrence } from '../utils/recurrenceUtils';
import { EmailService } from './emailService';
import { MessageTemplate } from '../entities/messageTemplate.entity';
import { imageService } from './imageService';
import { avatarStorageService } from './avatarStorageService';
import { s3Service } from './s3Service';
import { storeFlyerAsset } from './flyerAssetService';
// renderTemplate (línea ~39) usa single-pass regex local en vez de los
// helpers de `@repo/utils` para prevenir placeholder-spoofing. Pero el
// resto del service sí usa `resolveMemberProfile` para resolver el overlay
// per-community sobre el Participant subyacente.
import {
	BIRTH_DATE_SENTINEL,
	resolveMemberProfile,
	resolveMemberBirthday,
	normalizeBirthdayValue,
	daysUntilBirthday,
	turningAge,
	todayInTimezone,
} from '@repo/utils';
import { inferTimezoneFromCoords } from '../utils/date.transformer';
import {
	ROSTER_STATES,
	computeMemberRates,
	loadAttendedByMember,
	loadConsideredMeetings,
} from './communityAttendanceStats';

/**
 * Devuelve la IANA timezone donde la community vive. Fallback a CDMX si la
 * community no tiene `timezone` persistida (típicamente porque no se han
 * capturado coordenadas todavía). Sync: el lookup async de coords pasó por
 * create/update; las funciones de render deben ser baratas.
 */
export const getCommunityTimezone = (community: { timezone?: string | null } | null | undefined): string => {
	return community?.timezone || 'America/Mexico_City';
};

/**
 * Parsea un datetime crudo de SQLite ('YYYY-MM-DD HH:MM:SS.mmm', sin zona) como
 * UTC. Mismo criterio que `DateTimeTransformer`, pero para filas que vuelven de
 * un `AppDataSource.query()` a pelo, donde el transformer de la entidad no
 * corre. Sin esto, `new Date()` las interpretaría como hora local y se irían
 * 6 horas en CDMX.
 */
const parseSqliteDate = (raw: string | null | undefined): Date | null => {
	if (!raw) return null;
	const normalized =
		raw.endsWith('Z') || raw.includes('+') ? raw : `${raw.replace(' ', 'T')}Z`;
	const parsed = new Date(normalized);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/**
 * Estados en los que NO se envía email: el canal está roto o el contacto está
 * explícitamente vetado.
 *   - wrong_contact_info: correo/teléfono inválido (rebotaría).
 *   - paused: el miembro pidió pausa temporal.
 *   - do_not_contact: lista negra explícita.
 * Todos los demás estados SÍ reciben invitaciones de reunión: todos están
 * invitados a venir. Es lista de EXCLUSIÓN a propósito — un estado nuevo en el
 * futuro recibe email por default (inclusivo), salvo que se agregue aquí.
 */
export const EMAIL_SILENT_STATES = ['wrong_contact_info', 'paused', 'do_not_contact'] as const;

/**
 * Conflicto del alta manual de miembro (`POST /communities/:id/members/create`)
 * cuando la persona ya existe en el sistema. Lleva el código discriminante y
 * un payload mínimo (nombres; SIN email/teléfono de los candidatos) que el
 * controller expone en el 409 para que el admin confirme el vínculo.
 *
 *   - ALREADY_MEMBER: la persona encontrada ya pertenece a esta comunidad.
 *   - EXISTING_PARTICIPANT_FOUND: hay 1..N candidatos a vincular (fase 1 del
 *     flujo de confirmación; el admin reenvía con linkParticipantId).
 *   - LINK_TARGET_MISMATCH: el linkParticipantId reenviado ya no está en la
 *     lista de candidatos recomputada (datos cambiaron entre fases).
 */
export type MemberCreateConflictCode =
	| 'ALREADY_MEMBER'
	| 'EXISTING_PARTICIPANT_FOUND'
	| 'LINK_TARGET_MISMATCH';

export class MemberCreateConflictError extends Error {
	constructor(
		public readonly code: MemberCreateConflictCode,
		public readonly payload: {
			member?: { memberId: string; firstName: string; lastName: string };
			candidates?: MemberCandidate[];
		},
		message: string,
	) {
		super(message);
		this.name = 'MemberCreateConflictError';
	}
}

/**
 * Feature flag temporal — el envío automático de invitaciones de reunión está
 * apagado por default. El usuario lo pausó hasta que se valide el tono / cadencia
 * con los coordinadores. Reactivar seteando la env var
 * `MEETING_EMAIL_NOTIFICATIONS_ENABLED=true` (o cambiando el default a `true`
 * cuando se confirme).
 *
 * NOTA: solo afecta los DISPAROS AUTOMÁTICOS desde `createMeeting`,
 * `createNextMeetingInstance` y el cron `meetingInstanceGeneratorService`. El
 * endpoint manual `POST /communities/:id/meetings/:meetingId/notify` que el
 * coordinador dispara explícitamente desde la UI **sigue funcionando** sin
 * importar este flag — es decisión consciente del coordinador.
 */
export const isMeetingEmailNotificationsEnabled = (): boolean =>
	process.env.MEETING_EMAIL_NOTIFICATIONS_ENABLED === 'true';

/**
 * Key for "same phone" inside a community: the last 10 digits, or null when fewer
 * than 7 remain (too short to trust). Shared by the import pre-check and the
 * candidate list so the dialog never flags a conflict the import would not.
 */
const phoneKey = (phone: string | null | undefined): string | null => {
	const key = (phone ?? '').replace(/\D/g, '').slice(-10);
	return key.length >= 7 ? key : null;
};

// What an unauthenticated answer may say about a community: the same list for
// the public directory and for the community embedded in the public meetings
// feed. The contact person, who created or approved it and the flyer internals
// are not public, and a column added later does not become public by default.
const PUBLIC_COMMUNITY_FIELDS = [
	'id',
	'name',
	'description',
	'city',
	'state',
	'zipCode',
	'address1',
	'address2',
	'country',
	'parish',
	'diocese',
	'googleMapsUrl',
	'website',
	'facebookUrl',
	'instagramUrl',
	'latitude',
	'longitude',
	// Without it a visitor's browser cannot tell the community's local time.
	'timezone',
	'defaultMeetingDayOfWeek',
	'defaultMeetingTime',
	'defaultMeetingDurationMinutes',
	'defaultMeetingDescription',
] as const satisfies readonly (keyof Community)[];

const publicCommunitySelect = (): FindOptionsSelect<Community> =>
	Object.fromEntries(PUBLIC_COMMUNITY_FIELDS.map((field) => [field, true])) as FindOptionsSelect<Community>;

export class CommunityService {
	private communityRepo = AppDataSource.getRepository(Community);
	private memberRepo = AppDataSource.getRepository(CommunityMember);
	private meetingRepo = AppDataSource.getRepository(CommunityMeeting);
	private adminRepo = AppDataSource.getRepository(CommunityAdmin);
	private attendanceRepo = AppDataSource.getRepository(CommunityAttendance);
	private participantRepo = AppDataSource.getRepository(Participant);
	// Lazy getter: el monkey-patch de AppDataSource.getRepository en test-setup
	// requiere resolver el repo en el momento del call, no al construir el service.
	private get messageTemplateRepo() {
		return AppDataSource.getRepository(MessageTemplate);
	}

	/**
	 * Renderiza una plantilla de `message_templates` para emails de comunidad.
	 * Prefiere la plantilla específica de la community; si no existe, usa la
	 * global (`communityId IS NULL`). Devuelve `null` si no hay plantilla — el
	 * caller debe caer al HTML inline (fallback de seguridad).
	 *
	 * Soporta dos sintaxis de placeholders para retro-compatibilidad:
	 *   1. `{{var}}` (mustache) — usado por las plantillas seed originales y
	 *      por overrides de comunidad creados antes de la migration de
	 *      normalización (20260518173857).
	 *   2. `{participant.firstName}` / `{community.name}` ... (canónica) —
	 *      sintaxis estándar del sistema que el variable picker del editor
	 *      conoce y expone al usuario.
	 *
	 * SECURITY:
	 *  - Todas las variables se pasan por `escapeHtml` antes de interpolarse
	 *    para prevenir XSS en clientes de correo que renderizan HTML.
	 *  - **Single-pass replacement**. La implementación anterior hacía dos
	 *    pasadas secuenciales (mustache, después canónica), lo que permitía
	 *    placeholder-spoofing: un participante con `firstName = '{community.name}'`
	 *    veía su nombre reemplazado por el nombre real de la comunidad en
	 *    el output. Ahora un único regex global matchea ambos formatos y
	 *    sustituye con valores pre-escapados; los outputs de un placeholder
	 *    NO se re-procesan.
	 */
	private async renderTemplate(
		type: string,
		communityId: string | null,
		vars: Record<string, string | number | null | undefined>,
	): Promise<string | null> {
		try {
			const template = await this.messageTemplateRepo
				.createQueryBuilder('t')
				.where('t.type = :type', { type })
				.andWhere('t.scope = :scope', { scope: 'community' })
				.andWhere('(t.communityId = :cid OR t.communityId IS NULL)', { cid: communityId })
				.orderBy('CASE WHEN t.communityId IS NULL THEN 1 ELSE 0 END', 'ASC')
				.getOne();
			if (!template) return null;

			const safeVars: Record<string, string> = {};
			for (const [k, v] of Object.entries(vars)) {
				safeVars[k] = escapeHtml(v == null ? '' : String(v));
			}

			// Mapeo de flat vars → canonical keys ({scope.var}). Cada
			// `safeVars[X]` ya está escapado, así que la sustitución es segura.
			const canonical: Record<string, string> = {
				'participant.firstName': safeVars.firstName ?? '',
				'community.name': safeVars.communityName ?? '',
				'community.meetingTitle': safeVars.meetingTitle ?? '',
				'community.meetingDate': safeVars.meetingDate ?? '',
				'community.attendanceLink': safeVars.attendanceLink ?? '',
				'community.requesterName': safeVars.requesterName ?? '',
				'community.requesterEmail': safeVars.requesterEmail ?? '',
				'community.requesterPhone': safeVars.requesterPhone ?? '',
				'community.userEmail': safeVars.userEmail ?? '',
				'community.acceptUrl': safeVars.acceptUrl ?? '',
			};

			// Single-pass regex: matchea `{{key}}` o `{scope.key}`. La función
			// de reemplazo opera sobre el match del template original (NUNCA
			// sobre el output previo), eliminando el vector de placeholder
			// spoofing donde un valor de usuario simulaba un placeholder.
			const combinedRegex = /\{\{([\w]+)\}\}|\{([\w]+\.[\w]+)\}/g;
			const out = template.message.replace(combinedRegex, (match, mustacheKey, canonicalKey) => {
				if (mustacheKey && Object.prototype.hasOwnProperty.call(safeVars, mustacheKey)) {
					return safeVars[mustacheKey];
				}
				if (canonicalKey && Object.prototype.hasOwnProperty.call(canonical, canonicalKey)) {
					return canonical[canonicalKey];
				}
				// Placeholder desconocido — preservar literal (más informativo
				// para depurar plantillas mal escritas que devolver vacío).
				return match;
			});

			return out;
		} catch (err) {
			console.error(`[renderTemplate] type=${type} failed:`, err);
			return null;
		}
	}

	/**
	 * Envuelve un body plain-text renderizado (de `renderTemplate`) en un
	 * shell HTML compatible con clientes de correo. Convierte saltos de línea
	 * a `<br>` y enlaces URL crudos en `<a>` clickeables.
	 */
	private wrapTemplateHtml(plainBody: string): string {
		const withBr = plainBody.replace(/\n/g, '<br>');
		const withLinks = withBr.replace(
			/(https?:\/\/[^\s<]+)/g,
			'<a href="$1" style="color:#8DAA91;">$1</a>',
		);
		return `
			<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1c1917;">
				${withLinks}
			</div>
		`.trim();
	}

	// --- Community CRUD ---

	async createCommunity(data: Partial<Community>, userId: string) {
		// Inferir timezone desde lat/lon si vienen pero no se pasó timezone
		// explícita. Falla silenciosa: si tz-lookup no resuelve, queda NULL
		// y el helper cae a CDMX.
		let timezone = data.timezone ?? null;
		if (!timezone && typeof data.latitude === 'number' && typeof data.longitude === 'number') {
			timezone = await inferTimezoneFromCoords(data.latitude, data.longitude);
		}
		const community = this.communityRepo.create({
			...data,
			timezone: timezone ?? null,
			createdBy: userId,
		});
		const savedCommunity = await this.communityRepo.save(community);

		// Automatically add creator as owner
		const admin = this.adminRepo.create({
			communityId: savedCommunity.id,
			userId,
			role: 'owner',
			status: 'active',
			acceptedAt: new Date(),
		});
		await this.adminRepo.save(admin);

		return savedCommunity;
	}

	async getCommunities(userId: string) {
		// Superadmin ve TODAS las comunidades activas. Query directa al repo de
		// UserRole para evitar la dependencia con authorizationService (singleton
		// con cache que rompe los tests aislados con AppDataSource swap).
		const isSuperadmin =
			(await AppDataSource.getRepository(UserRole)
				.createQueryBuilder('ur')
				.leftJoin('ur.role', 'role')
				.where('ur.userId = :userId', { userId })
				.andWhere('role.name = :name', { name: 'superadmin' })
				.getCount()) > 0;

		let communities: Community[];
		if (isSuperadmin) {
			communities = await this.communityRepo.find({
				where: { status: 'active' },
			});
		} else {
			const adminRecords = await this.adminRepo.find({
				where: { userId, status: 'active' },
				relations: ['community'],
			});
			communities = adminRecords
				.map((record) => record.community)
				.filter((community) => community && community.id);
		}

		// Add member count + viewerRole to each community.
		// SECURITY: el frontend usa viewerRole para ocultar acciones owner-only
		// (botón "Editar comunidad" en la lista).
		const communitiesWithCounts = await Promise.all(
			communities.map(async (community) => {
				const memberCount = await this.memberRepo.count({
					where: { communityId: community.id },
				});
				let viewerRole: 'superadmin' | 'owner' | 'admin' | null = null;
				if (isSuperadmin) {
					viewerRole = 'superadmin';
				} else {
					const adminRecord = await this.adminRepo.findOne({
						where: { communityId: community.id, userId, status: 'active' },
					});
					viewerRole = (adminRecord?.role as 'owner' | 'admin') || null;
				}
				return {
					...community,
					memberCount,
					viewerRole,
				};
			}),
		);

		return communitiesWithCounts;
	}

	async getCommunityById(id: string) {
		return this.communityRepo.findOne({
			where: { id },
			relations: ['creator'],
		});
	}

	async updateCommunity(id: string, data: Partial<Community>) {
		// Si las coordenadas cambian (y no se está pasando timezone explícita),
		// recalcular timezone. Caso típico: el admin pega un Google Maps URL
		// nuevo y la community se mudó de zona.
		const patch: Partial<Community> = { ...data };
		const coordsChanged =
			typeof patch.latitude === 'number' && typeof patch.longitude === 'number';
		if (patch.timezone === undefined && coordsChanged) {
			const inferred = await inferTimezoneFromCoords(patch.latitude, patch.longitude);
			if (inferred) patch.timezone = inferred;
		}
		await this.communityRepo.update(id, patch);
		return this.getCommunityById(id);
	}

	async deleteCommunity(id: string) {
		// `retreat.communityId` no tiene FK física (se añadió por ALTER TABLE, ver
		// la migración AddMeetingTypeAndRetreatCommunity), así que ningún
		// ON DELETE SET NULL lo va a limpiar: hay que desvincular a mano o los
		// retiros quedan apuntando a una comunidad que ya no existe.
		await AppDataSource.getRepository(Retreat).update({ communityId: id }, { communityId: null });
		await this.communityRepo.delete(id);
	}

	// --- Member Management ---

	/**
	 * The retreat each member was imported from, for its label in the roster.
	 * Only id, parish and start date travel: the full Retreat carries payment
	 * details no community admin needs. A deleted retreat simply isn't found.
	 */
	private async loadSourceRetreats(members: CommunityMember[]) {
		const ids = [
			...new Set(members.map((m) => m.sourceRetreatId).filter((id): id is string => !!id)),
		];
		const byId = new Map<string, { id: string; parish: string; startDate: Date }>();
		if (ids.length === 0) return byId;

		const retreats = await AppDataSource.getRepository(Retreat).find({
			where: { id: In(ids) },
			select: ['id', 'parish', 'startDate'],
		});
		for (const r of retreats) byId.set(r.id, { id: r.id, parish: r.parish, startDate: r.startDate });
		return byId;
	}

	async getMembers(communityId: string, state?: MemberState) {
		const where: any = { communityId };
		if (state) {
			where.state = state;
		}

		// Excluir participantes que ejercieron su derecho de borrado de datos
		// (dataDeletedAt != null → nombre anonimizado a "(eliminado)", email
		// deleted-<id>@local): no deben reaparecer en el roster de la comunidad.
		const members = (
			await this.memberRepo.find({
				where,
				relations: ['participant'],
			})
		).filter((m) => !m.participant?.dataDeletedAt);
		const sourceRetreats = await this.loadSourceRetreats(members);
		const sourceRetreatOf = (m: CommunityMember) =>
			(m.sourceRetreatId && sourceRetreats.get(m.sourceRetreatId)) || null;

		// Last message sent (community scope) per participant — para que el
		// frontend pueda ordenar por "último contacto" sin un round-trip extra.
		// Usamos query agregada en vez de join lateral para evitar fan-out con
		// la tabla de attendance.
		const lastMessageRows: { participantId: string; lastSentAt: string }[] =
			await AppDataSource.query(
				`SELECT participantId, MAX(sentAt) as lastSentAt
				 FROM participant_communications
				 WHERE scope = 'community' AND communityId = ?
				 GROUP BY participantId`,
				[communityId],
			);
		const lastMessageByParticipant: Record<string, string> = {};
		for (const row of lastMessageRows) {
			if (row.participantId && row.lastSentAt) {
				// SQLite devuelve 'YYYY-MM-DD HH:MM:SS' SIN sufijo TZ. Los datos
				// son UTC (CreateDateColumn usa CURRENT_TIMESTAMP) pero el string
				// no lo dice. Si lo enviamos así, `new Date(...)` en el navegador
				// lo trata como LOCAL → la marca "hace X" sale corrida por la
				// diferencia de TZ del cliente. Normalizar a ISO UTC explícito.
				const raw = row.lastSentAt;
				const isoUtc =
					raw.endsWith('Z') || raw.includes('+')
						? raw
						: raw.replace(' ', 'T') + 'Z';
				lastMessageByParticipant[row.participantId] = isoUtc;
			}
		}

		// Tasa de asistencia por miembro. La regla de qué reuniones cuentan vive
		// en `communityAttendanceStats` y es la MISMA que usa el reporte por tipo
		// de reunión, para que el badge de esta lista y el ranking del reporte no
		// puedan discrepar. Antes se calculaba aquí sobre `meetingRepo.find({
		// communityId })` a secas: contaba anuncios y, peor, contaba las reuniones
		// FUTURAS —a las que nadie ha asistido todavía— en el denominador de todos,
		// hundiendo cada porcentaje frente al que mostraba el dashboard.
		const { considered } = await loadConsideredMeetings(communityId);

		if (considered.length === 0) {
			return members
				.map((m) => ({
					...m,
					lastMeetingsAttendanceRate: 0,
					lastMeetingsFrequency: 'none' as const,
					lastMeetingsAttended: 0,
					lastMeetingsTotal: 0,
					lastMessageSentAt: lastMessageByParticipant[m.participantId] || null,
					sourceRetreat: sourceRetreatOf(m),
				}))
				.sort((a, b) => b.joinedAt.getTime() - a.joinedAt.getTime());
		}

		const attendedByMember = await loadAttendedByMember(considered.map((m) => m.id));
		const rates = computeMemberRates(considered, attendedByMember, members);

		const membersWithRate = members.map((member) => {
			const rate = rates.get(member.id)!;
			return {
				...member,
				lastMeetingsAttendanceRate: rate.ratePercent,
				lastMeetingsFrequency: rate.frequency,
				// Conteo que respalda el porcentaje (asistidas / total que le cuentan).
				// El badge lo muestra como "Alta (100% · 1/1)" para dar contexto.
				lastMeetingsAttended: rate.attended,
				lastMeetingsTotal: rate.total,
				lastMessageSentAt: lastMessageByParticipant[member.participantId] || null,
				sourceRetreat: sourceRetreatOf(member),
			};
		});

		// Sort by attendance rate (highest first), then by join date
		return membersWithRate.sort((a, b) => {
			const rateDiff = (b.lastMeetingsAttendanceRate || 0) - (a.lastMeetingsAttendanceRate || 0);
			if (rateDiff !== 0) return rateDiff;
			return b.joinedAt.getTime() - a.joinedAt.getTime();
		});
	}

	/**
	 * SECURITY (P2): Determina qué rol tiene el viewer en una community.
	 * Usado para decidir si el response de getMembers incluye PII completa
	 * (owner/superadmin) o solo campos básicos (admin invitado).
	 */
	async getViewerRoleForCommunity(
		userId: string,
		communityId: string,
		isSuperadmin: boolean,
	): Promise<'superadmin' | 'owner' | 'admin' | null> {
		if (isSuperadmin) return 'superadmin';
		const adminRecord = await this.adminRepo.findOne({
			where: { communityId, userId, status: 'active' },
		});
		if (!adminRecord) return null;
		return adminRecord.role as 'owner' | 'admin';
	}

	/**
	 * Devuelve miembros con PII filtrada según el rol del viewer.
	 * - superadmin/owner: PII completa (lo mismo que getMembers)
	 * - admin: solo campos básicos del participant (firstName, lastName, email, cellPhone)
	 *   — campos sensibles (dirección, médico, contactos de emergencia, fecha nacimiento,
	 *   teléfonos secundarios) NO se exponen.
	 */
	async getMembersForViewer(
		communityId: string,
		viewer: { userId: string; isSuperadmin: boolean },
		state?: MemberState,
	) {
		const role = await this.getViewerRoleForCommunity(
			viewer.userId,
			communityId,
			viewer.isSuperadmin,
		);
		const members = await this.getMembers(communityId, state);
		const isPrivileged = role === 'superadmin' || role === 'owner';

		return Promise.all(
			members.map(async (m: any) => {
			// El cumpleaños efectivo se resuelve SIEMPRE aquí, en el servidor. El
			// frontend recibe campos derivados y nunca el crudo: así no necesita
			// saber del fallback al participant ni de la detección del relleno
			// automático del alta, y el filtro de PII de abajo no se puede
			// esquivar leyendo otra columna.
				const birthday = resolveMemberBirthday(m);
				const withDerived = {
					...m,
					// Día y mes: los ve cualquier admin — es lo que hace falta para felicitar.
					birthdayMonthDay: birthday.monthDay,
					// El año (y con él la edad) es PII sensible: solo owner y superadmin.
					birthdayYear: isPrivileged ? birthday.year : null,
					// La foto vive en un prefijo S3 privado: la URL cruda no abre. Se
					// firma en cada lectura (la firma es local y barata).
					photoUrl: await s3Service.presignPrivateUrl(m.photoUrl),
					// La key solo sirve para borrar en el servidor; no viaja al cliente.
					photoS3Key: undefined,
				};

				if (isPrivileged) return withDerived;

				// Admin no-owner: trim PII sensible. `birthDate` se descarta del objeto
				// — dejarlo pasar filtraría el año que `birthdayYear` acaba de ocultar.
				// La foto SÍ se queda: reconocer una cara en la reunión es justo para
				// lo que sirve, y es tarea de todo el equipo, no solo del owner.
				const { birthDate: _hiddenBirthDate, ...rest } = withDerived;
				return {
					...rest,
					participant: m.participant
						? {
								id: m.participant.id,
								firstName: m.participant.firstName,
								lastName: m.participant.lastName,
								email: m.participant.email,
								cellPhone: m.participant.cellPhone,
								// Marcar explícitamente como trimmed para que el frontend sepa
								_trimmed: true,
							}
						: null,
				};
			}),
		);
	}

	/**
	 * Miembros que cumplen años dentro de los próximos `windowDays` días,
	 * ordenados por proximidad. Alimenta el panel "Cumplen pronto", desde donde
	 * el coordinador dispara la felicitación a mano.
	 *
	 * Criterios:
	 *  - "Hoy" se resuelve en la zona horaria de la comunidad, no en la del
	 *    servidor. Todo el cálculo va sobre componentes de calendario y strings
	 *    'MM-DD' — nunca sobre `Date`, que es donde este proyecto ha perdido
	 *    días enteros.
	 *  - Audiencia: la lista positiva canónica de estados (`active_member` y
	 *    `pending_verification`). Los demás son declinaciones o canales rotos.
	 *  - `doNotContact` del Participant excluye siempre.
	 *  - El año de nacimiento y la edad solo viajan si el viewer es owner o
	 *    superadmin, igual que en `getMembersForViewer`.
	 */
	async getUpcomingBirthdays(
		communityId: string,
		viewer: { userId: string; isSuperadmin: boolean },
		windowDays = 30,
	) {
		const role = await this.getViewerRoleForCommunity(
			viewer.userId,
			communityId,
			viewer.isSuperadmin,
		);
		const isPrivileged = role === 'superadmin' || role === 'owner';

		const community = await this.communityRepo.findOne({ where: { id: communityId } });
		const today = todayInTimezone(getCommunityTimezone(community));

		const members = (await this.getMembers(communityId)).filter(
			(m: any) =>
				['active_member', 'pending_verification'].includes(m.state) &&
				!m.participant?.doNotContact,
		);

		const upcoming = members
			.map((m: any) => {
				const birthday = resolveMemberBirthday(m);
				const daysUntil = daysUntilBirthday(birthday.monthDay, today);
				return { member: m, birthday, daysUntil };
			})
			.filter((row) => row.daysUntil !== null && row.daysUntil <= windowDays);

		// ¿A quién ya felicitaron? `participant_communications` no guarda el tipo
		// de plantilla, así que hay que resolverlo por join contra la plantilla
		// usada. Se comparan fechas con `datetime()` de SQLite y no con un ISO de
		// JS: la columna se persiste como 'YYYY-MM-DD HH:MM:SS.mmm' sin zona, y un
		// ISO con 'T' y 'Z' no compara bien contra ese formato.
		const greetingRows: { participantId: string; lastSentAt: string }[] = upcoming.length
			? await AppDataSource.query(
					`SELECT pc.participantId AS participantId, MAX(pc.sentAt) AS lastSentAt
					 FROM participant_communications pc
					 INNER JOIN message_templates mt ON mt.id = pc.templateId
					 WHERE pc.scope = 'community'
					   AND pc.communityId = ?
					   AND mt.type = 'BIRTHDAY_MESSAGE'
					   AND pc.sentAt >= datetime('now', ?)
					 GROUP BY pc.participantId`,
					[communityId, `-${windowDays} days`],
				)
			: [];
		const lastGreetingByParticipant = new Map(
			greetingRows.map((r) => [r.participantId, parseSqliteDate(r.lastSentAt)]),
		);

		const nowMs = Date.now();
		const rows = await Promise.all(
			upcoming.map(async ({ member, birthday, daysUntil }) => {
				const profile = resolveMemberProfile(member);
				// Una felicitación cuenta como "ya enviada" si salió después de que
				// este miembro entrara en la ventana — es decir, hace menos de
				// (windowDays - daysUntil) días. Así una felicitación anticipada de
				// esta ronda cuenta, y la del año pasado no. Comparar contra "este
				// año calendario" fallaría con los cumpleaños de principios de enero.
				const lastGreeting = lastGreetingByParticipant.get(member.participantId);
				const alreadyGreeted =
					lastGreeting != null &&
					nowMs - lastGreeting.getTime() <= (windowDays - daysUntil!) * 86_400_000;

				return {
					memberId: member.id,
					participantId: member.participantId,
					fullName: profile.fullName,
					email: profile.email,
					cellPhone: profile.cellPhone,
					photoUrl: await s3Service.presignPrivateUrl(member.photoUrl),
					state: member.state,
					birthdayMonthDay: birthday.monthDay,
					birthdayYear: isPrivileged ? birthday.year : null,
					turningAge: isPrivileged ? turningAge(birthday, today) : null,
					daysUntil: daysUntil!,
					alreadyGreeted,
				};
			}),
		);

		return rows.sort(
			(a, b) => a.daysUntil - b.daysUntil || a.fullName.localeCompare(b.fullName, 'es'),
		);
	}

	/**
	 * Sube o reemplaza la foto de rostro de un miembro. Espera un data-URI
	 * base64. Mismo flujo que la foto de reunión: en modo S3 procesa la imagen
	 * (resize a 512px + webp) y la sube con key fija por miembro; en modo base64
	 * persiste el data-URI ya validado en la frontera.
	 *
	 * La foto va al miembro, NUNCA al Participant: el modelo overlay no deja que
	 * una comunidad escriba en la identidad global.
	 */
	async setMemberPhoto(communityId: string, memberId: string, photoData: string) {
		const member = await this.memberRepo.findOne({
			where: { id: memberId, communityId },
			relations: ['participant'],
		});
		if (!member) {
			throw new Error('Member not found in this community');
		}

		let url: string;
		let s3Key: string | null = null;

		if (avatarStorageService.isS3Storage()) {
			const { buffer, contentType } = imageService.base64ToBuffer(photoData);
			const processed = await imageService.processAvatar(buffer, contentType);
			const result = await s3Service.uploadCommunityMemberPhoto(
				memberId,
				processed.buffer,
				processed.contentType,
			);
			url = result.url;
			s3Key = result.key;
		} else {
			url = photoData;
		}

		await this.memberRepo.update(memberId, { photoUrl: url, photoS3Key: s3Key });
		invalidateFaceGallery(communityId);
		return this.findMemberWithBirthday(memberId);
	}

	/**
	 * Elimina la foto de un miembro (objeto en S3 si aplica + columnas). No falla
	 * si el objeto ya no está en S3 — el objetivo es que la referencia desaparezca
	 * de la base pase lo que pase.
	 */
	async deleteMemberPhoto(communityId: string, memberId: string) {
		const member = await this.memberRepo.findOne({ where: { id: memberId, communityId } });
		if (!member) {
			throw new Error('Member not found in this community');
		}

		if (member.photoS3Key && avatarStorageService.isS3Storage()) {
			try {
				await s3Service.deleteCommunityMemberPhoto(memberId);
			} catch (err) {
				console.warn(`[communityService] S3 delete failed for member photo ${memberId}:`, err);
			}
		}

		await this.memberRepo.update(memberId, { photoUrl: null, photoS3Key: null });
		invalidateFaceGallery(communityId);
		return this.findMemberWithBirthday(memberId);
	}

	/**
	 * Detecta si el cellPhone dado colisiona con OTRO miembro de la misma
	 * comunidad. El cellPhone "efectivo" puede vivir en overlay (community_member.cellPhone)
	 * o en participant.cellPhone — chequea ambos. Compara por últimos 10 dígitos
	 * (ignora formato/espacios/prefijo +52). Pensado para llamarse antes de crear
	 * o actualizar miembros. Devuelve el primer miembro colisionando o null.
	 */
	private async findPhoneCollision(
		communityId: string,
		cellPhone: string | null | undefined,
		excludeMemberId?: string,
	): Promise<CommunityMember | null> {
		const key = phoneKey(cellPhone);
		if (!key) return null;

		// Trae los miembros de la comunidad con su participant para evaluar overlay+participant.
		const qb = this.memberRepo
			.createQueryBuilder('cm')
			.leftJoinAndSelect('cm.participant', 'p')
			.where('cm.communityId = :cid', { cid: communityId });
		if (excludeMemberId) qb.andWhere('cm.id != :mid', { mid: excludeMemberId });
		const members = await qb.getMany();

		for (const m of members) {
			if (phoneKey(m.cellPhone ?? m.participant?.cellPhone) === key) return m;
		}
		return null;
	}

	/**
	 * Diferencia el input del alta contra el Participant existente y devuelve
	 * el overlay per-community a persistir: solo los campos que difieren
	 * (regla del modelo overlay — el Participant global nunca se toca).
	 * Resuelve el bug donde "Juan" capturado por el bot quedaba sobrescrito
	 * por "Joseph" del Participant existente. Email se compara
	 * case-insensitive; teléfono crudo (la dedupe de candidatos ya matchea
	 * por sufijo — aquí solo se decide si preservar el formato tipeado).
	 */
	private buildMemberOverlay(
		input: { firstName: string; lastName: string; email: string; cellPhone: string },
		participant: Participant,
	): Partial<CommunityMember> {
		const overlay: Partial<CommunityMember> = {};
		if (input.firstName && input.firstName !== (participant.firstName || '')) {
			overlay.firstName = input.firstName;
		}
		if (input.lastName && input.lastName !== (participant.lastName || '')) {
			overlay.lastName = input.lastName;
		}
		if (
			input.email &&
			input.email.toLowerCase() !== (participant.email || '').toLowerCase()
		) {
			overlay.email = input.email;
		}
		if (input.cellPhone && input.cellPhone !== (participant.cellPhone || '')) {
			overlay.cellPhone = input.cellPhone;
		}
		return overlay;
	}

	/**
	 * Busca hasta `limit` (default 5) participants globales que matcheen por
	 * email (case-insensitive, gana) o por teléfono (sufijo últimos 10 dígitos,
	 * mismo criterio que findPhoneCollision). Para el flujo de confirmación del
	 * alta manual — a diferencia de `findParticipantByEmailOrPhone` (bulk):
	 *
	 *   - Usa `getMany()` + `take()`: con teléfonos compartidos en familias hay
	 *     VARIAS personas y el admin debe elegir; `getOne()` haría un LIMIT 1
	 *     silencioso con fila arbitraria.
	 *   - Excluye `dataDeletedAt IS NOT NULL`: quien ejerció su derecho de
	 *     borrado no se ofrece como candidato (su nombre quedó "(eliminado)").
	 *   - En la rama de email, excluye los placeholders `@placeholder.local`
	 *     que genera bulk (no son correños reales; el match real por teléfono
	 *     sí los encuentra — es el dedupe del bulk).
	 *   - `orderBy registrationDate ASC` (el @CreateDateColumn de Participant
	 *     se mapea a esa columna física, no a `createdAt`) para que la lista
	 *     sea determinista.
	 */
	private async findLinkCandidates(
		email?: string | null,
		phone?: string | null,
		limit = 5,
	): Promise<Array<{ participant: Participant; matchedBy: 'email' | 'phone' }>> {
		const results: Array<{ participant: Participant; matchedBy: 'email' | 'phone' }> = [];
		const seen = new Set<string>();

		const normalizedEmail = email?.toLowerCase().trim() || null;
		if (normalizedEmail) {
			const byEmail = await this.participantRepo
				.createQueryBuilder('participant')
				.where('LOWER(participant.email) = :email', { email: normalizedEmail })
				.andWhere('participant.dataDeletedAt IS NULL')
				.andWhere("participant.email NOT LIKE '%@placeholder.local'")
				.orderBy('participant.registrationDate', 'ASC')
				.take(limit)
				.getMany();
			for (const p of byEmail) {
				results.push({ participant: p, matchedBy: 'email' });
				seen.add(p.id);
			}
		}

		// /\D/g — same digit-only normalization as the phone pipeline upstream.
		// Dots in the input ("55.1234.5678") still match a stored "55 1234 5678"
		// (the old class-based strip kept them and the suffix never matched),
		// and LIKE wildcards (% _) can't survive into the suffix query, so a
		// probe like "%%%%%%%%%%" can't enumerate every participant with a phone.
		const normalizedPhone = phone?.replace(/\D/g, '') || null;
		if (normalizedPhone && normalizedPhone.length >= 7) {
			const suffix = normalizedPhone.slice(-10);
			const byPhone = await this.participantRepo
				.createQueryBuilder('participant')
				.where(
					"REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(participant.cellPhone, ' ', ''), '(', ''), ')', ''), '-', ''), '+', '') LIKE :phone",
					{ phone: `%${suffix}` },
				)
				.andWhere('participant.dataDeletedAt IS NULL')
				.orderBy('participant.registrationDate', 'ASC')
				.take(limit)
				.getMany();
			for (const p of byPhone) {
				if (!seen.has(p.id)) {
					results.push({ participant: p, matchedBy: 'phone' });
					seen.add(p.id);
				}
			}
		}

		return results.slice(0, limit);
	}

	/**
	 * Who is already a member and which phones are taken, loaded once (instead of
	 * findPhoneCollision's scan per row) and with only the columns needed: the
	 * effective phone is overlay ?? participant, as in trg_cm_phone_uniq_insert.
	 */
	private async loadMemberPhoneIndex(communityId: string): Promise<{
		memberParticipantIds: Set<string>;
		memberNameByPhone: Map<string, string>;
	}> {
		const members = await this.memberRepo
			.createQueryBuilder('cm')
			.leftJoin('cm.participant', 'p')
			.select([
				'cm.id',
				'cm.participantId',
				'cm.cellPhone',
				'cm.firstName',
				'cm.lastName',
				'p.id',
				'p.cellPhone',
				'p.firstName',
				'p.lastName',
			])
			.where('cm.communityId = :cid', { cid: communityId })
			.getMany();

		const memberNameByPhone = new Map<string, string>();
		for (const m of members) {
			const key = phoneKey(m.cellPhone ?? m.participant?.cellPhone);
			if (key && !memberNameByPhone.has(key)) {
				memberNameByPhone.set(key, resolveMemberProfile(m).fullName);
			}
		}
		return { memberParticipantIds: new Set(members.map((m) => m.participantId)), memberNameByPhone };
	}

	/**
	 * Contexto de matching de una comunidad, cargado UNA vez para evaluar el
	 * decision tree del alta manual sin repetir el scan O(n) de
	 * findPhoneCollision por candidato.
	 */
	private async loadMemberMatchContext(communityId: string): Promise<{
		/** ParticipantIds que ya son miembros de esta comunidad. */
		memberParticipantIds: Set<string>;
		/** Miembros por participantId (para resolver nombres con overlay). */
		membersByParticipantId: Map<string, CommunityMember>;
		/** True si el teléfono dado colisiona (últimos 10 dígitos) con el teléfono efectivo de cualquier miembro. */
		collides: (phone: string | null | undefined) => boolean;
	}> {
		const members = await this.memberRepo
			.createQueryBuilder('cm')
			.leftJoinAndSelect('cm.participant', 'p')
			.where('cm.communityId = :cid', { cid: communityId })
			.getMany();

		const memberParticipantIds = new Set(members.map((m) => m.participantId));
		const membersByParticipantId = new Map(members.map((m) => [m.participantId, m]));

		const effectiveLast10 = members
			.map((m) => (m.cellPhone ?? m.participant?.cellPhone ?? '').replace(/\D/g, '').slice(-10))
			.filter((digits) => digits.length >= 7);

		const collides = (phone: string | null | undefined): boolean => {
			const last10 = (phone || '').replace(/\D/g, '').slice(-10);
			if (last10.length < 7) return false;
			return effectiveLast10.some((digits) => digits === last10);
		};

		return { memberParticipantIds, membersByParticipantId, collides };
	}

	async addMember(
		communityId: string,
		participantId: string,
		state: MemberState = 'active_member',
		opts: { sourceRetreatId?: string | null } = {},
	) {
		const existing = await this.memberRepo.findOne({
			where: { communityId, participantId },
		});

		if (existing) return existing;

		// Auto-link a User existente si el participant todavía no tiene userId
		// y existe un User con el mismo email (G1 del membership journey).
		await this.linkParticipantToExistingUser(participantId).catch((err) => {
			console.error('[communityService] linkParticipantToExistingUser failed:', err);
		});

		const member = this.memberRepo.create({
			communityId,
			participantId,
			state,
			sourceRetreatId: opts.sourceRetreatId ?? null,
		});

		return this.memberRepo.save(member);
	}

	/**
	 * Vincula un Participant a un User existente si comparte el email.
	 * Se llama desde los flujos donde un admin crea un Member sin que el solicitante
	 * tenga cuenta. Si el user existe, el Member queda automáticamente conectado.
	 * Si el user no existe aún, el flujo se complementa en `authController.register`
	 * (busca Participants por email al crearse el user — bidireccional).
	 */
	async linkParticipantToExistingUser(participantId: string): Promise<void> {
		const participant = await this.participantRepo.findOne({ where: { id: participantId } });
		if (!participant?.email || participant.userId) return;

		const userRepo = AppDataSource.getRepository(User);
		const user = await userRepo
			.createQueryBuilder('user')
			.where('LOWER(user.email) = :email', { email: participant.email.toLowerCase().trim() })
			.getOne();
		if (!user) return;

		await this.participantRepo.update(participant.id, { userId: user.id });
	}

	/**
	 * Alta manual de miembro con reconocimiento de persona existente (dos fases):
	 *
	 *  - Fase 1 (sin flags): busca candidatos por email/teléfono. Si la persona
	 *    ya es miembro → MemberCreateConflictError ALREADY_MEMBER; si hay
	 *    candidatos linkeables → EXISTING_PARTICIPANT_FOUND (el admin confirma
	 *    en el modal). Si no hay match, crea Participant nuevo (flujo histórico).
	 *  - Fase 2a (`linkParticipantId`): vincula ese Participant (revalidado
	 *    server-side) sin duplicar identidad; los datos que difieren quedan
	 *    como overlay per-community.
	 *  - Fase 2b (`forceNewParticipant`): el admin confirmó "es otra persona" —
	 *    salta el lookup y crea Participant nuevo.
	 */
	async createCommunityMember(
		communityId: string,
		participantData: {
			firstName: string;
			lastName: string;
			email: string;
			cellPhone: string;
			// Fecha de ingreso opcional. Si no se provee, joinedAt cae al default
			// (@CreateDateColumn = ahora). Útil para dar de alta a alguien que en
			// realidad se unió antes, y que su tasa de asistencia cuente las
			// reuniones correctas.
			joinedAt?: string | Date;
			// Cumpleaños ('YYYY-MM-DD' o 'MM-DD'). Se guarda en el miembro, no en
			// el Participant: en contexto comunidad la identidad global no se toca.
			birthDate?: string;
			// Fase 2a: vincular este Participant existente (participantId tal
			// como llegó en el 409 EXISTING_PARTICIPANT_FOUND).
			linkParticipantId?: string;
			// Fase 2b: crear Participant nuevo aunque haya candidatos.
			forceNewParticipant?: boolean;
		},
		state: MemberState = 'active_member',
	): Promise<
		| (CommunityMember & {
				linked?: true;
				matchedBy?: 'email' | 'phone';
				changedFields?: string[];
		  })
		| null
	> {
		const { joinedAt, birthDate, linkParticipantId, forceNewParticipant, ...participantFields } =
			participantData;

		// Fase 2a: el admin confirmó el vínculo.
		if (linkParticipantId) {
			return this.linkExistingParticipantAsMember(
				communityId,
				participantFields,
				linkParticipantId,
				{ joinedAt, birthDate },
				state,
			);
		}

		// Fase 1: reconocimiento de persona existente (salteable con
		// forceNewParticipant cuando el admin dijo "es otra persona").
		if (!forceNewParticipant) {
			await this.checkExistingParticipantsForLink(communityId, participantFields);
		}

		// Bloquea tel duplicado en la misma comunidad. Si llaman desde bulkAddMembers,
		// ahí también verifico para devolver mejor mensaje, pero aquí es safety net
		// adicional (otras rutas como POST /communities/:id/members/create lo cruzan).
		if (participantFields.cellPhone) {
			const collision = await this.findPhoneCollision(communityId, participantFields.cellPhone);
			if (collision) {
				throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
			}
		}

		// forceNewParticipant salta el lookup de candidatos, pero el email global
		// con retreatId NULL sigue siendo único por diseño. El índice parcial
		// UQ_participants_email_retreat NO protege este caso: en SQLite los NULL
		// son únicos entre sí, así que dos participants con el mismo email y
		// retreatId NULL no violan el índice — sin este check el "es otra persona"
		// crearía un duplicado silencioso de identidad global.
		if (forceNewParticipant && participantFields.email) {
			const dup = await this.participantRepo
				.createQueryBuilder('participant')
				.where('LOWER(participant.email) = LOWER(:email)', {
					email: participantFields.email,
				})
				.andWhere('participant.retreatId IS NULL')
				.andWhere('participant.dataDeletedAt IS NULL')
				.getOne();
			if (dup) {
				throw new Error('EMAIL_DUPLICATE_IN_PARTICIPANTS');
			}
		}

		// 1. Create participant with retreatId: null and minimal required fields
		const participant = this.participantRepo.create({
			...participantFields,
			email: participantFields.email.toLowerCase().trim(),
			retreatId: null,
			type: 'walker', // Default type for community members
			id_on_retreat: 0, // Required field, set to 0 for community members
			// Centinela de "sin fecha": la columna es NOT NULL y este flujo no
			// pregunta el cumpleaños. Escribir `new Date()` daba un cumpleaños
			// igual al día del alta, indistinguible de uno real.
			birthDate: new Date(BIRTH_DATE_SENTINEL),
			maritalStatus: 'O', // Default marital status (Other)
			street: 'N/A',
			houseNumber: 'N/A',
			postalCode: '00000',
			neighborhood: 'N/A',
			city: 'N/A',
			state: 'N/A',
			country: 'N/A',
			occupation: 'N/A',
			snores: false,
			hasMedication: false,
			hasDietaryRestrictions: false,
			sacraments: ['none'],
			emergencyContact1Name: 'N/A',
			emergencyContact1Relation: 'N/A',
			emergencyContact1CellPhone: participantFields.cellPhone,
		});

		let savedParticipant: Participant;
		try {
			savedParticipant = await this.participantRepo.save(participant);
		} catch (err: any) {
			// Defense in depth para races: si OTRO insert mete el mismo
			// (LOWER(email), retreatId) NO-NULL entre el lookup y este save, el
			// índice parcial único dispara. El caso retreatId NULL (miembro de
			// otra comunidad creado por modal) no llega aquí: los NULL no
			// chocan en índices únicos de SQLite — lo bloquea el check de
			// aplicación de forceNewParticipant, más arriba.
			if (
				typeof err?.message === 'string' &&
				err.message.toUpperCase().includes('UNIQUE')
			) {
				throw new Error('EMAIL_DUPLICATE_IN_PARTICIPANTS');
			}
			throw err;
		}

		// G1: vincular a User existente si comparte email
		await this.linkParticipantToExistingUser(savedParticipant.id).catch((err) => {
			console.error('[communityService] linkParticipantToExistingUser failed:', err);
		});

		// 2. Add to community
		const member = this.memberRepo.create({
			communityId,
			participantId: savedParticipant.id,
			state,
		});

		let savedMember: CommunityMember;
		try {
			savedMember = await this.memberRepo.save(member);
		} catch (err: any) {
			// Defense in depth para la ventana check→INSERT: si el teléfono del
			// participant nuevo colisiona con otro miembro que entró entre el
			// findPhoneCollision de arriba y este save, el trigger
			// trg_cm_phone_uniq_insert hace RAISE ABORT. Sin este catch el error
			// crudo del trigger escalaba como 500 en vez del 409 legible (mismo
			// patrón que el link de la fase 2a).
			if (
				typeof err?.message === 'string' &&
				err.message.includes('PHONE_DUPLICATE_IN_COMMUNITY')
			) {
				throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
			}
			throw err;
		}

		// joinedAt/birthDate post-creación (mismo criterio en el flujo de link).
		await this.applyMemberDates(savedMember.id, { joinedAt, birthDate });

		// 3. Return member with participant data
		return this.memberRepo.findOne({
			where: { id: savedMember.id },
			relations: ['participant'],
		});
	}

	/**
	 * joinedAt/birthDate post-creación de un member. joinedAt es
	 * @CreateDateColumn (se autofija al insertar): para respetar una fecha
	 * custom hay que sobreescribirla con un UPDATE. El cumpleaños se ignora en
	 * silencio si no es una fecha real — es un campo opcional de un alta que ya
	 * se completó; tumbarla entera por una fecha mal tecleada sería peor.
	 */
	private async applyMemberDates(
		memberId: string,
		dates: { joinedAt?: string | Date; birthDate?: string },
	): Promise<void> {
		if (dates.joinedAt) {
			const parsed = new Date(dates.joinedAt);
			if (!Number.isNaN(parsed.getTime())) {
				await this.memberRepo.update(memberId, { joinedAt: parsed });
			}
		}
		if (dates.birthDate) {
			const normalized = normalizeBirthdayValue(dates.birthDate);
			if (normalized) {
				await this.memberRepo.update(memberId, { birthDate: normalized });
			}
		}
	}

	/**
	 * Fase 1 del reconocimiento: si la persona ya existe en el sistema, detiene
	 * el alta con un conflicto para que el admin confirme en el modal. Orden de
	 * checks intencional:
	 *   1. "ya es miembro" — el pariente miembro también es candidato por
	 *      teléfono y debe ganar el mensaje informativo;
	 *   2. colisión del teléfono del input con un miembro NO candidato
	 *      (p.ej. colisión vía overlay);
	 *   3. recién ahí, la lista de linkeables.
	 * Los candidatos cuyo teléfono propio colisiona con otro miembro se
	 * excluyen: el trigger trg_cm_phone_uniq_insert abortaría el INSERT del
	 * vínculo con ese teléfono efectivo.
	 */
	private async checkExistingParticipantsForLink(
		communityId: string,
		input: { firstName: string; lastName: string; email: string; cellPhone: string },
	): Promise<void> {
		const email = input.email?.trim() || null;
		const candidates = await this.findLinkCandidates(email, input.cellPhone);
		if (candidates.length === 0) return;

		const ctx = await this.loadMemberMatchContext(communityId);

		const memberCandidate = candidates.find((c) =>
			ctx.memberParticipantIds.has(c.participant.id),
		);
		if (memberCandidate) {
			const member = ctx.membersByParticipantId.get(memberCandidate.participant.id)!;
			const profile = resolveMemberProfile(member);
			throw new MemberCreateConflictError(
				'ALREADY_MEMBER',
				{
					member: {
						memberId: member.id,
						firstName: profile.firstName,
						lastName: profile.lastName,
					},
				},
				'Esa persona ya es miembro de esta comunidad.',
			);
		}

		if (ctx.collides(input.cellPhone)) {
			throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
		}

		const linkable = candidates.filter((c) => !ctx.collides(c.participant.cellPhone));
		if (linkable.length > 0) {
			throw new MemberCreateConflictError(
				'EXISTING_PARTICIPANT_FOUND',
				{
					candidates: linkable.map((c) => ({
						participantId: c.participant.id,
						firstName: c.participant.firstName,
						lastName: c.participant.lastName,
						matchedBy: c.matchedBy,
					})),
				},
				'Ya existe una persona registrada con ese correo o teléfono.',
			);
		}

		// Quedaron solo candidatos con teléfono colisionante: el conflicto
		// real es el teléfono, no la identidad.
		if (candidates.some((c) => ctx.collides(c.participant.cellPhone))) {
			throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
		}
	}

	/**
	 * Fase 2a: el admin confirmó vincular un Participant existente. Revalida
	 * server-side que el id siga en la lista de candidatos (los datos pueden
	 * haber cambiado entre fases), re-chequea colisiones y ejecuta el vínculo:
	 * addMember + joinedAt/birthDate. NUNCA escribe en participants.* (regla de
	 * oro del modelo overlay). El form solo disparó el lookup: la ficha
	 * existente manda en identidad (sin overlay), o el nombre/correo tecleado
	 * —a veces inventado— taparía el real y rerutearía notificaciones.
	 */
	private async linkExistingParticipantAsMember(
		communityId: string,
		input: { firstName: string; lastName: string; email: string; cellPhone: string },
		linkParticipantId: string,
		extras: { joinedAt?: string | Date; birthDate?: string },
		state: MemberState,
	): Promise<CommunityMember & { linked: true; matchedBy: 'email' | 'phone'; changedFields: string[] }> {
		const candidates = await this.findLinkCandidates(input.email, input.cellPhone);
		const ctx = await this.loadMemberMatchContext(communityId);

		// El target se volvió miembro entre fases → informativo.
		if (ctx.memberParticipantIds.has(linkParticipantId)) {
			const member = ctx.membersByParticipantId.get(linkParticipantId)!;
			const profile = resolveMemberProfile(member);
			throw new MemberCreateConflictError(
				'ALREADY_MEMBER',
				{
					member: {
						memberId: member.id,
						firstName: profile.firstName,
						lastName: profile.lastName,
					},
				},
				'Esa persona ya es miembro de esta comunidad.',
			);
		}

		const target = candidates.find((c) => c.participant.id === linkParticipantId);
		if (!target) {
			throw new MemberCreateConflictError(
				'LINK_TARGET_MISMATCH',
				{},
				'Los datos ya no coinciden con esa persona; verifica de nuevo.',
			);
		}

		// Colisión del teléfono del input (efectivo post-overlay) o del propio
		// participant (evaluado por el trigger en el INSERT, antes del overlay)
		// con OTRO miembro. El target ya se verificó que no es miembro.
		if (ctx.collides(input.cellPhone) || ctx.collides(target.participant.cellPhone)) {
			throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
		}

		let member: CommunityMember;
		try {
			member = await this.addMember(communityId, linkParticipantId, state);
		} catch (err: any) {
			// Defense in depth: trg_cm_phone_uniq_insert cubre la ventana entre
			// el check de arriba y este INSERT.
			if (
				typeof err?.message === 'string' &&
				err.message.includes('PHONE_DUPLICATE_IN_COMMUNITY')
			) {
				throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
			}
			throw err;
		}

		// Sin overlay de identidad: el admin confirmó que ES la persona de la
		// ficha, así que la ficha manda (nombre, correo y teléfono del
		// Participant). `buildMemberOverlay` queda para el bulk, donde el input
		// del bot trae datos frescos que sí valen la pena preservar.
		await this.applyMemberDates(member.id, extras);

		const loaded = await this.findMemberWithBirthday(member.id);
		return {
			...(loaded as CommunityMember),
			linked: true,
			matchedBy: target.matchedBy,
			changedFields: [],
		};
	}

	/**
	 * Adds the selected retreat participants as members. Every row ends up either
	 * imported or skipped with a reason; none aborts the batch. Before this, the
	 * first phone collision (two relatives sharing a phone) turned the whole
	 * import into a 500 after the earlier rows were already saved.
	 *
	 * SECURITY: only people on this retreat's roster come in. The ids arrive from
	 * the client, and this endpoint, not the dialog, is the boundary.
	 */
	async importFromRetreat(
		communityId: string,
		retreatId: string,
		participantIds: string[],
	): Promise<{ imported: CommunityMember[]; skipped: ImportMembersSkip[] }> {
		const imported: CommunityMember[] = [];
		const skipped: ImportMembersSkip[] = [];
		// A repeated id (double submit) would be reported as imported twice.
		const ids = [...new Set(participantIds)];

		const rosterParticipants =
			ids.length > 0
				? await this.participantRepo
						.createQueryBuilder('participant')
						.innerJoin(
							RetreatParticipant,
							'rp',
							'rp.participantId = participant.id AND rp.retreatId = :retreatId',
							{ retreatId },
						)
						.where('participant.id IN (:...ids)', { ids })
						.andWhere('participant.dataDeletedAt IS NULL')
						.getMany()
				: [];
		const roster = new Map(rosterParticipants.map((p) => [p.id, p]));
		const { memberParticipantIds, memberNameByPhone } =
			ids.length > 0
				? await this.loadMemberPhoneIndex(communityId)
				: { memberParticipantIds: new Set<string>(), memberNameByPhone: new Map<string, string>() };

		for (const participantId of ids) {
			const participant = roster.get(participantId);
			if (!participant) {
				// No name: it would tell a community admin who is behind an id they
				// have no business holding.
				skipped.push({ participantId, name: '', reason: 'not_in_retreat' });
				continue;
			}

			const name = `${participant.firstName ?? ''} ${participant.lastName ?? ''}`.trim();
			const key = phoneKey(participant.cellPhone);
			try {
				if (memberParticipantIds.has(participantId)) {
					const existing = await this.memberRepo.findOne({ where: { communityId, participantId } });
					if (existing) {
						imported.push(existing);
						continue;
					}
				}

				const conflictWith = key ? memberNameByPhone.get(key) : undefined;
				if (conflictWith) {
					skipped.push({ participantId, name, reason: 'phone_duplicate_in_community', conflictWith });
					continue;
				}

				imported.push(
					(await this.addMember(communityId, participantId, 'active_member', {
						sourceRetreatId: retreatId,
					})) as CommunityMember,
				);
				// Later rows of this same batch collide with whoever just came in.
				memberParticipantIds.add(participantId);
				if (key) memberNameByPhone.set(key, name);
			} catch (err: any) {
				// The trigger still guards the window between the check above and the INSERT.
				if (
					typeof err?.message === 'string' &&
					err.message.includes('PHONE_DUPLICATE_IN_COMMUNITY')
				) {
					skipped.push({ participantId, name, reason: 'phone_duplicate_in_community' });
					continue;
				}
				console.error(`[communityService] importFromRetreat failed for ${participantId}:`, err);
				skipped.push({ participantId, name, reason: 'error' });
			}
		}
		return { imported, skipped };
	}

	async getPotentialMembers(communityId: string, retreatId: string) {
		// Who is already a member, and which phones are taken: one phone per
		// community, so the dialog shows up front who the import would refuse.
		const { memberParticipantIds: existingParticipantIds, memberNameByPhone } =
			await this.loadMemberPhoneIndex(communityId);

		// The roster comes from retreat_participants, like the retreat's own lists:
		// participants.retreatId is only the primary retreat, so it missed whoever
		// later joined another one and brought no `type` or `isCancelled`, which the
		// import dialog needs to filter by type and leave cancelled people out.
		const rosterRows = await AppDataSource.getRepository(RetreatParticipant).find({
			where: { retreatId },
			select: ['participantId', 'type', 'isCancelled'],
		});
		const rosterByParticipantId = new Map(
			rosterRows.filter((r) => r.participantId).map((r) => [r.participantId as string, r]),
		);
		if (rosterByParticipantId.size === 0) return [];

		// Excluir los que ejercieron su derecho de borrado de datos (dataDeletedAt):
		// su nombre quedó anonimizado a "(eliminado)" y no deben ofrecerse como
		// candidatos a agregar.
		const retreatParticipants = await this.participantRepo
			.createQueryBuilder('participant')
			.where('participant.id IN (:...ids)', { ids: [...rosterByParticipantId.keys()] })
			.andWhere('participant.dataDeletedAt IS NULL')
			.getMany();

		// Filter out participants who are already in the community and add a flag
		return retreatParticipants.map((p) => {
			const roster = rosterByParticipantId.get(p.id)!;
			const alreadyMember = existingParticipantIds.has(p.id);
			const key = alreadyMember ? null : phoneKey(p.cellPhone);
			return {
				...p,
				type: roster.type ?? undefined,
				isCancelled: roster.isCancelled,
				alreadyMember,
				phoneConflictWith: (key && memberNameByPhone.get(key)) || undefined,
			};
		});
	}

	/**
	 * SECURITY (cross-tenant IDOR, ver docs/security/notify-cross-tenant-idor-2026-05-15.md
	 * §TODO de seguimiento): la ruta valida con `requireCommunityAccess('id')`
	 * que el caller sea admin de `:id`, pero antes de este fix el service
	 * operaba solo sobre `memberId` — un admin de la comunidad A podía
	 * cambiar el estado de un miembro de la comunidad B con solo conocer su
	 * id. `communityId` aquí re-valida que el miembro pertenezca a la
	 * comunidad que el caller sí administra.
	 */
	async updateMemberState(
		communityId: string,
		memberId: string,
		state: MemberState,
		actorUserId?: string,
	) {
		const existing = await this.memberRepo.findOne({ where: { id: memberId, communityId } });
		if (!existing) throw new Error('Member not found in this community');

		const previousState = existing.state;
		// G5: capturar auditoría — quién y cuándo cambió, y desde qué estado
		await this.memberRepo.update(memberId, {
			state,
			previousState,
			verifiedBy: actorUserId || null,
			verifiedAt: new Date(),
		});

		const updated = await this.memberRepo.findOne({
			where: { id: memberId },
			relations: ['participant', 'community'],
		});

		// G2: notificar al solicitante si la transición es desde pending_verification
		if (previousState === 'pending_verification' && state !== 'pending_verification' && updated) {
			this.notifyMemberStateChange(updated, previousState, state).catch((err) => {
				console.error('[communityService] notifyMemberStateChange failed:', err);
			});
		}

		return updated;
	}

	/** SECURITY (cross-tenant IDOR): ver docstring de `updateMemberState`. */
	async removeMember(communityId: string, memberId: string) {
		const existing = await this.memberRepo.findOne({ where: { id: memberId, communityId } });
		if (!existing) throw new Error('Member not found in this community');
		await this.memberRepo.delete(memberId);
	}

	/** SECURITY (cross-tenant IDOR): ver docstring de `updateMemberState`. */
	async updateMemberNotes(communityId: string, memberId: string, notes: string | null) {
		const existing = await this.memberRepo.findOne({ where: { id: memberId, communityId } });
		if (!existing) throw new Error('Member not found in this community');
		await this.memberRepo.update(memberId, { notes });
		return this.memberRepo.findOne({
			where: { id: memberId },
			relations: ['participant', 'community'],
		});
	}

	/**
	 * Actualiza el "overlay" de perfil de un miembro de comunidad: nombre,
	 * apellido, email y teléfono per-community. **NO toca el Participant
	 * global** — los cambios viven solo en `community_member.*`. Caso de uso
	 * típico: corregir datos de miembros creados por el bot/import en bulk;
	 * permitir alias/nicknames por comunidad.
	 *
	 * Resolución de lectura: `resolveMemberProfile(member)` en `@repo/utils`
	 * devuelve `member.X ?? participant.X` para mantener retro-compat.
	 *
	 * SECURITY:
	 *  - El caller (controller) DEBE validar via `requireCommunityAccess` que
	 *    el user es admin de `communityId`.
	 *  - Este método valida que el `memberId` pertenezca a `communityId`
	 *    (evita cross-tenant edit).
	 *  - **No hay riesgo de account takeover**: cambiar el overlay email NO
	 *    afecta `participants.email`, así que no participa en el auto-link
	 *    via `authService.linkParticipantToExistingUser`. Por eso ya no
	 *    necesitamos el guard `EMAIL_LOCKED_USER_LINKED` que existía cuando
	 *    el endpoint editaba `participants` directamente.
	 *  - **Duplicate prevention (scoped a la comunidad)**: rechaza si otro
	 *    miembro de **la misma comunidad** ya usa ese email (overlay o
	 *    participant). Email duplicado en otras comunidades es OK — el
	 *    overlay es per-community.
	 *
	 * Empty-string semantics: `''` en cualquier campo se interpreta como
	 * "limpiar overlay" y se persiste como `null`, no como string vacío.
	 * Así el helper de fallback puede volver a leer el participant.
	 */
	async updateMemberProfile(
		communityId: string,
		memberId: string,
		profile: {
			firstName?: string;
			lastName?: string;
			email?: string;
			cellPhone?: string;
			birthDate?: string;
			joinedAt?: string | Date;
		},
	) {
		const member = await this.memberRepo.findOne({
			where: { id: memberId, communityId },
			relations: ['participant'],
		});
		if (!member) {
			throw new Error('Member not found in this community');
		}

		// Build overlay updates. Empty-string → null (limpia overlay).
		const overlayUpdates: Partial<CommunityMember> = {};

		if (typeof profile.firstName === 'string') {
			const trimmed = profile.firstName.trim();
			if (!trimmed) throw new Error('firstName cannot be empty');
			overlayUpdates.firstName = trimmed;
		}
		if (typeof profile.lastName === 'string') {
			const trimmed = profile.lastName.trim();
			overlayUpdates.lastName = trimmed === '' ? null : trimmed;
		}
		if (typeof profile.cellPhone === 'string') {
			const trimmed = profile.cellPhone.trim();
			// Bloquea tel duplicado en la misma comunidad (otro miembro distinto).
			// Solo valida si el tel cambió respecto al efectivo actual.
			if (trimmed.length > 0) {
				const currentPhone =
					(member.cellPhone ?? member.participant?.cellPhone ?? '').replace(/\D/g, '').slice(-10);
				const newPhoneLast10 = trimmed.replace(/\D/g, '').slice(-10);
				if (currentPhone !== newPhoneLast10) {
					const collision = await this.findPhoneCollision(communityId, trimmed, memberId);
					if (collision) {
						throw new Error('PHONE_DUPLICATE_IN_COMMUNITY');
					}
				}
			}
			overlayUpdates.cellPhone = trimmed === '' ? null : trimmed;
		}
		if (typeof profile.email === 'string') {
			const newEmail = profile.email.trim();
			if (newEmail.length > 0) {
				// Resolver el email actual efectivo (overlay o participant) para
				// saber si está cambiando.
				const currentEmail =
					(member.email ?? member.participant?.email ?? '').trim().toLowerCase();
				const changingEmail = newEmail.toLowerCase() !== currentEmail;

				if (changingEmail) {
					// Colisión: otro miembro de la MISMA comunidad ya usa este
					// email (overlay propio o participant heredado).
					const collision = await this.memberRepo
						.createQueryBuilder('cm')
						.leftJoin('cm.participant', 'p')
						.where('cm.communityId = :cid', { cid: communityId })
						.andWhere('cm.id != :mid', { mid: memberId })
						.andWhere(
							'(LOWER(cm.email) = :email OR (cm.email IS NULL AND LOWER(p.email) = :email))',
							{ email: newEmail.toLowerCase() },
						)
						.getOne();
					if (collision) {
						throw new Error('EMAIL_DUPLICATE_IN_COMMUNITY');
					}
				}
			}
			overlayUpdates.email = newEmail === '' ? null : newEmail;
		}

		// Cumpleaños. Se guarda como texto ('YYYY-MM-DD' o 'MM-DD'); el schema
		// Zod ya validó la forma, aquí se valida que la fecha exista de verdad
		// en el calendario. Empty string limpia el dato, como el resto.
		if (typeof profile.birthDate === 'string') {
			const trimmed = profile.birthDate.trim();
			if (trimmed === '') {
				overlayUpdates.birthDate = null;
			} else {
				const normalized = normalizeBirthdayValue(trimmed);
				if (!normalized) throw new Error('INVALID_BIRTH_DATE');
				overlayUpdates.birthDate = normalized;
			}
		}

		// Detectar si los valores ya estaban iguales al overlay actual —
		// evita audit log spurious de no-op (security review feedback).
		const changedFields: string[] = [];
		for (const [key, value] of Object.entries(overlayUpdates)) {
			if ((member as any)[key] !== value) {
				changedFields.push(key);
			}
		}

		// joinedAt: fecha de ingreso a la comunidad (no es overlay). Comparar por
		// timestamp — dos Date nunca son === por referencia. Solo persistir si el
		// día efectivo cambió.
		if (profile.joinedAt !== undefined && profile.joinedAt !== null) {
			const newJoined = new Date(profile.joinedAt);
			if (!Number.isNaN(newJoined.getTime())) {
				const currentMs = member.joinedAt ? new Date(member.joinedAt).getTime() : NaN;
				if (currentMs !== newJoined.getTime()) {
					overlayUpdates.joinedAt = newJoined;
					changedFields.push('joinedAt');
				}
			}
		}

		if (changedFields.length === 0) {
			return { member: await this.findMemberWithBirthday(memberId), changedFields };
		}

		try {
			await this.memberRepo.update(memberId, overlayUpdates);
		} catch (err: any) {
			// El partial unique index `uq_community_member_overlay_email`
			// puede dispararse en una race condition entre el check de
			// colisión (arriba) y este UPDATE. SQLite reporta SQLITE_CONSTRAINT
			// con código 19; el mensaje contiene "UNIQUE constraint failed".
			if (
				typeof err?.message === 'string' &&
				err.message.toUpperCase().includes('UNIQUE')
			) {
				throw new Error('EMAIL_DUPLICATE_IN_COMMUNITY');
			}
			throw err;
		}

		return { member: await this.findMemberWithBirthday(memberId), changedFields };
	}

	/**
	 * Recarga un miembro con los mismos campos derivados de cumpleaños que
	 * devuelve `getMembersForViewer`, para que el cliente pueda refrescar la fila
	 * tras guardar sin pedir la lista entera. No filtra el año: el único
	 * endpoint que llama aquí es owner-only.
	 */
	private async findMemberWithBirthday(memberId: string) {
		const member = await this.memberRepo.findOne({
			where: { id: memberId },
			relations: ['participant', 'community'],
		});
		if (!member) return member;
		const birthday = resolveMemberBirthday(member);
		return {
			...member,
			birthdayMonthDay: birthday.monthDay,
			birthdayYear: birthday.year,
			photoUrl: await s3Service.presignPrivateUrl(member.photoUrl),
			photoS3Key: undefined,
		} as typeof member & {
			birthdayMonthDay: string | null;
			birthdayYear: number | null;
		};
	}

	/** SECURITY (cross-tenant IDOR): ver docstring de `updateMemberState`. */
	async getMemberTimeline(communityId: string, memberId: string) {
		const member = await this.memberRepo.findOne({
			where: { id: memberId, communityId },
			relations: ['participant', 'community'],
		});

		if (!member) {
			throw new Error('Member not found');
		}

		// Get all attendance records for this member
		const attendances = await this.attendanceRepo.find({
			where: { memberId },
			relations: ['meeting'],
			order: { recordedAt: 'DESC' },
		});

		// Get all meetings for this community to build timeline. Excluir canceladas:
		// no deben aparecer en el timeline del miembro como reuniones que faltaron.
		const meetingsRaw = await this.meetingRepo.find({
			where: { communityId: member.communityId },
			order: { startDate: 'DESC' },
		});
		const meetings = meetingsRaw.filter((m) => m.exceptionType !== 'cancelled');

		return {
			member,
			attendances,
			meetings,
		};
	}

	// --- Meeting Management ---

	async createMeeting(communityId: string, data: Partial<CommunityMeeting>) {
		const meeting = this.meetingRepo.create({
			...data,
			communityId,
			isRecurrenceTemplate: !!data.recurrenceFrequency, // Mark as template if recurring
		});
		const saved = await this.meetingRepo.save(meeting);

		// G3: notificar a miembros si NO es una plantilla de recurrencia.
		// Las plantillas son schedules abstractos; las instancias específicas son las que importan.
		// Fire-and-forget: errores no rompen la creación.
		// Feature flag (ver `isMeetingEmailNotificationsEnabled` arriba): apagado por
		// default. El coordinador puede notificar manualmente desde la UI.
		if (!saved.isRecurrenceTemplate && isMeetingEmailNotificationsEnabled()) {
			this.notifyMembersOfMeeting(saved.id).catch((err) => {
				console.error('[communityService] notifyMembersOfMeeting failed:', err);
			});
		}

		return saved;
	}

	async getMeetings(communityId: string) {
		// Excluir instancias canceladas del listado. exceptionType='cancelled' marca
		// ocurrencias que el coordinador anuló sin borrar (preserva attendance histórica).
		const meetingsRaw = await this.meetingRepo.find({
			where: { communityId },
			order: { startDate: 'DESC' },
		});
		const meetings = meetingsRaw.filter((m) => m.exceptionType !== 'cancelled');

		// Roster para conteo de asistencia: misma base que el endpoint público de
		// asistencia, que muestra el padrón completo (todos están invitados). El
		// conteo "X de Y asistieron" debe usar el mismo denominador que el roster
		// que ve el coordinador al pasar lista. Se excluyen los participantes con
		// datos borrados (dataDeletedAt) para que el denominador coincida con el
		// roster público, que también los excluye.
		const allMembers = (
			await this.memberRepo.find({
				where: { communityId },
				relations: ['participant'],
			})
		).filter((m) => !m.participant?.dataDeletedAt);

		// Add attendance counts to each meeting
		const meetingsWithCounts = await Promise.all(
			meetings.map(async (meeting) => {
				// Get members who joined before or on the meeting date
				const eligibleMembers = allMembers.filter((m) => m.joinedAt <= meeting.startDate);

				// Get attendance records for this meeting
				const attendances = await this.attendanceRepo.find({
					where: { meetingId: meeting.id },
				});

				const attendeeCount = attendances.filter((a) => a.attended === true).length;
				// Count members with attended:false records + members without any record
				const absentCount =
					attendances.filter((a) => a.attended === false).length +
					(eligibleMembers.length - attendances.length);

				return {
					...meeting,
					// La foto vive bajo un prefijo S3 privado: entregar URL presignada.
					photoUrl: await s3Service.presignPrivateUrl(meeting.photoUrl),
					attendeeCount,
					absentCount,
				};
			}),
		);

		return meetingsWithCounts;
	}

	async getMeetingById(id: string) {
		const meeting = await this.meetingRepo.findOne({ where: { id } });
		if (meeting) {
			meeting.photoUrl = await s3Service.presignPrivateUrl(meeting.photoUrl);
		}
		return meeting;
	}

	/**
	 * Sube/reemplaza la foto única de una reunión. Espera un data-URI base64
	 * (`photoData`). En modo S3 procesa la imagen (resize + webp) y la sube con
	 * key fija por meeting; en modo base64 persiste el data-URI ya validado.
	 * Same image flow as retreat memories (processPhoto), not the avatar one.
	 */
	async setMeetingPhoto(meetingId: string, photoData: string) {
		const meeting = await this.getMeetingById(meetingId);
		if (!meeting) {
			throw new Error('Meeting not found');
		}

		let url: string;
		let s3Key: string | null = null;

		if (avatarStorageService.isS3Storage()) {
			// processPhoto, not processAvatar: the avatar flow crops to a 512px
			// square, which cut the people at the edges out of group photos.
			const { buffer, contentType } = imageService.base64ToBuffer(photoData);
			const processed = await imageService.processPhoto(buffer, contentType);
			const result = await s3Service.uploadCommunityMeetingPhoto(
				meetingId,
				processed.buffer,
				processed.contentType,
			);
			url = result.url;
			s3Key = result.key;
		} else {
			// Modo base64: el formato/tamaño se validan en la frontera
			// (setCommunityMeetingPhotoSchema). Aquí solo persistimos el data-URI.
			url = photoData;
		}

		await this.meetingRepo.update(meetingId, { photoUrl: url, photoS3Key: s3Key });
		// Tags are boxes over the previous photo: they mean nothing on the new one (FR-29).
		await AppDataSource.getRepository(CommunityMeetingPhotoTag).delete({ meetingId });
		return this.getMeetingById(meetingId);
	}

	/**
	 * Elimina la foto de una reunión (objeto en S3 si aplica + columnas en DB).
	 * No falla si el objeto en S3 ya no existe.
	 */
	async deleteMeetingPhoto(meetingId: string) {
		const meeting = await this.getMeetingById(meetingId);
		if (!meeting) {
			throw new Error('Meeting not found');
		}

		if (meeting.photoS3Key && avatarStorageService.isS3Storage()) {
			try {
				await s3Service.deleteCommunityMeetingPhoto(meetingId);
			} catch (err) {
				console.warn(`[communityService] S3 delete failed for meeting photo ${meetingId}:`, err);
			}
		}

		await this.meetingRepo.update(meetingId, { photoUrl: null, photoS3Key: null });
		await AppDataSource.getRepository(CommunityMeetingPhotoTag).delete({ meetingId });
		return this.getMeetingById(meetingId);
	}

	/**
	 * Fondo personalizado del flyer de reunión (identidad visual de la comunidad).
	 * Reutiliza el storage de assets del flyer de retiro: objeto público bajo
	 * flyer-assets/ (S3) o data-URI inline en dev sin S3. Al reemplazar, el objeto
	 * anterior queda huérfano en el bucket — mismo trade-off que los assets del
	 * flyer de retiro: más barato que trackear s3Keys por un webp de ~100KB.
	 */
	async setFlyerBackground(communityId: string, imageDataUrl: string) {
		const community = await this.getCommunityById(communityId);
		if (!community) {
			throw new Error('Community not found');
		}

		const url = await storeFlyerAsset(imageDataUrl, 'bodyBackground');
		await this.communityRepo.update(communityId, { flyerBackgroundUrl: url });
		return this.getCommunityById(communityId);
	}

	/**
	 * Fija el fondo del flyer a una URL directa (un preset del catálogo que
	 * vive en public/ del web). No pasa por storeFlyerAsset: el archivo ya
	 * está versionado con el repo, no hay nada que subir.
	 */
	async setFlyerBackgroundUrl(communityId: string, url: string) {
		// No pre-read needed: SQLite's `changes` counts the rows the WHERE matched
		// (not the rows whose value actually differs), so an idempotent re-PUT still
		// reports affected=1 and only a missing community reports 0.
		const result = await this.communityRepo.update(communityId, { flyerBackgroundUrl: url });
		if (!result.affected) {
			throw new Error('Community not found');
		}
		return this.getCommunityById(communityId);
	}

	/**
	 * Opacidad del recuadro central (glass card) del flyer. Es parte de la misma
	 * identidad visual que el fondo: se resetea junto con él.
	 */
	async setFlyerCardOpacity(communityId: string, opacity: number) {
		const result = await this.communityRepo.update(communityId, { flyerCardOpacity: opacity });
		if (!result.affected) {
			throw new Error('Community not found');
		}
		return this.getCommunityById(communityId);
	}

	/**
	 * Diseño completo del flyer de reunión "Personalizado". Reemplaza la columna
	 * entera: el editor escribe el objeto completo, arrastrando lo que no edita.
	 * La validación de forma corre en el validateRequest de la ruta; acá solo se
	 * persiste.
	 */
	async setFlyerOptions(communityId: string, flyerOptions: MeetingFlyerOptions) {
		const result = await this.communityRepo.update(communityId, { flyerOptions });
		if (!result.affected) {
			throw new Error('Community not found');
		}
		return this.getCommunityById(communityId);
	}

	/**
	 * Devuelve la comunidad a "sin diseño personalizado". No toca el fondo ni la
	 * opacidad: esos mandan para los estilos Poster/WhatsApp, este diseño solo
	 * para el 4º estilo "Personalizado".
	 */
	async clearFlyerOptions(communityId: string) {
		const result = await this.communityRepo.update(communityId, { flyerOptions: null });
		if (!result.affected) {
			throw new Error('Community not found');
		}
		return this.getCommunityById(communityId);
	}

	/**
	 * Restaura el fondo por defecto de los flyers (columnas a NULL; el objeto de
	 * S3, si existía, no se toca — ver nota en setFlyerBackground). También
	 * resetea la opacidad del recuadro: "por defecto" es la identidad visual
	 * completa, no solo la imagen.
	 */
	async clearFlyerBackground(communityId: string) {
		const result = await this.communityRepo.update(communityId, {
			flyerBackgroundUrl: null,
			flyerCardOpacity: null,
		});
		if (!result.affected) {
			throw new Error('Community not found');
		}
		return this.getCommunityById(communityId);
	}

	/**
	 * Campos que se propagan a instancias materializadas cuando se edita el template
	 * con scope 'all' o 'all_future'. Excluye startDate/endDate/recurrence*: cambiar
	 * la hora de una instancia ya materializada requiere recálculo y rompería
	 * asistencias capturadas. Para cambiar el horario de la serie, el coordinador
	 * debe borrar las futuras y dejar que el cron las regenere con el nuevo schedule.
	 */
	private pickPropagableFields(data: Partial<CommunityMeeting>): Partial<CommunityMeeting> {
		const out: Partial<CommunityMeeting> = {};
		if (data.title !== undefined) out.title = data.title;
		if (data.description !== undefined) out.description = data.description;
		if (data.durationMinutes !== undefined) out.durationMinutes = data.durationMinutes;
		if (data.flyerTemplate !== undefined) out.flyerTemplate = data.flyerTemplate;
		if (data.isAnnouncement !== undefined) out.isAnnouncement = data.isAnnouncement;
		if (data.meetingType !== undefined) out.meetingType = data.meetingType;
		return out;
	}

	async updateMeeting(
		id: string,
		data: Partial<CommunityMeeting>,
		scope: 'this' | 'all' | 'all_future' = 'this',
	) {
		const meeting = await this.getMeetingById(id);

		if (!meeting) {
			throw new Error('Meeting not found');
		}

		// Update isRecurrenceTemplate based on recurrenceFrequency
		// If recurrenceFrequency is explicitly being set, update isRecurrenceTemplate accordingly
		if ('recurrenceFrequency' in data) {
			data.isRecurrenceTemplate = !!data.recurrenceFrequency;
		}

		// If not a recurrence template or scope is 'this', do simple update
		if (!meeting.isRecurrenceTemplate || scope === 'this') {
			await this.meetingRepo.update(id, data);
			return this.getMeetingById(id);
		}

		// Resolver el template raíz de la serie. Una instancia generada tiene
		// parentMeetingId apuntando al meeting padre; si la actual no lo tiene, ella
		// misma es la raíz. Operar contra el rootId garantiza que cambios desde
		// cualquier instancia se apliquen al schedule de la serie.
		const rootId = meeting.parentMeetingId ?? meeting.id;
		const propagable = this.pickPropagableFields(data);
		const propagableEntries = Object.keys(propagable).length > 0;

		if (scope === 'all') {
			// Actualizar template raíz (rige futuras generaciones) Y propagar non-date
			// fields a TODAS las instancias materializadas (pasadas y futuras).
			await this.meetingRepo.update(rootId, data);
			if (propagableEntries) {
				await this.meetingRepo
					.createQueryBuilder()
					.update()
					.set(propagable)
					.where('parentMeetingId = :rootId', { rootId })
					.execute();
			}
			return this.getMeetingById(id);
		}

		if (scope === 'all_future') {
			// "Esta y futuras": actualizar template raíz (afecta el schedule generado por
			// el cron a partir de aquí) y propagar non-date fields SOLO a instancias con
			// startDate >= esta ocurrencia. Pasadas conservan sus datos originales.
			const cutoff = meeting.startDate;
			await this.meetingRepo.update(rootId, data);
			if (propagableEntries) {
				await this.meetingRepo
					.createQueryBuilder()
					.update()
					.set(propagable)
					.where('(id = :rootId OR parentMeetingId = :rootId)', { rootId })
					.andWhere('startDate >= :cutoff', { cutoff })
					.execute();
			}
			return this.getMeetingById(id);
		}

		return this.getMeetingById(id);
	}

	async deleteMeeting(id: string, scope: 'this' | 'all' | 'all_future' = 'this') {
		const meeting = await this.getMeetingById(id);

		if (!meeting) {
			throw new Error('Meeting not found');
		}

		// If not a recurrence template or scope is 'this', do simple delete
		if (!meeting.isRecurrenceTemplate || scope === 'this') {
			await this.attendanceRepo.delete({ meetingId: id });
			await this.meetingRepo.delete(id);
			return;
		}

		const rootId = meeting.parentMeetingId ?? meeting.id;

		// For recurrence templates
		if (scope === 'all') {
			// Borrar template raíz + todas las instancias materializadas (pasadas y futuras).
			const instances = await this.meetingRepo.find({
				where: { parentMeetingId: rootId },
				select: ['id'],
			});
			const allIds = [rootId, ...instances.map((i) => i.id)];
			await this.attendanceRepo.delete({ meetingId: In(allIds) });
			await this.meetingRepo.delete(allIds);
			return;
		}

		if (scope === 'all_future') {
			// "Esta y futuras": borrar instancias con startDate >= esta ocurrencia + cortar
			// recurrencia del template raíz para que el cron no genere más. Las pasadas se
			// conservan con su attendance histórica intacta.
			const cutoff = meeting.startDate;
			const futureInstances = await this.meetingRepo
				.createQueryBuilder('m')
				.where('(m.id = :rootId OR m.parentMeetingId = :rootId)', { rootId })
				.andWhere('m.startDate >= :cutoff', { cutoff })
				.getMany();

			const futureIds = futureInstances.map((m) => m.id);
			if (futureIds.length > 0) {
				await this.attendanceRepo.delete({ meetingId: In(futureIds) });
				await this.meetingRepo.delete(futureIds);
			}

			// Si el template raíz no fue borrado (porque está en el pasado), cortarle la
			// recurrencia. Si fue borrado, no hay nada que cortar.
			const rootStillExists = await this.meetingRepo.findOne({ where: { id: rootId } });
			if (rootStillExists) {
				await this.meetingRepo.update(rootId, {
					recurrenceFrequency: null,
					recurrenceInterval: null,
					recurrenceDayOfWeek: null,
					recurrenceDayOfMonth: null,
					isRecurrenceTemplate: false,
				});
			}
			return;
		}
	}

	// --- Recurrence Instance Management ---

	async createNextMeetingInstance(meetingId: string, options?: { notify?: boolean }) {
		// 1. Fetch the meeting
		const meeting = await this.getMeetingById(meetingId);

		if (!meeting) {
			throw new Error('Meeting not found');
		}

		// 2. Validate it's a recurrence template
		if (!meeting.isRecurrenceTemplate) {
			throw new Error('Meeting is not a recurrence template');
		}

		// 3. Calculate next occurrence. Anchored to the community's timezone:
		//    `startDate` is a UTC instant, and the weekday/day-of-month it falls on
		//    in UTC is not the one its members see on the wall clock.
		const community = await this.communityRepo.findOne({
			where: { id: meeting.communityId },
			select: ['id', 'timezone'],
		});
		const nextStartDate = calculateNextOccurrence(
			meeting.startDate,
			meeting.recurrenceFrequency,
			meeting.recurrenceInterval,
			meeting.recurrenceDayOfWeek,
			meeting.recurrenceDayOfMonth,
			getCommunityTimezone(community),
		);

		if (!nextStartDate) {
			throw new Error('Failed to calculate next occurrence');
		}

		// Si la serie tiene fecha tope, no generar instancias más allá.
		if (meeting.recurrenceEndDate) {
			const endDate = new Date(meeting.recurrenceEndDate);
			if (nextStartDate > endDate) {
				throw new Error('Recurrence end date reached');
			}
		}

		// 4. Track if next date is in the past (allow but warn)
		const isPastDate = nextStartDate <= new Date();

		// Resolver el template raíz para que TODAS las instancias de la serie
		// apunten al mismo parent. Antes de este cambio había chains (instance →
		// instance → instance), lo que complicaba queries de scope.
		const rootId = meeting.parentMeetingId ?? meeting.id;

		// 5. Check if an instance with this date already exists (anywhere en la serie)
		const existingInstance = await this.meetingRepo.findOne({
			where: {
				communityId: meeting.communityId,
				parentMeetingId: rootId,
				startDate: nextStartDate,
			},
		});

		if (existingInstance) {
			throw new Error('A meeting instance for this date already exists');
		}

		// 6. Check for maximum instances (optional safety limit) — contra la serie completa.
		const existingInstances = await this.meetingRepo.count({
			where: {
				communityId: meeting.communityId,
				parentMeetingId: rootId,
			},
		});

		if (existingInstances >= 52) {
			// Max 52 instances (1 year of weekly)
			throw new Error('Maximum number of instances reached (52)');
		}

		// 7. Create the new instance with recurrence data copied
		const newMeeting = this.meetingRepo.create({
			communityId: meeting.communityId,
			title: meeting.title,
			description: meeting.description,
			startDate: nextStartDate,
			endDate: meeting.endDate
				? new Date(
						nextStartDate.getTime() + (meeting.endDate.getTime() - meeting.startDate.getTime()),
					)
				: undefined,
			durationMinutes: meeting.durationMinutes,
			isAnnouncement: meeting.isAnnouncement,
			// Copy recurrence configuration so this instance can also create further instances
			recurrenceFrequency: meeting.recurrenceFrequency,
			recurrenceInterval: meeting.recurrenceInterval,
			recurrenceDayOfWeek: meeting.recurrenceDayOfWeek,
			recurrenceDayOfMonth: meeting.recurrenceDayOfMonth,
			recurrenceEndDate: meeting.recurrenceEndDate,
			flyerTemplate: meeting.flyerTemplate,
			isRecurrenceTemplate: true,
			// Link to root parent (no chains)
			parentMeetingId: rootId,
			instanceDate: nextStartDate,
		});

		const saved = await this.meetingRepo.save(newMeeting);

		// Notificar a los miembros sobre la nueva instancia (default true). Bug histórico:
		// la generación bajo demanda nunca disparaba el correo, así que los miembros se
		// enteraban solo de la primera reunión de la serie. El caller puede pasar
		// notify:false para suprimir (e.g. backfill silencioso).
		// Fire-and-forget: errores de SMTP no rompen la creación de la instancia.
		// Feature flag (ver `isMeetingEmailNotificationsEnabled` arriba): apagado por
		// default. Aplica también a este path. El coordinador puede notificar a mano.
		const shouldNotify =
			options?.notify !== false && !isPastDate && isMeetingEmailNotificationsEnabled();
		if (shouldNotify) {
			this.notifyMembersOfMeeting(saved.id).catch((err) => {
				console.error('[communityService] notifyMembersOfMeeting (instance) failed:', err);
			});
		}

		return { meeting: saved, isPastDate };
	}

	// --- Attendance Tracking ---

	async recordAttendance(
		meetingId: string,
		records: { memberId: string; attended: boolean; notes?: string }[],
	) {
		// Clear existing attendance for this meeting to avoid duplicates
		await this.attendanceRepo.delete({ meetingId });

		const attendanceEntries = records.map((record) =>
			this.attendanceRepo.create({
				meetingId,
				memberId: record.memberId,
				attended: record.attended,
				notes: record.notes,
			}),
		);

		return this.attendanceRepo.save(attendanceEntries);
	}

	async getAttendance(meetingId: string) {
		return this.attendanceRepo.find({
			where: { meetingId },
			relations: ['member', 'member.participant'],
		});
	}

	async getPublicCommunities() {
		// Return basic info for active communities (for the public map / search / detail modal)
		return this.communityRepo.find({
			where: { status: 'active' },
			select: publicCommunitySelect(),
		});
	}

	async publicRegisterCommunity(data: {
		name: string;
		description?: string;
		address1: string;
		address2?: string;
		city: string;
		state: string;
		zipCode: string;
		country: string;
		latitude: number;
		longitude: number;
		googleMapsUrl?: string;
		parish?: string;
		diocese?: string;
		website?: string;
		facebookUrl?: string;
		instagramUrl?: string;
		contactName: string;
		contactEmail: string;
		contactPhone?: string;
		defaultMeetingDayOfWeek?: string;
		defaultMeetingInterval?: number;
		defaultMeetingTime?: string;
		defaultMeetingDurationMinutes?: number;
		defaultMeetingDescription?: string;
	}) {
		const community = this.communityRepo.create({
			...data,
			createdBy: null,
			status: 'pending',
			submittedAt: new Date(),
		});
		return this.communityRepo.save(community);
	}

	private getNextDayOfWeekDate(dayOfWeek: string, time: string, timeZone: string): Date {
		const [hours, minutes] = time.split(':').map(Number);
		// El día y la hora se interpretan en la zona de la community, no en la del
		// proceso: en el server UTC, '19:45' se guardaba como 19:45Z (13:45 CDMX).
		return nextWeekdayOccurrence(dayOfWeek, hours, minutes, timeZone) ?? new Date();
	}

	private async createDefaultMeetingForCommunity(community: Community) {
		if (
			!community.defaultMeetingDayOfWeek ||
			!community.defaultMeetingTime ||
			!community.defaultMeetingInterval
		) {
			return null;
		}

		const startDate = this.getNextDayOfWeekDate(
			community.defaultMeetingDayOfWeek,
			community.defaultMeetingTime,
			getCommunityTimezone(community),
		);

		const durationMinutes = community.defaultMeetingDurationMinutes ?? 90;

		const meeting = this.meetingRepo.create({
			communityId: community.id,
			title: `Reunión ${community.name}`,
			description: community.defaultMeetingDescription ?? undefined,
			startDate,
			durationMinutes,
			isAnnouncement: false,
			recurrenceFrequency: 'weekly',
			recurrenceInterval: community.defaultMeetingInterval,
			recurrenceDayOfWeek: community.defaultMeetingDayOfWeek,
			isRecurrenceTemplate: true,
		});

		return this.meetingRepo.save(meeting);
	}

	async listPendingCommunities() {
		return this.communityRepo.find({
			where: { status: 'pending' },
			order: { submittedAt: 'DESC' },
		});
	}

	async approveCommunity(id: string, approverId: string) {
		const community = await this.communityRepo.findOne({ where: { id } });
		if (!community) throw new Error('Community not found');
		if (community.status === 'active') return community;

		const wasPending = community.status === 'pending';

		community.status = 'active';
		community.approvedAt = new Date();
		community.approvedBy = approverId;
		community.rejectionReason = undefined;
		const saved = await this.communityRepo.save(community);

		if (wasPending) {
			// Asignar al aprobador como owner para que pueda gestionarla
			// (invitar al responsable como admin después).
			const existingAdmin = await this.adminRepo.findOne({
				where: { communityId: saved.id, userId: approverId },
			});
			if (!existingAdmin) {
				const admin = this.adminRepo.create({
					communityId: saved.id,
					userId: approverId,
					role: 'owner',
					status: 'active',
					acceptedAt: new Date(),
				});
				await this.adminRepo.save(admin);
			}

			// Crear la reunión recurrente por defecto solo la primera vez que se aprueba
			// y si la comunidad capturó el horario al registrarse.
			const existingMeeting = await this.meetingRepo.findOne({
				where: { communityId: saved.id, isRecurrenceTemplate: true },
			});
			if (!existingMeeting) {
				await this.createDefaultMeetingForCommunity(saved);
			}

			// Si existe un User con email == contactEmail, asignarlo automáticamente
			// como admin de la comunidad recién aprobada (parte del flow híbrido).
			if (saved.contactEmail) {
				const userRepo = AppDataSource.getRepository(User);
				const contactUser = await userRepo
					.createQueryBuilder('user')
					.where('LOWER(user.email) = :email', {
						email: saved.contactEmail.toLowerCase().trim(),
					})
					.getOne();
				if (contactUser) {
					await this.linkUserToContactCommunities(contactUser);
				}
			}
		}

		return saved;
	}

	async rejectCommunity(id: string, approverId: string, reason?: string) {
		const community = await this.communityRepo.findOne({ where: { id } });
		if (!community) throw new Error('Community not found');

		community.status = 'rejected';
		community.approvedAt = new Date();
		community.approvedBy = approverId;
		community.rejectionReason = reason;
		return this.communityRepo.save(community);
	}

	async getPublicMeetings() {
		// Return upcoming public meetings (next 30 days). Excluir canceladas para no
		// publicar ocurrencias que el coordinador anuló.
		const now = new Date();
		const thirtyDaysLater = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

		// An explicit projection, not the row: the raw meeting carries the album
		// credential, the storage key and the recurrence bookkeeping, and the
		// joined community carried its contact person and who created/approved it.
		const raw = await this.meetingRepo.find({
			where: {
				startDate: MoreThanOrEqual(now),
				isAnnouncement: false,
				// Only communities that are public right now: a rejected one keeps
				// the meetings it had while active.
				community: { status: 'active' },
				// We'd ideally filter by date range but TypeORM simple find is limited.
				// Let's just get future ones and limit.
			},
			relations: { community: true },
			select: {
				id: true,
				communityId: true,
				title: true,
				description: true,
				startDate: true,
				endDate: true,
				durationMinutes: true,
				meetingType: true,
				instanceDate: true,
				photoUrl: true,
				flyerTemplate: true,
				exceptionType: true,
				community: publicCommunitySelect(),
			},
			order: { startDate: 'ASC' },
			take: 20,
		});
		return raw
			.filter((m) => m.exceptionType !== 'cancelled')
			.map(({ exceptionType: _cancelledOnly, ...meeting }) => meeting);
	}

	// --- Public attendance sheet (round 5, B2) ----------------------------------------------

	/**
	 * The sheet's credential for one meeting, created on first use. Asking for
	 * it again returns the same one, so a link people already shared keeps
	 * working.
	 */
	async ensureAttendanceToken(communityId: string, meetingId: string): Promise<string> {
		// Resolved per call: a repository captured at import time carries a query
		// builder without the entity metadata once the test harness swaps the source.
		const meetingRepo = AppDataSource.getRepository(CommunityMeeting);
		const meeting = await meetingRepo.findOne({
			where: { id: meetingId, communityId },
			select: ['id', 'attendanceToken'],
		});
		if (!meeting) {
			throw new Error('Meeting not found');
		}
		if (meeting.attendanceToken) {
			return meeting.attendanceToken;
		}
		const attendanceToken = crypto.randomBytes(16).toString('hex');
		await meetingRepo.update({ id: meeting.id }, { attendanceToken });
		return attendanceToken;
	}

	/** Absolute URL of the public sheet, token included. */
	buildAttendanceSheetUrl(communityId: string, meetingId: string, attendanceToken: string): string {
		const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
		return `${frontendUrl}/public/attendance/${communityId}/${meetingId}?t=${attendanceToken}`;
	}

	/** For whoever can open the meeting: the link to hand out. */
	async getAttendanceSheetLink(communityId: string, meetingId: string) {
		const attendanceToken = await this.ensureAttendanceToken(communityId, meetingId);
		return {
			attendanceToken,
			url: this.buildAttendanceSheetUrl(communityId, meetingId, attendanceToken),
		};
	}

	/**
	 * Whether a presented token opens this meeting's sheet. An unknown meeting
	 * and a wrong token answer the same `false`: the caller gives one identical
	 * 404, so the response never says whether a meeting exists.
	 */
	async isAttendanceSheetTokenValid(
		communityId: string,
		meetingId: string,
		token: unknown,
	): Promise<boolean> {
		if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return false;
		const meeting = await this.meetingRepo.findOne({
			where: { id: meetingId, communityId },
			select: ['id', 'attendanceToken'],
		});
		if (!meeting?.attendanceToken) return false;
		if (meeting.attendanceToken.length !== token.length) return false;
		return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(meeting.attendanceToken));
	}

	async getPublicAttendanceData(communityId: string, meetingId: string, token: unknown) {
		// Verify community and meeting exist
		const community = await this.communityRepo.findOne({ where: { id: communityId } });
		const meeting = await this.meetingRepo.findOne({ where: { id: meetingId, communityId } });

		if (!community || !meeting) {
			return null;
		}
		if (!(await this.isAttendanceSheetTokenValid(communityId, meetingId, token))) {
			return null;
		}

		// The sheet is public only for whoever holds the link (round 5, B2).

		// Si la ocurrencia fue cancelada, no exponer el flujo público de asistencia.
		// Caller mapea null → 404.
		if (meeting.exceptionType === 'cancelled') {
			return null;
		}

		// La vista pública de asistencia muestra TODOS los miembros de la comunidad
		// sin filtrar por `state`. El coordinador pasa lista contra el padrón
		// completo (incluyendo no_answer, paused, far_from_location, etc.): el
		// estado de seguimiento no debe ocultar a nadie de la captura de asistencia.
		// La UI puede agrupar/etiquetar visualmente usando el `state` que se expone.
		// Excepción: se excluyen los participantes que ejercieron su derecho de
		// borrado de datos (dataDeletedAt != null → nombre anonimizado a
		// "(eliminado)"); no deben reaparecer en ningún listado.
		const members = (
			await this.memberRepo.find({
				where: { communityId },
				relations: ['participant'],
				order: { joinedAt: 'ASC' },
			})
		).filter((m) => !m.participant?.dataDeletedAt);

		// Get existing attendance
		const attendance = await this.attendanceRepo.find({
			where: { meetingId },
		});

		// Return combined data
		return {
			communityId,
			communityName: community.name,
			// TZ de la comunidad para que la vista pública renderice la fecha en hora
			// local correcta (e.g. 19:00 MX en lugar de 01:00 UTC al día siguiente).
			communityTimezone: getCommunityTimezone(community),
			meetingId,
			meetingTitle: meeting.title,
			meetingStartDate: meeting.startDate,
			members: members.map((member) => {
				const profile = resolveMemberProfile(member);
				return {
					id: member.id,
					state: member.state,
					participant: {
						firstName: profile.firstName,
						lastName: profile.lastName,
						cellPhone: profile.cellPhone,
						// homePhone/workPhone no tienen overlay — siguen del participant
						homePhone: member.participant.homePhone,
						workPhone: member.participant.workPhone,
					},
					attended: attendance.find((a) => a.memberId === member.id)?.attended || false,
				};
			}),
		};
	}

	/**
	 * Registra asistencia para múltiples miembros en una reunión a partir de una
	 * lista de identificadores flexibles (memberId / email / cellPhone / name).
	 *
	 * - Hace `upsert` por (meetingId, memberId): no borra ni pisa marcas previas.
	 *   Llamadas sucesivas son acumulativas.
	 * - Resuelve cada attendee solo entre miembros de `communityId` (no busca en
	 *   la BD global): evita marcar a alguien que no pertenece a la comunidad.
	 * - Reporta `marked`, `notFound` (sin match), `ambiguous` (varios matches)
	 *   para que el caller (típicamente el bot) pida desambiguación.
	 */
	async bulkRecordAttendance(
		communityId: string,
		meetingId: string,
		attendees: Array<{
			memberId?: string;
			name?: string;
			email?: string;
			cellPhone?: string;
		}>,
		attended: boolean = true,
	): Promise<{
		marked: Array<{ memberId: string; name: string }>;
		notFound: Array<{ query: any; reason: string }>;
		ambiguous: Array<{ query: any; matches: Array<{ memberId: string; name: string }> }>;
	}> {
		// Pre-cargar todos los miembros de la comunidad con sus participants una sola
		// vez para resolver matches en memoria. Más rápido y permite búsqueda flexible
		// por nombre completo (que SQL puro hace torpe). Excluir participantes con
		// datos borrados (dataDeletedAt): su nombre quedó anonimizado a "(eliminado)"
		// y no deben ser candidatos a marcar asistencia.
		const members = (
			await this.memberRepo.find({
				where: { communityId },
				relations: ['participant'],
			})
		).filter((m) => !m.participant?.dataDeletedAt);

		const normalize = (s: string) =>
			s
				.toLowerCase()
				.trim()
				.normalize('NFD')
				.replace(/[̀-ͯ]/g, '');
		const normPhone = (s: string) => s.replace(/[\s()\-+]/g, '');

		const marked: Array<{ memberId: string; name: string }> = [];
		const notFound: Array<{ query: any; reason: string }> = [];
		const ambiguous: Array<{
			query: any;
			matches: Array<{ memberId: string; name: string }>;
		}> = [];

		for (const attendee of attendees) {
			let matches = members;

			if (attendee.memberId) {
				matches = members.filter((m) => m.id === attendee.memberId);
			} else if (attendee.email) {
				// Match contra overlay OR participant email (overlay > participant
				// es el perfil efectivo).
				const e = attendee.email.toLowerCase().trim();
				matches = members.filter((m) => {
					const eff = resolveMemberProfile(m).email.toLowerCase().trim();
					return eff === e;
				});
			} else if (attendee.cellPhone) {
				const suffix = normPhone(attendee.cellPhone).slice(-10);
				if (suffix.length < 7) {
					notFound.push({ query: attendee, reason: 'phone_too_short' });
					continue;
				}
				matches = members.filter((m) => {
					const eff = resolveMemberProfile(m).cellPhone;
					return normPhone(eff).endsWith(suffix);
				});
			} else if (attendee.name) {
				const tokens = normalize(attendee.name).split(/\s+/).filter(Boolean);
				if (tokens.length === 0) {
					notFound.push({ query: attendee, reason: 'empty_name' });
					continue;
				}
				matches = members.filter((m) => {
					const full = normalize(resolveMemberProfile(m).fullName);
					return tokens.every((t) => full.includes(t));
				});
			} else {
				notFound.push({ query: attendee, reason: 'no_identifier' });
				continue;
			}

			if (matches.length === 0) {
				notFound.push({ query: attendee, reason: 'not_a_member' });
				continue;
			}

			if (matches.length > 1) {
				ambiguous.push({
					query: attendee,
					matches: matches.map((m) => ({
						memberId: m.id,
						name: resolveMemberProfile(m).fullName,
					})),
				});
				continue;
			}

			const member = matches[0];
			await this.recordSingleAttendance(communityId, meetingId, member.id, attended);
			marked.push({
				memberId: member.id,
				name: resolveMemberProfile(member).fullName,
			});
		}

		return { marked, notFound, ambiguous };
	}

	async recordSingleAttendance(
		communityId: string,
		meetingId: string,
		memberId: string,
		attended: boolean,
		occurredAt?: string | Date | null,
	) {
		// The meeting must belong to the community in the route (FR-23): without this a
		// coordinator of community A could write attendance onto a meeting of community B.
		const meeting = await this.meetingRepo.findOne({
			where: { id: meetingId, communityId },
			select: ['id'],
		});
		if (!meeting) {
			throw new Error('Meeting not found');
		}

		// Verify member belongs to community
		const member = await this.memberRepo.findOne({
			where: { id: memberId, communityId },
		});

		if (!member) {
			throw new Error('Member not found');
		}

		// `occurredAt` comes from the offline queue: when the tap happened. Ignore it when it
		// is invalid or in the future (device clock skew) so a bad clock cannot post-date a row.
		const now = new Date();
		let recordedAt = now;
		if (occurredAt) {
			const parsed = new Date(occurredAt);
			if (!Number.isNaN(parsed.getTime()) && parsed.getTime() <= now.getTime()) {
				recordedAt = parsed;
			}
		}

		// Upsert attendance record
		const existing = await this.attendanceRepo.findOne({
			where: { meetingId, memberId },
		});

		if (existing) {
			existing.attended = attended;
			existing.recordedAt = recordedAt;
			return this.attendanceRepo.save(existing);
		} else {
			const attendance = this.attendanceRepo.create({
				meetingId,
				memberId,
				attended,
				recordedAt,
			});
			return this.attendanceRepo.save(attendance);
		}
	}

	/**
	 * Asistencia de UN miembro a través de las reuniones de la comunidad.
	 * Devuelve solo los registros existentes (ausencia implícita = sin registro).
	 * Evita las N llamadas por-reunión del cliente al abrir el diálogo de
	 * asistencia por miembro.
	 */
	async getMemberAttendance(communityId: string, memberId: string) {
		const member = await this.memberRepo.findOne({
			where: { id: memberId, communityId },
		});
		if (!member) {
			throw new Error('Member not found');
		}

		// Solo reuniones de esta comunidad (evita filtrar cross-community por memberId).
		const meetings = await this.meetingRepo.find({
			where: { communityId },
			select: ['id'],
		});
		const meetingIds = new Set(meetings.map((m) => m.id));

		const records = await this.attendanceRepo.find({ where: { memberId } });
		return records
			.filter((r) => meetingIds.has(r.meetingId))
			.map((r) => ({ meetingId: r.meetingId, attended: r.attended }));
	}

	/**
	 * Upsert de asistencia de UN miembro en VARIAS reuniones (una llamada).
	 * Reemplaza el bucle de recordSingleAttendance del cliente. Cada registro es
	 * idempotente; se validan las reuniones contra la comunidad para no escribir
	 * cross-community.
	 */
	async bulkRecordMemberAttendance(
		communityId: string,
		memberId: string,
		records: { meetingId: string; attended: boolean }[],
	) {
		const member = await this.memberRepo.findOne({
			where: { id: memberId, communityId },
		});
		if (!member) {
			throw new Error('Member not found');
		}
		if (!records || records.length === 0) {
			return { updated: 0 };
		}

		// Validar que todas las reuniones pertenezcan a la comunidad.
		const meetings = await this.meetingRepo.find({
			where: { communityId },
			select: ['id'],
		});
		const validMeetingIds = new Set(meetings.map((m) => m.id));

		let updated = 0;
		for (const rec of records) {
			if (!validMeetingIds.has(rec.meetingId)) continue;
			const existing = await this.attendanceRepo.findOne({
				where: { meetingId: rec.meetingId, memberId },
			});
			if (existing) {
				existing.attended = rec.attended;
				existing.recordedAt = new Date();
				await this.attendanceRepo.save(existing);
			} else {
				await this.attendanceRepo.save(
					this.attendanceRepo.create({
						meetingId: rec.meetingId,
						memberId,
						attended: rec.attended,
						recordedAt: new Date(),
					}),
				);
			}
			updated++;
		}
		return { updated };
	}

	// --- Dashboard & Analytics ---

	async getDashboardStats(communityId: string) {
		const now = new Date();

		// 1. Members and Basic Counts. Excluir participantes con datos borrados
		// (dataDeletedAt): no deben contar en totales ni en la distribución por
		// estado, igual que se excluyen del roster y la asistencia.
		const members = (
			await this.memberRepo.find({ where: { communityId }, relations: ['participant'] })
		).filter((m) => !m.participant?.dataDeletedAt);
		// Roster canónico: active_member + pending_verification. Filtrar sólo a
		// `active_member` dejaba fuera del denominador a los que están por
		// contactar —que sí van a las reuniones— y hacía que este promedio no
		// cuadrara con el del reporte de asistencia. Lista positiva a propósito:
		// ver skill `community-state-semantics`.
		const activeMembers = members.filter((m) =>
			(ROSTER_STATES as readonly string[]).includes(m.state),
		);

		// 2. Member State Distribution
		const stateDistribution = members.reduce(
			(acc, member) => {
				acc[member.state] = (acc[member.state] || 0) + 1;
				return acc;
			},
			{} as Record<string, number>,
		);

		// 3. Meeting Counts. Excluir canceladas: no contribuyen a stats ni a "10 últimas".
		const allMeetingsRaw = await this.meetingRepo.find({
			where: { communityId, isAnnouncement: false },
			order: { startDate: 'DESC' },
		});
		const allMeetings = allMeetingsRaw.filter((m) => m.exceptionType !== 'cancelled');

		const pastMeetings = allMeetings.filter((m) => m.startDate <= now);
		const upcomingMeetings = allMeetings.filter((m) => m.startDate > now);

		// 4. Average Attendance and Recent Meetings
		let averageAttendance = 0;
		const recentMeetings = [];
		const frequencyDistribution = {
			high: 0,
			medium: 0,
			low: 0,
			none: 0,
		};

		if (allMeetings.length > 0) {
			// A meeting is "relevant" for attendance if it's in the past OR has at least one attendance record
			const relevantUpcomingWithAttendance = await Promise.all(
				upcomingMeetings.map(async (m) => {
					const count = await this.attendanceRepo.count({ where: { meetingId: m.id } });
					return count > 0 ? m : null;
				}),
			);

			const relevantMeetings = [
				...pastMeetings,
				...relevantUpcomingWithAttendance.filter((m): m is CommunityMeeting => m !== null),
			].sort((a, b) => b.startDate.getTime() - a.startDate.getTime());

			const meetingsForAvg = relevantMeetings.slice(0, 10);
			let totalAttendanceRate = 0;
			let meetingsWithValidRate = 0;

			for (const meeting of relevantMeetings) {
				// Eligible members = joined before or on meeting date
				let eligibleMemberCount = activeMembers.filter(
					(m) => m.joinedAt <= meeting.startDate,
				).length;

				// Fallback: If no members joined yet (historical data), use current active members count
				if (eligibleMemberCount === 0) {
					eligibleMemberCount = activeMembers.length;
				}

				let rate = 0;
				if (eligibleMemberCount > 0) {
					const attendanceCount = await this.attendanceRepo.count({
						where: {
							meetingId: meeting.id,
							attended: true,
						},
					});
					rate = (attendanceCount / eligibleMemberCount) * 100;

					// Add to average if it's one of the last 10
					if (meetingsForAvg.some((m) => m.id === meeting.id)) {
						totalAttendanceRate += rate;
						meetingsWithValidRate++;
					}
				}

				// If it's one of the last 5, add to recent meetings list
				if (recentMeetings.length < 5 && meeting.startDate <= now) {
					recentMeetings.push({
						id: meeting.id,
						title: meeting.title,
						startDate: meeting.startDate,
						attendancePercent: Math.round(rate),
					});
				}
			}

			if (meetingsWithValidRate > 0) {
				averageAttendance = totalAttendanceRate / meetingsWithValidRate;
			}

			// 5. Participation Frequency (Calculated on current members over last 10 relevant meetings)
			const last10MeetingIdsForFreq = meetingsForAvg.map((m) => m.id);

			for (const member of members) {
				// A meeting is "valid" for a member if it occurred after they joined
				// OR if they have an attendance record for it (handles historical data)
				const attendances = await this.attendanceRepo.find({
					where: {
						memberId: member.id,
						meetingId: In(last10MeetingIdsForFreq),
						attended: true,
					},
				});
				const attendedMeetingIds = new Set(attendances.map((a) => a.meetingId));

				const validMeetingsForMember = meetingsForAvg.filter(
					(m) => m.startDate >= member.joinedAt || attendedMeetingIds.has(m.id),
				);

				if (validMeetingsForMember.length === 0) {
					frequencyDistribution.none++;
					continue;
				}

				const rate = attendedMeetingIds.size / validMeetingsForMember.length;
				if (rate >= 0.75) frequencyDistribution.high++;
				else if (rate >= 0.25) frequencyDistribution.medium++;
				else if (rate > 0) frequencyDistribution.low++;
				else frequencyDistribution.none++;
			}
		} else {
			frequencyDistribution.none = members.length;
		}

		// Retiros de la comunidad. La comunidad existe para servir retiros, así que
		// el dashboard debe decir cuál es el próximo; hasta ahora sólo hablaba de
		// reuniones. Sólo los vinculados: sin `communityId` no hay forma de saber
		// de quién es un retiro.
		const retreatRepo = AppDataSource.getRepository(Retreat);
		const communityRetreats = await retreatRepo.find({
			where: { communityId },
			order: { startDate: 'ASC' },
		});
		const toRetreatRow = (retreat: Retreat) => ({
			id: retreat.id,
			parish: retreat.parish,
			numberVersion: retreat.retreat_number_version ?? null,
			startDate: retreat.startDate,
			endDate: retreat.endDate,
			slug: retreat.slug ?? null,
		});
		// El corte es por `endDate`: un retiro que empezó ayer y acaba mañana sigue
		// siendo "el próximo" para el coordinador, no historia.
		const upcomingRetreats = communityRetreats
			.filter((r) => new Date(r.endDate) >= now)
			.slice(0, 3)
			.map(toRetreatRow);

		return {
			memberCount: members.length,
			meetingCount: pastMeetings.length,
			upcomingMeetingsCount: upcomingMeetings.length,
			upcomingRetreats,
			retreatCount: communityRetreats.length,
			averageAttendance,
			recentMeetings,
			memberStateDistribution: Object.entries(stateDistribution).map(([state, count]) => ({
				state,
				count,
			})),
			participationFrequency: Object.entries(frequencyDistribution).map(([frequency, count]) => ({
				frequency,
				count,
			})),
		};
	}

	// --- Admin Management ---

	async inviteAdmin(communityId: string, email: string, invitedBy: string) {
		// Find user by email
		const userRepo = AppDataSource.getRepository(User);
		const normalizedEmail = email.toLowerCase().trim();
		const user = await userRepo
			.createQueryBuilder('user')
			.where('LOWER(user.email) = :email', { email: normalizedEmail })
			.getOne();

		if (!user) {
			// In a real app, we might create a pending user or send an invitation literal
			// For now, let's assume the user must exist
			throw new Error('User not found');
		}

		const invitationToken = (await import('crypto')).randomBytes(32).toString('hex');
		const invitationExpiresAt = new Date();
		invitationExpiresAt.setDate(invitationExpiresAt.getDate() + 7);

		const admin = this.adminRepo.create({
			communityId,
			userId: user.id,
			role: 'admin',
			status: 'pending',
			invitedBy,
			invitationToken,
			invitationExpiresAt,
		});

		return this.adminRepo.save(admin);
	}

	/**
	 * Otorga acceso de admin de forma directa e inmediata (status='active'), sin
	 * link de invitación ni aceptación. Espejo de la "Asignación Rápida" de roles
	 * del retiro: el owner elige un usuario YA registrado de una lista y le da
	 * acceso con un clic. La ruta es owner-only.
	 *
	 * Idempotente: si ya existe un CommunityAdmin para ese usuario (pending/revoked)
	 * lo reactiva en vez de duplicar; nunca degrada/toca a un 'owner'.
	 */
	async addAdminDirect(communityId: string, userId: string, addedBy: string) {
		const userRepo = AppDataSource.getRepository(User);
		const user = await userRepo.findOne({ where: { id: userId } });
		if (!user) {
			throw new Error('User not found');
		}

		const existing = await this.adminRepo.findOne({ where: { communityId, userId } });

		if (existing && existing.role === 'owner') {
			// No tocar al owner; ya tiene acceso total.
			return this.adminRepo.findOne({
				where: { id: existing.id },
				relations: ['user', 'inviter'],
			});
		}

		let saved: CommunityAdmin;
		if (existing) {
			existing.status = 'active';
			existing.acceptedAt = new Date();
			existing.invitationToken = undefined;
			existing.invitationExpiresAt = undefined;
			existing.invitedBy = addedBy;
			saved = await this.adminRepo.save(existing);
		} else {
			const admin = this.adminRepo.create({
				communityId,
				userId,
				role: 'admin',
				status: 'active',
				invitedBy: addedBy,
				acceptedAt: new Date(),
			});
			saved = await this.adminRepo.save(admin);
		}

		// Invalidar caches de permisos para que el acceso aplique de inmediato.
		const { performanceOptimizationService } = await import('./performanceOptimizationService');
		performanceOptimizationService.invalidateUserPermissionCache(userId);
		performanceOptimizationService.invalidateUserRetreatCache(userId);
		performanceOptimizationService.invalidateUserPermissionsResultCache(userId);

		return this.adminRepo.findOne({
			where: { id: saved.id },
			relations: ['user', 'inviter'],
		});
	}

	async getAdmins(communityId: string) {
		return this.adminRepo.find({
			where: { communityId },
			relations: ['user', 'inviter'],
		});
	}

	async getInvitationStatus(token: string) {
		const invitation = await this.adminRepo.findOne({
			where: { invitationToken: token, status: 'pending' },
			relations: ['community', 'user'],
		});

		if (!invitation) return null;

		if (invitation.invitationExpiresAt && invitation.invitationExpiresAt < new Date()) {
			return { valid: false, message: 'Invitation has expired' };
		}

		return {
			valid: true,
			community: invitation.community,
			user: invitation.user,
			invitationExpiresAt: invitation.invitationExpiresAt,
		};
	}

	async acceptInvitation(token: string, userId: string) {
		const invitation = await this.adminRepo.findOne({
			where: { invitationToken: token, userId, status: 'pending' },
		});

		if (!invitation) {
			throw new Error('Invalid or expired invitation');
		}

		// SECURITY (Vuln 2 hardening): enforce TTL on accept side.
		// The DB column may hold a stale expires-at from an earlier 7-day token;
		// reject if past. We compare against current time, not migration time.
		if (
			invitation.invitationExpiresAt &&
			invitation.invitationExpiresAt.getTime() < Date.now()
		) {
			const err: any = new Error('Invitation has expired');
			err.code = 'INVITATION_EXPIRED';
			throw err;
		}

		// SECURITY (Vuln 2 hardening): require email verification before honoring
		// the link request. An attacker who creates an unverified account with
		// the victim's email cannot consume a leaked/replayed token without
		// also controlling the victim's inbox (which they don't — the
		// verification email goes to that inbox).
		const user = await AppDataSource.getRepository(User).findOne({ where: { id: userId } });
		if (!user) {
			const err: any = new Error('User not found');
			err.code = 'USER_NOT_FOUND';
			throw err;
		}
		if (!user.emailVerified) {
			const err: any = new Error('Email verification required');
			err.code = 'EMAIL_NOT_VERIFIED';
			throw err;
		}

		invitation.status = 'active';
		invitation.acceptedAt = new Date();
		invitation.invitationToken = undefined;

		const saved = await this.adminRepo.save(invitation);

		// Invalidate user permission cache
		const { performanceOptimizationService } = await import('./performanceOptimizationService');
		performanceOptimizationService.invalidateUserPermissionCache(userId);
		performanceOptimizationService.invalidateUserRetreatCache(userId);
		performanceOptimizationService.invalidateUserPermissionsResultCache(userId);

		return saved;
	}

	async revokeAdmin(communityId: string, userId: string) {
		const admin = await this.adminRepo.findOne({ where: { communityId, userId } });
		if (admin && admin.role !== 'owner') {
			await this.adminRepo.delete(admin.id);
		} else if (admin && admin.role === 'owner') {
			throw new Error('Cannot revoke owner');
		}
	}

	async findMemberByEmailAndCommunity(email: string, communityId: string) {
		const normalizedEmail = email.toLowerCase().trim();
		const participant = await this.participantRepo
			.createQueryBuilder('participant')
			.where('LOWER(participant.email) = :email', { email: normalizedEmail })
			.getOne();

		if (!participant) return null;

		return await this.memberRepo.findOne({
			where: { communityId, participantId: participant.id },
		});
	}

	/**
	 * Busca un Participant existente en la BD global por email o teléfono. Útil para
	 * deduplicar al agregar miembros a una comunidad sin duplicar identidades.
	 *
	 * - Email: comparación case-insensitive sobre el valor trimmed.
	 * - Teléfono: comparación best-effort — se quitan espacios, paréntesis, guiones
	 *   y signo `+` de ambos lados antes de comparar (un número guardado como
	 *   `+52 55 1234 5678` matchea con `5512345678`).
	 *
	 * Si `email` coincide, gana sobre `phone`. Si solo se pasa phone, busca por phone.
	 */
	async findParticipantByEmailOrPhone(
		email?: string | null,
		phone?: string | null,
	): Promise<Participant | null> {
		const normalizedEmail = email?.toLowerCase().trim();
		const normalizedPhone = phone?.replace(/[\s()\-+]/g, '');

		if (normalizedEmail) {
			const byEmail = await this.participantRepo
				.createQueryBuilder('participant')
				.where('LOWER(participant.email) = :email', { email: normalizedEmail })
				.getOne();
			if (byEmail) return byEmail;
		}

		if (normalizedPhone && normalizedPhone.length >= 7) {
			// Match best-effort por sufijo: comparamos los últimos 10 dígitos del
			// número normalizado. Eso permite que `+52 55 8765 4321` y `5587654321`
			// se consideren la misma persona (el +52 internacional se ignora).
			const suffix = normalizedPhone.slice(-10);
			const byPhone = await this.participantRepo
				.createQueryBuilder('participant')
				.where(
					"REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(participant.cellPhone, ' ', ''), '(', ''), ')', ''), '-', ''), '+', '') LIKE :phone",
					{ phone: `%${suffix}` },
				)
				.getOne();
			if (byPhone) return byPhone;
		}

		return null;
	}

	/**
	 * Agrega múltiples miembros a una comunidad a partir de una lista parseada.
	 * Lógica por entrada:
	 *   - Validar nombre (firstName + lastName) y al menos email O teléfono. Si falta → `rejected`.
	 *   - Buscar Participant existente por email o teléfono (`findParticipantByEmailOrPhone`).
	 *   - Si existe y ya es miembro de esta comunidad → `skipped` (motivo: already_member).
	 *   - Si existe y NO es miembro → `addMember` (vincula sin duplicar Participant) → `linked`.
	 *   - Si no existe → `createCommunityMember` → `added`.
	 *
	 * Trata duplicados DENTRO del mismo lote (si la primera entrada crea/vincula,
	 * la segunda con el mismo email/phone caerá en `skipped` por el lookup).
	 */
	async bulkAddMembers(
		communityId: string,
		entries: Array<{
			firstName?: string;
			lastName?: string;
			email?: string;
			cellPhone?: string;
			notes?: string;
		}>,
		state: MemberState = 'pending_verification',
	): Promise<{
		added: Array<{ name: string; email?: string; cellPhone?: string; memberId: string }>;
		linked: Array<{ name: string; email?: string; cellPhone?: string; memberId: string }>;
		skipped: Array<{ name: string; reason: string }>;
		rejected: Array<{ rawInput: any; missingFields: string[]; reason: string }>;
	}> {
		const added: any[] = [];
		const linked: any[] = [];
		const skipped: any[] = [];
		const rejected: any[] = [];

		for (const entry of entries) {
			const firstName = entry.firstName?.trim() || '';
			const lastName = entry.lastName?.trim() || '';
			const email = entry.email?.trim() || '';
			const cellPhone = entry.cellPhone?.trim() || '';

			const missing: string[] = [];
			if (!firstName) missing.push('firstName');
			if (!lastName) missing.push('lastName');
			if (!email && !cellPhone) missing.push('email_or_cellPhone');

			if (missing.length > 0) {
				rejected.push({
					rawInput: entry,
					missingFields: missing,
					reason: 'missing_required_fields',
				});
				continue;
			}

			const displayName = `${firstName} ${lastName}`.trim();

			try {
				const existingParticipant = await this.findParticipantByEmailOrPhone(email, cellPhone);

				if (existingParticipant) {
					// ¿Ya es miembro de esta comunidad?
					const existingMember = await this.memberRepo.findOne({
						where: { communityId, participantId: existingParticipant.id },
					});

					if (existingMember) {
						skipped.push({ name: displayName, reason: 'already_member' });
						continue;
					}

					// El participant existe globalmente pero NO es miembro de esta comunidad
					// todavía. Antes de vincular, valida que su tel no colisione con OTRO
					// miembro de esta comunidad (distinto al participant que vamos a vincular).
					if (cellPhone) {
						const collision = await this.findPhoneCollision(communityId, cellPhone);
						if (collision && collision.participantId !== existingParticipant.id) {
							skipped.push({ name: displayName, reason: 'phone_duplicate_in_community' });
							continue;
						}
					}

					const newMember = await this.addMember(communityId, existingParticipant.id, state);

					// Overlay: si el input difiere del Participant existente,
					// guardar como overlay per-community (helper compartido con
					// el alta manual). Solo se persiste lo que difiere.
					const overlay = this.buildMemberOverlay(
						{ firstName, lastName, email, cellPhone },
						existingParticipant,
					);
					if (Object.keys(overlay).length > 0) {
						await this.memberRepo.update(newMember.id, overlay);
					}

					linked.push({
						name: displayName,
						email: overlay.email ?? existingParticipant.email ?? undefined,
						cellPhone: overlay.cellPhone ?? existingParticipant.cellPhone ?? undefined,
						memberId: newMember.id,
					});
				} else {
					// Si solo tenemos teléfono, generamos un email placeholder determinístico
					// basado en el teléfono normalizado. Eso permite que un re-add posterior
					// (mismo teléfono, con o sin email) deduplique vía el lookup por phone.
					const normalizedPhoneForPlaceholder = cellPhone.replace(/[\s()\-+]/g, '');
					const effectiveEmail =
						email ||
						`phone-${normalizedPhoneForPlaceholder}@placeholder.local`;
					const created = await this.createCommunityMember(
						communityId,
						{
							firstName,
							lastName,
							email: effectiveEmail,
							cellPhone: cellPhone || '',
						},
						state,
					);
					if (created) {
						added.push({
							name: displayName,
							email: created.participant?.email || undefined,
							cellPhone: created.participant?.cellPhone || undefined,
							memberId: created.id,
						});
					}
				}
			} catch (err: any) {
				// PHONE_DUPLICATE_IN_COMMUNITY puede salir de createCommunityMember
				// cuando el participant es totalmente nuevo pero su tel ya pertenece
				// a otro miembro de la comunidad. Lo movemos a skipped (no rejected)
				// para consistencia con el caso detectado antes.
				if (err?.message === 'PHONE_DUPLICATE_IN_COMMUNITY') {
					skipped.push({ name: displayName, reason: 'phone_duplicate_in_community' });
					continue;
				}
				rejected.push({
					rawInput: entry,
					missingFields: [],
					reason: err?.message || 'error',
				});
			}
		}

		return { added, linked, skipped, rejected };
	}

	async createPublicJoinRequest(
		communityId: string,
		participantData: {
			firstName: string;
			lastName: string;
			email: string;
			cellPhone?: string;
			/** Cumpleaños opcional ('YYYY-MM-DD' o 'MM-DD'). Se ignora si no es real. */
			birthDate?: string;
		},
	) {
		const normalizedEmail = participantData.email.toLowerCase().trim();

		// Todo el flujo dentro de una transacción para serializar el check+insert
		// y evitar race conditions cuando dos requests llegan con el mismo email.
		// SQLite serializa transacciones a nivel de file lock.
		const result = await AppDataSource.transaction(async (manager) => {
			const memberRepoTx = manager.getRepository(CommunityMember);
			const participantRepoTx = manager.getRepository(Participant);

			// Re-check duplicado dentro de la transacción (más confiable que el check
			// del controller que está fuera del scope transaccional).
			const existing = await memberRepoTx
				.createQueryBuilder('member')
				.innerJoin('member.participant', 'participant')
				.where('member.communityId = :communityId', { communityId })
				.andWhere('LOWER(participant.email) = :email', { email: normalizedEmail })
				.getOne();

			if (existing) {
				const err = new Error('Already a member of this community');
				(err as any).code = 'ALREADY_MEMBER';
				throw err;
			}

			// 1. Crear participant
			const participant = participantRepoTx.create({
				firstName: participantData.firstName,
				lastName: participantData.lastName,
				email: normalizedEmail,
				cellPhone: participantData.cellPhone || '',
				retreatId: null,
				type: 'walker',
				id_on_retreat: 0,
				// Centinela de "sin fecha" — ver createCommunityMember.
				birthDate: new Date(BIRTH_DATE_SENTINEL),
				maritalStatus: 'O',
				street: 'N/A',
				houseNumber: 'N/A',
				postalCode: '00000',
				neighborhood: 'N/A',
				city: 'N/A',
				state: 'N/A',
				country: 'N/A',
				occupation: 'N/A',
				snores: false,
				hasMedication: false,
				hasDietaryRestrictions: false,
				sacraments: ['none'],
				emergencyContact1Name: 'N/A',
				emergencyContact1Relation: 'N/A',
				emergencyContact1CellPhone: participantData.cellPhone || 'N/A',
			});
			const savedParticipant = await participantRepoTx.save(participant);

			// G1: vincular Participant a User existente con mismo email (dentro de la TX)
			const userRepoTx = manager.getRepository(User);
			const matchingUser = await userRepoTx
				.createQueryBuilder('user')
				.where('LOWER(user.email) = :email', { email: normalizedEmail })
				.getOne();
			if (matchingUser) {
				await participantRepoTx.update(savedParticipant.id, { userId: matchingUser.id });
				savedParticipant.userId = matchingUser.id;
			}

			// 2. Add to community con state='pending_verification'.
			// El UNIQUE constraint (communityId, participantId) en BD es backup
			// si el check anterior falla (defensa en profundidad).
			let savedMember;
			try {
				const member = memberRepoTx.create({
					communityId,
					participantId: savedParticipant.id,
					state: 'pending_verification',
					// El cumpleaños es opcional en el formulario público; si viene mal
					// formado se descarta en silencio en vez de tumbar la solicitud.
					birthDate: normalizeBirthdayValue(participantData.birthDate),
				});
				savedMember = await memberRepoTx.save(member);
			} catch (dbErr: any) {
				if (
					dbErr?.code === 'SQLITE_CONSTRAINT' ||
					dbErr?.message?.includes('UNIQUE') ||
					dbErr?.message?.includes('unique')
				) {
					const err = new Error('Already a member of this community');
					(err as any).code = 'ALREADY_MEMBER';
					throw err;
				}
				throw dbErr;
			}

			// 3. Return member con participant
			return await memberRepoTx.findOne({
				where: { id: savedMember.id },
				relations: ['participant'],
			});
		});

		// 4. Notificar — fire-and-forget; un fallo de email NO debe romper la creación
		if (result?.participant) {
			this.notifyJoinRequest(communityId, result.participant).catch((err) => {
				console.error('[communityService] notifyJoinRequest failed:', err);
			});
		}

		return result;
	}

	/**
	 * Crea SOLICITUDES DE VINCULACIÓN pendientes con comunidades cuyo `contactEmail`
	 * coincide con `user.email`. NO otorga acceso automáticamente — el verdadero líder
	 * debe aceptar via link enviado al `contactEmail` original.
	 *
	 * SECURITY (Vuln 2 fix): el flujo previo creaba CommunityAdmin con `status='active'`
	 * y `acceptedAt=now` automáticamente al registrar el user — lo que permitía a un
	 * atacante tomar control de una comunidad ajena registrándose con el email del
	 * contacto público. Ahora se crea `status='pending'` con `invitationToken` y se
	 * envía email al `community.contactEmail` (NO al email del registro) con un link
	 * para aceptar. El user nunca obtiene acceso hasta que el verdadero líder confirme.
	 *
	 * Se invoca desde:
	 *  - `authController.register()` — cuando alguien crea cuenta con email matching.
	 *  - `approveCommunity()` — cuando se aprueba una comunidad y el User ya existe.
	 *
	 * Reglas de asignación al final del flujo (cuando se acepta el token):
	 *  - Si la comunidad NO tiene owner activo: el user es asignado como `owner`.
	 *  - Si la comunidad YA tiene otro owner activo: el user es asignado como `admin`.
	 *
	 * Devuelve el array de comunidades para las que se creó la solicitud pending.
	 */
	async linkUserToContactCommunities(user: User): Promise<Community[]> {
		if (!user?.email) return [];
		const normalizedEmail = user.email.toLowerCase().trim();

		const communities = await this.communityRepo
			.createQueryBuilder('community')
			.where('LOWER(community.contactEmail) = :email', { email: normalizedEmail })
			.andWhere('community.status IN (:...statuses)', { statuses: ['pending', 'active'] })
			.getMany();

		const linked: Community[] = [];
		for (const community of communities) {
			// Skip si ya es admin/owner (active o pending)
			const existing = await this.adminRepo.findOne({
				where: { communityId: community.id, userId: user.id },
			});
			if (existing) continue;

			// Role propuesto (se confirma al aceptar): owner si nadie activo, sino admin
			const hasOwner = await this.adminRepo.findOne({
				where: { communityId: community.id, role: 'owner', status: 'active' },
			});
			const role: 'owner' | 'admin' = hasOwner ? 'admin' : 'owner';

			// Token aleatorio de 32 bytes (256 bits) hexadecimal — no guessable
			const crypto = await import('crypto');
			const invitationToken = crypto.randomBytes(32).toString('hex');
			// 48h TTL (reducido desde 7 días como parte del hardening de Vuln 2):
			// reduce la ventana en que un atacante puede sentarse a esperar que el
			// dueño real haga click sin darse cuenta.
			const invitationExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);

			const adminRecord = this.adminRepo.create({
				communityId: community.id,
				userId: user.id,
				role,
				status: 'pending', // ← cambio crítico: ya no es 'active' automáticamente
				invitedBy: hasOwner?.userId || user.id,
				invitedAt: new Date(),
				invitationToken,
				invitationExpiresAt,
				// acceptedAt queda null hasta que el verdadero líder acepte
			});
			await this.adminRepo.save(adminRecord);
			linked.push(community);
		}

		// Notificar al CONTACT EMAIL (no al user) — fire-and-forget
		// Si Mallory registra con email ajeno, el email llega al líder real, no a ella.
		if (linked.length > 0) {
			this.notifyContactEmailOfLinkRequest(user, linked).catch((err) => {
				console.error('[communityService] notifyContactEmailOfLinkRequest failed:', err);
			});
		}

		return linked;
	}

	/**
	 * SECURITY (Vuln 2 fix): envía email al `community.contactEmail` (NO al user.email)
	 * con link para aceptar la vinculación. El asunto y body son intencionalmente
	 * claros: "Alguien con tu email se registró. Si fuiste tú, acepta. Si no, ignora."
	 *
	 * El link apunta al frontend, que lleva al user al flow estándar de
	 * `POST /communities/invitations/accept` con el token.
	 */
	async notifyContactEmailOfLinkRequest(
		user: User,
		communities: Community[],
	): Promise<void> {
		const emailService = new EmailService();
		if (!emailService.isSmtpConfigured()) return;
		const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';

		// Re-cargar admin records para obtener tokens
		const adminRecords = await this.adminRepo.find({
			where: {
				userId: user.id,
				communityId: In(communities.map((c) => c.id)),
				status: 'pending',
			},
		});
		const tokensByCommunity = new Map(adminRecords.map((a) => [a.communityId, a.invitationToken]));

		for (const community of communities) {
			const token = tokensByCommunity.get(community.id);
			if (!token || !community.contactEmail) continue;
			const acceptUrl = `${frontendUrl}/invitations/accept?token=${token}`;

			const tplBody = await this.renderTemplate(
				'COMMUNITY_LINK_REQUEST_CONFIRM',
				community.id,
				{
					userEmail: user.email,
					communityName: community.name,
					acceptUrl,
				},
			);
			const html = tplBody
				? this.wrapTemplateHtml(tplBody)
				: `
				<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
					<h2 style="color:#1c1917;margin-bottom:8px;">Solicitud de acceso a tu comunidad</h2>
					<p style="color:#57534e;margin:0 0 16px;">Alguien creó una cuenta en Retiros Emaús usando el correo <strong>${escapeHtml(user.email)}</strong> — el mismo correo registrado como contacto de <strong>${escapeHtml(community.name)}</strong>.</p>
					<p style="color:#57534e;margin:0 0 16px;">Si fuiste tú, haz click para tomar control de tu comunidad. Si no reconoces esta cuenta, ignora este correo: sin tu confirmación nadie obtiene acceso.</p>
					<div style="text-align:center;margin:24px 0;">
						<a href="${acceptUrl}" style="display:inline-block;padding:12px 32px;background:#1c1917;color:white;text-decoration:none;border-radius:8px;font-weight:500;">Aceptar y tomar control</a>
					</div>
					<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Este link expira en 7 días. Si no es válido, los coordinadores de Retiros Emaús pueden ayudarte manualmente.</p>
					<p style="color:#a8a29e;margin:8px 0 0;font-size:12px;">Retiros Emaús — Seguridad</p>
				</div>
			`.trim();

			try {
				await emailService.sendEmail({
					to: community.contactEmail,
					subject: `Confirma acceso a ${community.name}`,
					html,
				});
			} catch (err) {
				console.error('[notifyContactEmailOfLinkRequest] Failed:', err);
			}

			// ALSO notificar al owner activo (si existe y es distinto al contactEmail).
			// Defense-in-depth: si el contactEmail está comprometido o desactualizado,
			// el verdadero owner se entera de que hay una solicitud pending.
			const owner = await this.adminRepo.findOne({
				where: { communityId: community.id, role: 'owner', status: 'active' },
				relations: ['user'],
			});
			if (
				owner?.user?.email &&
				owner.user.email.toLowerCase() !== (community.contactEmail || '').toLowerCase()
			) {
				const ownerHtml = `
					<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
						<h2 style="color:#1c1917;margin-bottom:8px;">Aviso: solicitud pending en tu comunidad</h2>
						<p style="color:#57534e;margin:0 0 16px;">Alguien con correo <strong>${escapeHtml(user.email)}</strong> creó una cuenta en Retiros Emaús que coincide con el contacto registrado de tu comunidad <strong>${escapeHtml(community.name)}</strong>.</p>
						<p style="color:#57534e;margin:0 0 16px;">Se envió una solicitud de acceso pendiente al correo de contacto (<strong>${escapeHtml(community.contactEmail || '')}</strong>). Si esa persona acepta el link, obtendrá rol de <strong>${owner.user.email === community.contactEmail ? 'owner' : 'admin'}</strong> en la comunidad.</p>
						<p style="color:#57534e;margin:0 0 16px;">Si no reconoces esta cuenta o sospechas un intento de toma de control, contacta a soporte para revisar la solicitud antes de que sea aceptada.</p>
						<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Retiros Emaús — Seguridad</p>
					</div>
				`.trim();
				try {
					await emailService.sendEmail({
						to: owner.user.email,
						subject: `[Aviso] Solicitud pending en ${community.name}`,
						html: ownerHtml,
					});
				} catch (err) {
					console.error('[notifyContactEmailOfLinkRequest] owner alert failed:', err);
				}
			}
		}
	}

	/**
	 * Email de bienvenida cuando se vincula un user con sus comunidades.
	 * Fire-and-forget: errores no rompen el flujo.
	 */
	async notifyLeaderLinked(user: User, communities: Community[]): Promise<void> {
		if (!user.email || communities.length === 0) return;
		const emailService = new EmailService();
		if (!emailService.isSmtpConfigured()) return;

		const list = communities
			.map((c) => `<li><strong>${escapeHtml(c.name)}</strong>${c.status === 'pending' ? ' <em>(pendiente de aprobación)</em>' : ''}</li>`)
			.join('');

		const html = `
			<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
				<h2 style="color:#1c1917;margin-bottom:8px;">Hola ${escapeHtml(user.displayName || '')}</h2>
				<p style="color:#57534e;margin:0 0 16px;">Detectamos que tu correo coincide con el contacto registrado de las siguientes ${communities.length === 1 ? 'comunidad' : 'comunidades'}:</p>
				<ul style="color:#57534e;margin:0 0 16px;padding-left:20px;">${list}</ul>
				<p style="color:#57534e;margin:0 0 16px;">Ahora tienes acceso para gestionar${communities.length === 1 ? 'la' : 'las'} desde tu panel.</p>
				<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Retiros Emaús</p>
			</div>
		`.trim();

		try {
			await emailService.sendEmail({
				to: user.email,
				subject: `Acceso a ${communities.length === 1 ? 'tu comunidad' : 'tus comunidades'} en Emaús`,
				html,
			});
		} catch (err) {
			console.error('[notifyLeaderLinked] Failed:', err);
		}
	}

	/**
	 * Envía dos notificaciones cuando alguien hace una public join request:
	 *  1) A los admins activos de la comunidad (owner + admin)
	 *  2) Confirmación al solicitante
	 *
	 * Implementado fire-and-forget para que un fallo de SMTP no rompa el flujo
	 * de creación del miembro. Cada email tiene su propio try/catch.
	 */
	async notifyJoinRequest(communityId: string, participant: Participant): Promise<void> {
		const community = await this.communityRepo.findOne({ where: { id: communityId } });
		if (!community) return;

		const emailService = new EmailService();
		if (!emailService.isSmtpConfigured()) {
			console.warn('[notifyJoinRequest] SMTP no configurado, omitiendo emails');
			return;
		}

		// 1) Notificar a admins activos
		const admins = await this.adminRepo.find({
			where: { communityId, status: 'active' },
			relations: ['user'],
		});

		const adminEmails = admins
			.filter((a) => a.user?.email && (a.role === 'owner' || a.role === 'admin'))
			.map((a) => ({ email: a.user.email, name: a.user.displayName || a.user.email }));

		const requesterName = `${participant.firstName} ${participant.lastName}`.trim();
		const requesterPhone = participant.cellPhone || '—';

		const adminSubject = `Nueva solicitud para unirse a ${community.name}`;
		// Try DB template; fall back to inline HTML
		const tplBody = await this.renderTemplate('COMMUNITY_JOIN_REQUEST_ADMIN', community.id, {
			communityName: community.name,
			requesterName,
			requesterEmail: participant.email || '',
			requesterPhone,
		});
		const adminHtml = tplBody
			? this.wrapTemplateHtml(tplBody)
			: `
			<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
				<h2 style="color:#1c1917;margin-bottom:8px;">Nueva solicitud de unión</h2>
				<p style="color:#57534e;margin:0 0 24px;">Alguien quiere unirse a <strong>${escapeHtml(community.name)}</strong>.</p>
				<div style="background:#fafaf9;border:1px solid #e7e5e4;border-radius:12px;padding:20px;margin-bottom:24px;">
					<p style="margin:0 0 8px;"><strong>Nombre:</strong> ${escapeHtml(requesterName)}</p>
					<p style="margin:0 0 8px;"><strong>Email:</strong> <a href="mailto:${escapeHtml(participant.email)}" style="color:#8DAA91;">${escapeHtml(participant.email)}</a></p>
					<p style="margin:0;"><strong>Teléfono:</strong> ${escapeHtml(requesterPhone)}</p>
				</div>
				<p style="color:#57534e;margin:0 0 16px;font-size:14px;">El nuevo miembro fue agregado con estado <em>pendiente de verificación</em>. Ingresa al panel para revisarlo y aprobarlo.</p>
				<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Este correo se envió automáticamente desde Retiros Emaús.</p>
			</div>
		`.trim();

		for (const admin of adminEmails) {
			try {
				await emailService.sendEmail({
					to: admin.email,
					subject: adminSubject,
					html: adminHtml,
				});
			} catch (err) {
				console.error(`[notifyJoinRequest] Failed to email admin ${admin.email}:`, err);
			}
		}

		// 2) Confirmación al solicitante
		if (participant.email) {
			const requesterHtml = `
				<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
					<h2 style="color:#1c1917;margin-bottom:8px;">Gracias por tu interés, ${escapeHtml(participant.firstName)}</h2>
					<p style="color:#57534e;margin:0 0 16px;">Recibimos tu solicitud para unirte a <strong>${escapeHtml(community.name)}</strong>.</p>
					<p style="color:#57534e;margin:0 0 16px;">Los coordinadores de la comunidad fueron notificados y se pondrán en contacto contigo pronto en este correo o al teléfono que nos compartiste.</p>
					<div style="background:#fafaf9;border:1px solid #e7e5e4;border-radius:12px;padding:16px;margin:24px 0;">
						<p style="margin:0;color:#78716c;font-size:13px;">Si no enviaste esta solicitud, puedes ignorar este correo.</p>
					</div>
					<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Retiros Emaús</p>
				</div>
			`.trim();
			try {
				await emailService.sendEmail({
					to: participant.email,
					subject: `Recibimos tu solicitud — ${community.name}`,
					html: requesterHtml,
				});
			} catch (err) {
				console.error('[notifyJoinRequest] Failed to email requester:', err);
			}
		}
	}

	/**
	 * G2 del community membership journey: notifica al solicitante cuando su
	 * estado cambia desde `pending_verification` a otro estado.
	 *  - active_member → email de bienvenida con datos de próxima reunión
	 *  - no_answer / another_group / far_from_location / no_time / not_interested
	 *    → email cordial de seguimiento (informativo, no agresivo)
	 *  - wrong_contact_info / do_not_contact / paused → NO enviar email
	 *    (canal roto, lista negra, o pausa interna no debe notificarse)
	 *
	 * Fire-and-forget: errores se loguean pero no rompen el flujo de updateMemberState.
	 */
	async notifyMemberStateChange(
		member: CommunityMember & { participant?: Participant; community?: Community },
		previousState: string,
		newState: string,
	): Promise<void> {
		const participant = member.participant;
		const community = member.community;
		// Resolver el perfil efectivo (overlay > participant). El miembro
		// puede tener un nombre/email distinto al Participant en esta
		// comunidad — usar el del overlay para personalizar el email.
		const profile = resolveMemberProfile(member);
		const recipientEmail = profile.email;
		if (!recipientEmail || !community) return;

		// Estados donde el canal está roto o el contacto está explícitamente
		// vetado: no mandamos email aunque haya recipientEmail (puede estar mal).
		if ((EMAIL_SILENT_STATES as readonly string[]).includes(newState)) return;

		const emailService = new EmailService();
		if (!emailService.isSmtpConfigured()) return;

		const recipientName = profile.firstName;
		let subject: string;
		let bodyHtml: string;

		if (newState === 'active_member') {
			// Buscar próxima reunión para incluirla en el email de bienvenida
			const nextMeeting = await this.meetingRepo
				.createQueryBuilder('m')
				.where('m.communityId = :cid', { cid: community.id })
				.andWhere("m.startDate >= datetime('now')")
				.andWhere('(m.isRecurrenceTemplate = 0 OR m.isRecurrenceTemplate IS NULL)')
				.andWhere('(m.exceptionType IS NULL OR m.exceptionType != :cancelled)', {
					cancelled: 'cancelled',
				})
				.orderBy('m.startDate', 'ASC')
				.getOne();

			const meetingBlock = nextMeeting
				? `
				<div style="background:#fafaf9;border:1px solid #e7e5e4;border-radius:12px;padding:16px;margin:16px 0;">
					<p style="margin:0 0 4px;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:1px;color:#8DAA91;">Próxima reunión</p>
					<p style="margin:0;font-weight:500;">${escapeHtml(nextMeeting.title || 'Reunión')}</p>
					<p style="margin:4px 0 0;color:#78716c;font-size:13px;">${escapeHtml(new Date(nextMeeting.startDate).toLocaleString('es-MX', { dateStyle: 'full', timeStyle: 'short', timeZone: getCommunityTimezone(community) }))}</p>
				</div>`
				: '';

			subject = `¡Bienvenido a ${community.name}!`;
			const welcomeTpl = await this.renderTemplate(
				'COMMUNITY_MEMBER_APPROVED',
				community.id,
				{
					firstName: recipientName,
					communityName: community.name,
				},
			);
			bodyHtml = welcomeTpl
				? this.wrapTemplateHtml(welcomeTpl) + (meetingBlock ? `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:0 24px 24px;">${meetingBlock}</div>` : '')
				: `
				<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
					<h2 style="color:#1c1917;margin-bottom:8px;">¡Bienvenido, ${escapeHtml(recipientName)}!</h2>
					<p style="color:#57534e;margin:0 0 16px;">Los coordinadores de <strong>${escapeHtml(community.name)}</strong> aprobaron tu solicitud. Ya formas parte de la comunidad.</p>
					${meetingBlock}
					<p style="color:#57534e;margin:16px 0;">Te enviaremos avisos cuando haya reuniones próximas.</p>
					<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Retiros Emaús</p>
				</div>
			`.trim();
		} else {
			// Rechazo "suave" — no_answer, another_group, far_from_location
			subject = `Tu solicitud para ${community.name}`;
			bodyHtml = `
				<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
					<h2 style="color:#1c1917;margin-bottom:8px;">Hola ${escapeHtml(recipientName)}</h2>
					<p style="color:#57534e;margin:0 0 16px;">Los coordinadores de <strong>${escapeHtml(community.name)}</strong> revisaron tu solicitud y por el momento no pueden integrarte como miembro activo.</p>
					<p style="color:#57534e;margin:0 0 16px;">Si crees que es un error o quieres más información, contacta directamente a la comunidad respondiendo a este correo.</p>
					<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Retiros Emaús</p>
				</div>
			`.trim();
		}

		try {
			await emailService.sendEmail({
				to: recipientEmail,
				subject,
				html: bodyHtml,
			});
		} catch (err) {
			console.error('[notifyMemberStateChange] Failed:', err);
		}
	}

	/**
	 * G4 del community membership journey: devuelve las comunidades donde el user
	 * es `active_member` (no admin) con sus próximas reuniones reales (no plantillas).
	 *
	 * Match: `participant.userId = userId` AND `community_member.state = 'active_member'`.
	 * Por cada comunidad: hasta 3 próximas reuniones ordenadas por fecha ASC.
	 */
	async getMyCommunitiesWithMeetings(userId: string) {
		// Encontrar memberships activos del user
		const members = await this.memberRepo
			.createQueryBuilder('m')
			.innerJoinAndSelect('m.community', 'c')
			.innerJoin('m.participant', 'p')
			.where('p.userId = :userId', { userId })
			.andWhere('m.state = :state', { state: 'active_member' })
			.andWhere('c.status = :cs', { cs: 'active' })
			.getMany();

		// Para cada comunidad, próximas 3 reuniones (mezcla físicas + templates
		// expandidas a su próxima ocurrencia computada).
		const now = new Date();
		const result = [];
		for (const m of members) {
			const physical = await this.meetingRepo
				.createQueryBuilder('meeting')
				.where('meeting.communityId = :cid', { cid: m.community.id })
				.andWhere("meeting.startDate >= datetime('now')")
				.andWhere('(meeting.isRecurrenceTemplate IS NULL OR meeting.isRecurrenceTemplate = 0)')
				.andWhere('(meeting.exceptionType IS NULL OR meeting.exceptionType != :cancelled)', {
					cancelled: 'cancelled',
				})
				.orderBy('meeting.startDate', 'ASC')
				.getMany();

			const templates = await this.meetingRepo
				.createQueryBuilder('meeting')
				.where('meeting.communityId = :cid', { cid: m.community.id })
				.andWhere('meeting.isRecurrenceTemplate = 1')
				.andWhere('meeting.recurrenceFrequency IS NOT NULL')
				.getMany();

			// Computar próxima ocurrencia de cada template (skip si quedó en el pasado).
			const virtualInstances = templates
				.map((t) => {
					// Si el template tiene startDate >= now, usá ese como próxima ocurrencia.
					// Si está en el pasado, computá hacia adelante hasta encontrar una futura.
					let candidate = new Date(t.startDate);
					let safety = 365; // máx 1 año de saltos
					while (candidate < now && safety-- > 0) {
						const next = calculateNextOccurrence(
							candidate,
							(t.recurrenceFrequency || null) as 'daily' | 'weekly' | 'monthly' | null,
							t.recurrenceInterval ?? 1,
							t.recurrenceDayOfWeek ?? null,
							t.recurrenceDayOfMonth ?? null,
							getCommunityTimezone(m.community),
						);
						if (!next) break;
						candidate = next;
					}
					if (candidate < now) return null;
					return {
						id: t.id,
						title: t.title,
						description: t.description,
						startDate: candidate.toISOString(),
						endDate: null,
						isRecurrenceTemplate: true,
						isVirtualInstance: true,
						recurrenceFrequency: t.recurrenceFrequency,
					};
				})
				.filter(Boolean);

			const merged = [...physical, ...(virtualInstances as any[])].sort(
				(a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime(),
			);

			result.push({
				community: m.community,
				memberId: m.id,
				joinedAt: m.joinedAt,
				upcomingMeetings: merged.slice(0, 3),
			});
		}
		return result;
	}

	/**
	 * G3 del community membership journey: notifica por email a todos los miembros
	 * activos de la comunidad cuando se crea una reunión, incluyendo link al endpoint
	 * público de asistencia para que puedan confirmar.
	 *
	 * Fire-and-forget: errores se loguean pero no rompen el flujo. Se envía un email
	 * por destinatario (no BCC) para personalización futura.
	 */
	async notifyMembersOfMeeting(meetingId: string, expectedCommunityId?: string): Promise<void> {
		const meeting = await this.meetingRepo.findOne({ where: { id: meetingId } });
		if (!meeting) return;
		// No notificar si la ocurrencia fue cancelada — el correo mentiría sobre algo
		// que ya no va a pasar.
		if (meeting.exceptionType === 'cancelled') return;
		// Defense-in-depth: si el caller pasó el communityId esperado, validar que
		// el meeting realmente pertenece. Cierra cross-tenant aunque el middleware falle.
		if (expectedCommunityId && meeting.communityId !== expectedCommunityId) {
			const err = new Error('Meeting does not belong to the specified community');
			(err as any).code = 'MEETING_COMMUNITY_MISMATCH';
			throw err;
		}
		const community = await this.communityRepo.findOne({ where: { id: meeting.communityId } });
		if (!community) return;

		const emailService = new EmailService();
		if (!emailService.isSmtpConfigured()) return;

		// Todos los miembros están invitados a la reunión, así que el correo va a
		// todos los contactables. Solo se excluyen los estados de canal roto /
		// no-contactar (EMAIL_SILENT_STATES: wrong_contact_info, paused,
		// do_not_contact). Filtramos por email NO null (sea en overlay o en
		// participant) en SQL. El resolveMemberProfile en JS hace el coalesce final.
		const members = await this.memberRepo
			.createQueryBuilder('m')
			.innerJoinAndSelect('m.participant', 'p')
			.where('m.communityId = :cid', { cid: community.id })
			.andWhere('m.state NOT IN (:...silentStates)', { silentStates: [...EMAIL_SILENT_STATES] })
			// Excluir participantes con datos borrados (dataDeletedAt): su email quedó
			// anonimizado a deleted-<id>@local, que no es null pero no debe recibir nada.
			.andWhere('p.dataDeletedAt IS NULL')
			.andWhere(
				'((m.email IS NOT NULL AND m.email != \'\') OR (p.email IS NOT NULL AND p.email != \'\'))',
			)
			.getMany();

		if (members.length === 0) return;

		const attendanceToken = await this.ensureAttendanceToken(community.id, meeting.id);
		const attendanceLink = this.buildAttendanceSheetUrl(community.id, meeting.id, attendanceToken);
		const meetingDate = new Date(meeting.startDate).toLocaleString('es-MX', {
			dateStyle: 'full',
			timeStyle: 'short',
			timeZone: getCommunityTimezone(community),
		});

		const subject = `Próxima reunión de ${community.name}`;

		for (const member of members) {
			// Resolver perfil efectivo (overlay > participant) para personalizar el email.
			const profile = resolveMemberProfile(member);
			if (!profile.email) continue;

			const tplBody = await this.renderTemplate('COMMUNITY_MEETING_INVITATION', community.id, {
				firstName: profile.firstName,
				communityName: community.name,
				meetingTitle: meeting.title || 'Reunión',
				meetingDate,
				attendanceLink,
			});
			const html = tplBody
				? this.wrapTemplateHtml(tplBody)
				: `
				<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
					<h2 style="color:#1c1917;margin-bottom:8px;">Hola ${escapeHtml(profile.firstName)}</h2>
					<p style="color:#57534e;margin:0 0 16px;">Hay una nueva reunión programada en <strong>${escapeHtml(community.name)}</strong>:</p>
					<div style="background:#fafaf9;border:1px solid #e7e5e4;border-radius:12px;padding:20px;margin-bottom:24px;">
						<p style="margin:0 0 6px;font-weight:600;font-size:18px;">${escapeHtml(meeting.title || 'Reunión')}</p>
						<p style="margin:0 0 8px;color:#78716c;">${escapeHtml(meetingDate)}</p>
						${meeting.description ? `<p style="margin:8px 0 0;color:#57534e;font-size:14px;">${escapeHtml(meeting.description)}</p>` : ''}
					</div>
					<p style="margin:0 0 16px;">
						<a href="${attendanceLink}" style="display:inline-block;padding:12px 24px;background:#1c1917;color:white;text-decoration:none;border-radius:8px;font-weight:500;">Confirmar asistencia</a>
					</p>
					<p style="color:#a8a29e;margin:24px 0 0;font-size:12px;">Retiros Emaús — Comunidad ${escapeHtml(community.name)}</p>
				</div>
			`.trim();

			try {
				await emailService.sendEmail({ to: profile.email, subject, html });
			} catch (err) {
				console.error(`[notifyMembersOfMeeting] Failed to email ${profile.email}:`, err);
			}
		}
	}
}

// HTML-escape mínimo para campos de usuario inyectados en el template del email.
// Evita XSS en clientes de correo que renderizan HTML.
function escapeHtml(value: string | null | undefined): string {
	if (!value) return '';
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}
