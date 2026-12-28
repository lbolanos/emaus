import cron from 'node-cron';
import { In, LessThanOrEqual } from 'typeorm';
import { AppDataSource } from '../data-source';
import { MessageSequence } from '../entities/messageSequence.entity';
import { SequenceStep } from '../entities/sequenceStep.entity';
import { ScheduledMessage, type ScheduledMessageStatus } from '../entities/scheduledMessage.entity';
import { Participant } from '../entities/participant.entity';
import { RetreatParticipant } from '../entities/retreatParticipant.entity';
import { TableMesa } from '../entities/tableMesa.entity';
import { Responsability } from '../entities/responsability.entity';
import { ServiceTeam } from '../entities/serviceTeam.entity';
import { Retreat } from '../entities/retreat.entity';
import type { MessageRecipientTarget, MessageChannel } from '../entities/sequenceStep.entity';
import { MessageTemplate } from '../entities/messageTemplate.entity';
import { ParticipantCommunication } from '../entities/participantCommunication.entity';
import { ParticipantFollowUp } from '../entities/participantFollowUp.entity';
import { User } from '../entities/user.entity';
import { EmailService } from './emailService';
import { hydrateParticipantRetreatContext } from './participantRetreatHydration';
import { makeDateInTimezone } from '../utils/date.transformer';
import {
	buildServerRegistrationLink,
	convertHtmlToEmail,
	replaceAllVariables,
	type CommunityData,
	type TableData,
	type AssignmentsData,
	isPlaceholderBirthDate,
	findEmptyVariables,
} from '@repo/utils';
import { buildSantisimoInviteUrl } from '../utils/santisimoInviteToken';
import { buildPaymentReceiptLinkUrl } from '../utils/paymentReceiptLinkToken';
import { getMessageTemplateAudience, RESPONSABILITY_TYPE_LABELS, type ResponsabilityType } from '@repo/types';
import type { SequencePastStep, SequenceRunResult } from '@repo/types';
import { savedSegmentService } from './savedSegmentService';
import { assignmentDocumentsService } from './assignmentDocumentsService';
import { CommunityMember } from '../entities/communityMember.entity';
import { Community } from '../entities/community.entity';
import { EMAIL_SILENT_STATES } from './communityService';
import { getParticipantShirtOrderSummary } from './shirtReportService';
import { emitSequenceQueueChanged } from '../realtime';
import { findPalanqueroAssignments } from './responsabilityService';
import { DEFAULT_TEMPLATE_ORDER, findDefaultTemplateForType } from './messageTemplateService';
import { domainAuditService, DomainAuditAction } from './domainAuditService';

const DEFAULT_TZ = process.env.APP_TIMEZONE || 'America/Mexico_City';
/** Máximo de reintentos de envío de email ante fallo (SMTP transitorio). */
const MAX_ATTEMPTS = 3;

/**
 * Contexto `{participant.shirt*}`. Alias local del tipo que exporta
 * `shirtReportService.getParticipantShirtOrderSummary` — mismo shape,
 * usado también por el endpoint `GET /participants/:id/shirt-order` que
 * alimenta el envío manual (`MessageDialog.vue`/`BaseMessageTemplateModal.vue`).
 */
type ShirtOrderContext = { shirtOrderSummary: string; shirtCharge: number };
/**
 * Días de gracia tras el fin del retiro durante los cuales una secuencia
 * `days_after_retreat` sigue siendo relevante (cubre offsets razonables del
 * paso). Pasada esta ventana, el retiro se considera CERRADO para todos los
 * triggers. Configurable vía `SEQUENCE_AFTER_RETREAT_GRACE_DAYS`.
 */
const AFTER_RETREAT_GRACE_DAYS = Number(process.env.SEQUENCE_AFTER_RETREAT_GRACE_DAYS) || 30;

/**
 * M4: `{custom_message}` no es una variable del motor — es un hueco del flujo
 * manual (quien envía rellena el texto en el dialog antes de mandarlo). La
 * bandeja de WhatsApp no tiene paso de edición, así que despacharlo desde una
 * secuencia manda el marcador LITERAL (2026-10-01: un mensaje real salió con
 * "{custom_message}" en el cuerpo). La migración 20261003120000 reemplazó el
 * placeholder existente por una frase neutral — el guard detecta AMBOS
 * marcadores para que una plantilla migrada pero nunca personalizada tampoco
 * salga con la frase literal.
 */
const CUSTOM_MESSAGE_PLACEHOLDER = '{custom_message}';
const CUSTOM_MESSAGE_NEUTRAL_PHRASE = '«Escribe aquí tu mensaje personalizado»';
const CUSTOM_MESSAGE_SKIP_ERROR = `plantilla con ${CUSTOM_MESSAGE_PLACEHOLDER} (mensaje manual): edítala antes de usarla en secuencias`;

function hasManualPlaceholder(message: string): boolean {
	return (
		message.includes(CUSTOM_MESSAGE_PLACEHOLDER) || message.includes(CUSTOM_MESSAGE_NEUTRAL_PHRASE)
	);
}

/** Paso recibido al crear/editar; `id` presente ⇒ paso existente (se conserva). */
type StepSyncInput = {
	id?: string;
	stepOrder?: number;
	offsetDays?: number;
	sendHour?: number;
	templateType: string;
	// M3: plantilla específica del paso (gana sobre templateType). Opcional para
	// no romper llamadores que siguen mandando solo el tipo (globales, API vieja).
	templateId?: string | null;
	channel: MessageChannel;
	recipientTarget?: MessageRecipientTarget;
	recipientResponsibility?: string | null;
	condition?: Record<string, unknown> | null;
};

/** Payload normalizado que syncSteps escribe en cada paso. */
type StepWriteData = {
	stepOrder: number;
	offsetDays: number;
	sendHour: number;
	templateType: string;
	templateId: string | null;
	channel: MessageChannel;
	recipientTarget: MessageRecipientTarget;
	recipientResponsibility: string | null;
	condition: Record<string, unknown> | null;
};

/**
 * JSON con claves ordenadas recursivamente: comparación semántica de objetos
 * (la `condition` del paso) sin depender del orden de inserción de claves.
 */
function stableJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, v]) => v !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`);
	return `{${entries.join(',')}}`;
}

/** ¿El payload del editor cambia algo respecto a la fila existente? (#7) */
function stepPayloadChanged(current: SequenceStep, data: StepWriteData): boolean {
	return (
		current.stepOrder !== data.stepOrder ||
		current.offsetDays !== data.offsetDays ||
		current.sendHour !== data.sendHour ||
		current.templateType !== data.templateType ||
		(current.templateId ?? null) !== data.templateId ||
		current.channel !== data.channel ||
		(current.recipientTarget ?? 'participant') !== data.recipientTarget ||
		(current.recipientResponsibility ?? null) !== data.recipientResponsibility ||
		stableJson(current.condition ?? null) !== stableJson(data.condition)
	);
}

/**
 * Violación de la máquina de transiciones de un scheduled message. El
 * controller la traduce a HTTP 409: el conflicto es de estado, no de sintaxis
 * (400) ni de permisos (403) — el mensaje EXISTE pero ya no está en un estado
 * desde el que la acción tenga sentido.
 */
export class InvalidTransitionError extends Error {
	constructor(current: ScheduledMessageStatus, action: string, allowed: ScheduledMessageStatus[]) {
		super(
			`Transición inválida: no se puede ${action} un mensaje en estado '${current}'` +
				(allowed.length ? ` (válido desde: ${allowed.join(', ')})` : ''),
		);
		this.name = 'InvalidTransitionError';
	}
}

/** Componentes calendario UTC de un Date (para fechas almacenadas a medianoche UTC). */
function ymdUtc(date: Date): { y: number; m0: number; d: number } {
	const dt = new Date(date);
	return { y: dt.getUTCFullYear(), m0: dt.getUTCMonth(), d: dt.getUTCDate() };
}

/** The later of two instants; null/invalid ones are ignored. */
function latestDate(...dates: Array<Date | string | null | undefined>): Date | null {
	let latest: Date | null = null;
	for (const value of dates) {
		if (!value) continue;
		const d = new Date(value);
		if (Number.isNaN(d.getTime())) continue;
		if (!latest || d.getTime() > latest.getTime()) latest = d;
	}
	return latest;
}

/** Componentes calendario en una timezone (para instantes reales como createdAt). */
function ymdInTz(date: Date, tz: string): { y: number; m0: number; d: number } {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone: tz,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).formatToParts(new Date(date));
	const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
	return { y: get('year'), m0: get('month') - 1, d: get('day') };
}

/** Suma `delta` días a un día calendario, devolviendo el nuevo día calendario. */
function addDays(y: number, m0: number, d: number, delta: number): { y: number; m0: number; d: number } {
	const dt = new Date(Date.UTC(y, m0, d) + delta * 86400000);
	return { y: dt.getUTCFullYear(), m0: dt.getUTCMonth(), d: dt.getUTCDate() };
}

/**
 * Motor de secuencias de mensajes (drip CRM).
 *
 * - Enrola participantes elegibles de cada secuencia activa y programa cada paso
 *   (idempotente vía unique (stepId, participantId, occurrenceYear): birthday
 *   dispara una vez por año, el resto una sola vez en la vida).
 * - Procesa los mensajes vencidos: EMAIL se envía solo (desatendido) y se
 *   registra; WHATSAPP pasa a `queued` (bandeja de pendientes) para que el
 *   coordinador lo despache desde su propia cuenta.
 *
 * Reutiliza el patrón de cron de `santisimoReminderService`.
 */
export class MessageSequenceService {
	private static instance: MessageSequenceService;
	private isRunning = false;
	private emailService = new EmailService();

	public static getInstance(): MessageSequenceService {
		if (!MessageSequenceService.instance) {
			MessageSequenceService.instance = new MessageSequenceService();
		}
		return MessageSequenceService.instance;
	}

	public startScheduledTasks(): void {
		if (this.isRunning) {
			console.log('Message sequence service already running');
			return;
		}
		// Cada hora: enrolar nuevos + procesar vencidos.
		cron.schedule('0 * * * *', async () => {
			try {
				await this.runEngineCycle();
			} catch (err) {
				console.error('❌ Error in message sequence service:', err);
			}
		});
		this.isRunning = true;
		console.log('✅ Message sequence service scheduled tasks started');
	}

	private resolveTz(retreat: Retreat | undefined | null): string {
		return retreat?.timezone || (retreat as any)?.house?.timezone || DEFAULT_TZ;
	}

	/**
	 * M3: plantilla que corresponde a un paso. `step.templateId` gana SIEMPRE
	 * que apunte a una plantilla del retiro correcto; si no (ausente, borrada o
	 * de otro retiro), fallback por (retreatId, templateType) con `createdAt`
	 * ASC — determinista, el mismo criterio del backfill de la migración y del
	 * batch de processDue. Esa doble validación es la que vuelve alcanzable una
	 * plantilla nueva que comparte tipo con una vieja (incidente "Ultimo
	 * Prendas", 2026-10-01) sin romper pasos históricos cuyo tipo ya no existe.
	 */
	private async resolveTemplateForStep(
		retreatId: string,
		step: Pick<SequenceStep, 'templateId' | 'templateType'> | null | undefined,
	): Promise<MessageTemplate | null> {
		if (step?.templateId) {
			const byId = await AppDataSource.getRepository(MessageTemplate).findOne({
				where: { id: step.templateId, retreatId },
			});
			if (byId) return byId;
		}
		if (!step?.templateType) return null;
		// M6: the type's "predeterminada" first, else the oldest.
		return findDefaultTemplateForType(retreatId, step.templateType);
	}

	/**
	 * M3: resolución de `templateName` en LOTE para listados (bandeja,
	 * programados) — misma semántica que `resolveTemplateForStep` pero con una
	 * sola consulta por retiro: id del paso gana, fallback por tipo con
	 * `createdAt` ASC (la primera fila insertada con esa clave de mapa).
	 */
	private async buildTemplateNameMaps(
		retreatId: string,
	): Promise<{
		resolve: (step: SequenceStep | null | undefined, templateType: string) => string | null;
	}> {
		// createdAt ASC: al poblar el map por tipo, la PRIMERA plantilla del tipo
		// es la que gana (misma determinación que el fallback individual).
		// M6: the default goes first, so it wins the per-type slot.
		const templates = await AppDataSource.getRepository(MessageTemplate).find({
			where: { retreatId },
			order: DEFAULT_TEMPLATE_ORDER,
		});
		const nameById = new Map(templates.map((t) => [t.id, t.name]));
		const firstNameByType = new Map<string, string>();
		for (const t of templates) {
			if (!firstNameByType.has(t.type)) firstNameByType.set(t.type, t.name);
		}
		return {
			resolve: (step, templateType) =>
				(step?.templateId ? nameById.get(step.templateId) : undefined) ??
				firstNameByType.get(templateType) ??
				null,
		};
	}

	/**
	 * ¿El retiro ya cerró su ventana de relevancia para esta secuencia?
	 *
	 * Esta es la salvaguarda contra el "backfill" al activar una secuencia: un
	 * retiro que ya terminó no debe disparar bienvenidas, recordatorios previos
	 * ni cumpleaños — esos mensajes son puramente históricos. El discriminador
	 * correcto es el FIN DEL RETIRO, no "hace cuántos días venció el paso" (un
	 * registro tardío en un retiro AÚN futuro es un catch-up legítimo y debe
	 * enviarse).
	 *
	 * - Triggers previos / al alta (`participant_created`, `days_before_retreat`,
	 *   `birthday`): cierran al terminar el último día del retiro.
	 * - `days_after_retreat`: cierran tras `AFTER_RETREAT_GRACE_DAYS` días del fin
	 *   (esos mensajes nacen para enviarse después).
	 *
	 * Si el retiro no tiene `endDate`, no podemos afirmar que cerró → `false`.
	 */
	public isRetreatClosed(
		retreat: Retreat | undefined | null,
		trigger: MessageSequence['trigger'] | undefined,
		now: Date = new Date(),
	): boolean {
		if (!retreat?.endDate) return false;
		// TZ-aware: el retiro vive todo su último día EN SU PROPIA ZONA, no en UTC.
		// endDate se almacena a medianoche UTC del día de fin → leer sus componentes
		// calendario en UTC (Regla N°3) y construir el instante de cierre como la
		// medianoche —en la zona del retiro— del día siguiente al último relevante.
		// Sumar 86_400_000 ms en epoch cerraría el retiro 6 h antes en CDMX (UTC-6).
		const tz = this.resolveTz(retreat);
		const graceDays = trigger === 'days_after_retreat' ? AFTER_RETREAT_GRACE_DAYS : 0;
		const end = ymdUtc(retreat.endDate);
		const close = addDays(end.y, end.m0, end.d, graceDays + 1);
		const closeAt = makeDateInTimezone(close.y, close.m0, close.d, 0, 0, tz);
		return now.getTime() >= closeAt.getTime();
	}

	/**
	 * Calcula el instante UTC en que debe enviarse un paso a un participante,
	 * según el trigger de la secuencia y el desfase del paso.
	 */
	public computeScheduledFor(
		trigger: MessageSequence['trigger'],
		step: Pick<SequenceStep, 'offsetDays' | 'sendHour'>,
		participant: Participant,
		retreat: Retreat,
		joinedRetreatAt?: Date | null,
	): Date | null {
		const tz = this.resolveTz(retreat);
		let base: { y: number; m0: number; d: number };
		let delta = 0;

		switch (trigger) {
			case 'participant_created': {
				// The anchor is when the person joined THIS retreat. A returning
				// person keeps the global record of their first registration, so
				// `registrationDate` alone put their welcome months in the past and
				// the anti-retroactive guard dropped it (Veracruz XXIV, 2026-12-19).
				const anchor = latestDate(participant.registrationDate, joinedRetreatAt);
				if (!anchor) return null;
				base = ymdInTz(anchor, tz);
				delta = step.offsetDays; // días DESPUÉS del alta
				break;
			}
			case 'days_before_retreat': {
				if (!retreat.startDate) return null;
				base = ymdUtc(retreat.startDate);
				delta = -step.offsetDays; // días ANTES del inicio
				break;
			}
			case 'days_after_retreat': {
				if (!retreat.endDate) return null;
				base = ymdUtc(retreat.endDate);
				delta = step.offsetDays; // días DESPUÉS del fin
				break;
			}
			case 'birthday': {
				if (!participant.birthDate) return null;
				// La columna es NOT NULL, así que quien nunca dio su fecha lleva el
				// centinela (`BIRTH_DATE_SENTINEL`, que pone `createCommunityMember`).
				// Sin este guard, una secuencia de cumpleaños sobre el padrón agenda a
				// TODOS esos miembros el mismo día y sale un envío masivo sincronizado.
				// `!birthDate` no lo detecta: el centinela es una fecha válida.
				if (isPlaceholderBirthDate(participant.birthDate, participant.registrationDate)) {
					return null;
				}
				const bd = ymdUtc(participant.birthDate);
				const todayY = ymdInTz(new Date(), tz).y;
				// Próxima ocurrencia del cumpleaños (este año o el siguiente).
				let year = todayY;
				const thisYear = makeDateInTimezone(year, bd.m0, bd.d, step.sendHour, 0, tz);
				if (thisYear.getTime() < Date.now()) year += 1;
				base = { y: year, m0: bd.m0, d: bd.d };
				delta = step.offsetDays;
				break;
			}
			default:
				return null;
		}

		const shifted = addDays(base.y, base.m0, base.d, delta);
		return makeDateInTimezone(shifted.y, shifted.m0, shifted.d, step.sendHour, 0, tz);
	}

	/**
	 * When each participant joined the retreat, by participant id: the sign-up
	 * (`retreat_participants.createdAt`) or, for someone who was on the waiting
	 * list, when they got their place. Cancelled rows count too: a segment may
	 * include them, and their join date is still the right anchor.
	 */
	private async getRetreatJoinDates(retreatId: string, participantId?: string): Promise<Map<string, Date>> {
		const where: Record<string, unknown> = { retreatId };
		if (participantId) where.participantId = participantId;
		const rows = await AppDataSource.getRepository(RetreatParticipant).find({
			where,
			select: ['participantId', 'createdAt', 'leftWaitingListAt'],
		});
		const map = new Map<string, Date>();
		for (const row of rows) {
			const joinedAt = latestDate(row.createdAt, row.leftWaitingListAt);
			if (row.participantId && joinedAt) map.set(row.participantId, joinedAt);
		}
		return map;
	}

	/**
	 * Guard anti-retroactivo del ENROLAMIENTO (M2): ¿materializaría este paso
	 * con una fecha que ya pasó? A diferencia de `isRetreatClosed` (que mira
	 * la ventana completa del retiro), esto opera por-fila sobre la fecha
	 * calculada, en la TZ del retiro.
	 *
	 * - `days_before_retreat` / `days_after_retreat`: el ancla es el retiro →
	 *   la fecha es LA MISMA para todos los participantes. Una fecha pasada al
	 *   materializar no es catch-up de nadie: es la secuencia activándose
	 *   tarde o con un offset roto, y encolarla en masa repite los incidentes
	 *   de palancas (2026-09-13) y prendas (2026-10-01). Se suprime todo lo
	 *   anterior a hoy; "hoy" sí materializa.
	 * - `participant_created`: el ancla es el alta de CADA participante, así
	 *   que una fecha pasada SÍ puede ser catch-up legítimo de inscripción
	 *   tardía. Se toleran hasta 2 días de rezago.
	 * - `birthday`: nunca — `computeScheduledFor` ya elige la próxima
	 *   ocurrencia futura.
	 */
	public isRetroactiveAtEnroll(
		trigger: MessageSequence['trigger'],
		scheduledFor: Date,
		now: Date,
		tz: string,
	): boolean {
		const today = ymdInTz(now, tz);
		switch (trigger) {
			case 'days_before_retreat':
			case 'days_after_retreat': {
				const startOfToday = makeDateInTimezone(today.y, today.m0, today.d, 0, 0, tz);
				return scheduledFor.getTime() < startOfToday.getTime();
			}
			case 'participant_created': {
				const cutoff = addDays(today.y, today.m0, today.d, -2);
				const cutoffAt = makeDateInTimezone(cutoff.y, cutoff.m0, cutoff.d, 0, 0, tz);
				return scheduledFor.getTime() < cutoffAt.getTime();
			}
			default:
				return false;
		}
	}

	/**
	 * Una corrida del motor (el cron horario): enrola + procesa y deja en la
	 * auditoría de dominio UN evento agregado por retiro tocado
	 * (`message_sequence.cron_run`, actor nulo + `{ system: true }`). Así el
	 * visor del retiro distingue "lo mandó el motor" de "lo mandó una persona"
	 * (incidente Buen Despacho 2026-10-06). Retiros sin actividad en la corrida
	 * no generan fila.
	 */
	public async runEngineCycle(now: Date = new Date()): Promise<void> {
		const createdPerRetreat = new Map<string, number>();
		const processedPerRetreat = new Map<string, number>();
		const failedPerRetreat = new Map<string, number>();
		const enrolled = await this.enrollAll(now, createdPerRetreat);
		const processed = await this.processDue(
			now,
			undefined,
			undefined,
			processedPerRetreat,
			failedPerRetreat,
		);
		console.log(`⏰ Sequences: enrolled ${enrolled}, processed ${processed}`);
		// Fallos también son actividad: un retiro cuyos 40 envíos revientan
		// debe quedar en el registro — es justo la pregunta forense.
		for (const retreatId of new Set([
			...createdPerRetreat.keys(),
			...processedPerRetreat.keys(),
			...failedPerRetreat.keys(),
		])) {
			void domainAuditService.log({
				action: DomainAuditAction.MESSAGE_SEQUENCE_CRON_RUN,
				resourceType: 'message_sequence',
				resourceId: null,
				retreatId,
				actorUserId: null,
				metadata: {
					system: true,
					enrolled: createdPerRetreat.get(retreatId) ?? 0,
					processed: processedPerRetreat.get(retreatId) ?? 0,
					failed: failedPerRetreat.get(retreatId) ?? 0,
				},
			});
		}
	}

	/**
	 * Enrola participantes elegibles en todas las secuencias activas. El mapa
	 * opcional acumula las filas creadas por retiro (para el agregado de
	 * `runEngineCycle`; no cambia el comportamiento cuando se omite).
	 */
	public async enrollAll(
		now: Date = new Date(),
		createdPerRetreat?: Map<string, number>,
	): Promise<number> {
		const sequences = await AppDataSource.getRepository(MessageSequence).find({
			where: { isActive: true },
			relations: ['steps'],
		});
		let created = 0;
		for (const seq of sequences) {
			const n = await this.enrollSequence(seq, now);
			created += n;
			if (n > 0 && createdPerRetreat) {
				createdPerRetreat.set(seq.retreatId, (createdPerRetreat.get(seq.retreatId) ?? 0) + n);
			}
		}
		return created;
	}

	/** Enrola los participantes elegibles de una secuencia (idempotente). */
	public async enrollSequence(seq: MessageSequence, now: Date = new Date()): Promise<number> {
		return (await this.enrollSequenceDetailed(seq, now)).created;
	}

	/**
	 * `enrollSequence` plus M5: reports the past-dated steps the M2 guard left
	 * unscheduled, so the manual "Ejecutar" can ask the coordinator instead of
	 * dropping them silently. Steps listed in `sendNowStepIds` (the
	 * coordinator's confirmation) are scheduled for `now` instead of skipped.
	 * The hourly cron never passes it: automatic runs keep the guard intact.
	 */
	public async enrollSequenceDetailed(
		seq: MessageSequence,
		now: Date = new Date(),
		sendNowStepIds: ReadonlySet<string> = new Set(),
	): Promise<{ created: number; pastSteps: SequencePastStep[] }> {
		const none = { created: 0, pastSteps: [] };
		// Sólo pasos vivos: los archivados ya no enrolan (B4). El filtro cubre
		// ambas vías — la carga fresca y unos `seq.steps` hidratados sin filtro.
		const steps = (
			seq.steps?.length
				? seq.steps
				: await AppDataSource.getRepository(SequenceStep).find({
						where: { sequenceId: seq.id, isArchived: false },
					})
		).filter((s) => !s.isArchived);
		if (!steps.length) return none;

		const retreat = await AppDataSource.getRepository(Retreat).findOne({
			where: { id: seq.retreatId },
			relations: ['house'],
		});
		if (!retreat) return none;

		// Salvaguarda anti-backfill: si el retiro ya cerró su ventana para este
		// trigger, no materializar nada. Evita que activar/desplegar una secuencia
		// dispare mensajes (bienvenidas, recordatorios) de retiros ya terminados.
		// Applies to confirmed steps too: a closed retreat is never caught up.
		if (this.isRetreatClosed(retreat, seq.trigger, now)) return none;

		// Participantes elegibles. Si la secuencia tiene un segmento, se evalúa en
		// vivo (audiencia dinámica). Si no, se usa la audiencia base por type. La
		// fuente per-retiro de type/isCancelled es `retreat_participants`.
		let participants: Participant[];
		if (seq.segmentId) {
			const segment = await savedSegmentService.findById(seq.segmentId);
			participants = segment
				? await savedSegmentService.evaluateFilters(seq.retreatId, segment.filters)
				: [];
		} else if (seq.audience === 'table_leaders') {
			participants = await this.getTableLeaders(seq.retreatId);
		} else if (seq.audience === 'responsables') {
			participants = await this.getResponsibleParticipants(seq.retreatId);
		} else if (seq.audience === 'community_roster') {
			participants = await this.getCommunityRoster(retreat);
		} else {
			const rpWhere: Record<string, unknown> = { retreatId: seq.retreatId, isCancelled: false };
			if (seq.audience === 'walker') rpWhere.type = 'walker';
			else if (seq.audience === 'server') rpWhere.type = In(['server', 'partial_server']);
			const rps = await AppDataSource.getRepository(RetreatParticipant).find({
				where: rpWhere,
				relations: ['participant'],
			});
			participants = rps.map((rp) => rp.participant).filter((p): p is Participant => !!p);
		}
		// Opt-out: nunca enrolar a quien está en la lista de no-contacto.
		participants = participants.filter((p) => !p.doNotContact);
		if (!participants.length) return none;

		const joinedAt =
			seq.trigger === 'participant_created'
				? await this.getRetreatJoinDates(seq.retreatId)
				: new Map<string, Date>();

		// Set de claves ya programadas → idempotencia. Para birthday la clave
		// incluye el año agendado (#1): el mismo paso puede volver a disparar
		// el año siguiente; para el resto de triggers (occurrenceYear = 0)
		// sigue siendo una sola vez en la vida.
		const tz = this.resolveTz(retreat);
		const isBirthday = seq.trigger === 'birthday';
		const existing = await AppDataSource.getRepository(ScheduledMessage).find({
			where: { sequenceId: seq.id },
			select: ['stepId', 'participantId', 'occurrenceYear'],
		});
		const seen = new Set(
			existing.map((e) =>
				e.occurrenceYear
					? `${e.stepId}:${e.participantId}:${e.occurrenceYear}`
					: `${e.stepId}:${e.participantId}`,
			),
		);

		const repo = AppDataSource.getRepository(ScheduledMessage);
		const toCreate: ScheduledMessage[] = [];
		let suppressed = 0;
		const pastByStep = new Map<string, { step: SequenceStep; count: number; scheduledFor: Date }>();
		for (const participant of participants) {
			for (const step of steps) {
				const scheduledFor = this.computeScheduledFor(
					seq.trigger,
					step,
					participant,
					retreat,
					joinedAt.get(participant.id),
				);
				if (!scheduledFor) continue;
				// Año de la ocurrencia EN LA TZ DEL RETIRO (la misma en la que
				// computeScheduledFor construyó la fecha): es la parte de la
				// clave que habilita un envío por cumpleaños.
				const occurrenceYear = isBirthday ? ymdInTz(scheduledFor, tz).y : 0;
				const key = occurrenceYear
					? `${step.id}:${participant.id}:${occurrenceYear}`
					: `${step.id}:${participant.id}`;
				// Checked before the guard so the past-step count only includes
				// people who still lack the message (e.g. not an already-sent one).
				if (seen.has(key)) continue;
				let sendAt = scheduledFor;
				// M2: guard anti-retroactivo. SIN filas `skipped` a propósito:
				// la UQ (stepId, participantId, occurrenceYear) las volvería
				// permanentes y bloquearía el re-enrol tras corregir el offset
				// (misma razón del DELETE de `updateSequence`). La visibilidad
				// la da el editor (fecha del paso en ámbar).
				if (this.isRetroactiveAtEnroll(seq.trigger, scheduledFor, now, tz)) {
					if (!sendNowStepIds.has(step.id)) {
						suppressed++;
						const past = pastByStep.get(step.id);
						if (!past) pastByStep.set(step.id, { step, count: 1, scheduledFor });
						else {
							past.count++;
							if (scheduledFor < past.scheduledFor) past.scheduledFor = scheduledFor;
						}
						continue;
					}
					// M5: confirmed by the coordinator from "Ejecutar" — send it
					// now; its original date already passed.
					sendAt = now;
				}
				toCreate.push(
					repo.create({
						sequenceId: seq.id,
						stepId: step.id,
						participantId: participant.id,
						retreatId: seq.retreatId,
						channel: step.channel,
						templateType: step.templateType,
						recipientTarget: step.recipientTarget ?? "participant",
						scheduledFor: sendAt,
						occurrenceYear,
						status: 'pending',
					}),
				);
			}
		}
		if (toCreate.length) await repo.save(toCreate);
		if (suppressed) {
			console.warn(
				`⏭️ Sequences: ${suppressed} mensaje(s) retroactivo(s) suprimido(s) al enrolar "${seq.name}" (${seq.id}) — fecha de paso en el pasado; el editor la marca en ámbar.`,
			);
		}
		const pastSteps: SequencePastStep[] = [...pastByStep.values()]
			.sort((a, b) => a.step.stepOrder - b.step.stepOrder)
			.map(({ step, count, scheduledFor }) => ({
				sequenceId: seq.id,
				sequenceName: seq.name,
				stepId: step.id,
				stepOrder: step.stepOrder,
				channel: step.channel,
				scheduledFor: scheduledFor.toISOString(),
				count,
			}));
		return { created: toCreate.length, pastSteps };
	}

	/**
	 * Procesa los mensajes vencidos (status pending, scheduledFor <= now).
	 * EMAIL: envía y registra. WHATSAPP: encola para despacho asistido.
	 * @returns número de mensajes procesados (enviados o encolados).
	 */
	/**
	 * Resuelve el destinatario de un envío. Para `participant`/`emergencyContact*`
	 * usa los datos del propio participante. Para `inviter`/`responsibility` busca
	 * a OTRA persona del retiro (el servidor invitador o el titular de una
	 * responsabilidad) y devuelve SU contacto, dejando las variables
	 * `{participant.*}` apuntando al participante enrolado (contactKey undefined).
	 */
	private async resolveRecipient(
		participant: Participant,
		target: MessageRecipientTarget,
		retreatId: string,
		recipientResponsibility?: string | null,
	): Promise<{ email?: string | null; phone?: string | null; name: string; contactKey?: string }> {
		if (target === 'emergencyContact1') {
			return {
				email: participant.emergencyContact1Email,
				phone: participant.emergencyContact1CellPhone,
				name: participant.emergencyContact1Name || '',
				contactKey: 'emergencyContact1',
			};
		}
		if (target === 'emergencyContact2') {
			return {
				email: participant.emergencyContact2Email,
				phone: participant.emergencyContact2CellPhone,
				name: participant.emergencyContact2Name || '',
				contactKey: 'emergencyContact2',
			};
		}
		if (target === 'inviter') {
			// El contacto del invitador vive en el propio participante.
			const email = participant.inviterEmail || null;
			let phone =
				participant.inviterCellPhone ||
				participant.inviterHomePhone ||
				participant.inviterWorkPhone ||
				null;
			// Si no hay teléfono pero sí email, ubicar al servidor por ese email.
			if (!phone && email) {
				const byEmail = await AppDataSource.getRepository(Participant).findOne({ where: { email } });
				phone = byEmail?.cellPhone || null;
			}
			return {
				email,
				phone,
				name: participant.invitedBy || '', // nickname del invitador
				contactKey: 'inviter', // {participant.recipientName}/{participant.inviter*} → invitador
			};
		}
		if (target === 'tableLeader') {
			const leader = await this.getParticipantTableLeader(participant.id, retreatId);
			return {
				email: leader?.email,
				phone: this.pickPhone(leader),
				name: leader ? `${leader.firstName || ''} ${leader.lastName || ''}`.trim() : '',
				contactKey: undefined,
			};
		}
		if (target === 'responsibility') {
			const holder = recipientResponsibility
				? await this.getResponsibilityHolder(retreatId, recipientResponsibility)
				: null;
			return {
				email: holder?.email,
				phone: this.pickPhone(holder),
				name: holder ? `${holder.firstName || ''} ${holder.lastName || ''}`.trim() : '',
				contactKey: undefined,
			};
		}
		return {
			email: participant.email,
			phone: this.pickPhone(participant),
			name: `${participant.firstName || ''} ${participant.lastName || ''}`.trim(),
			contactKey: undefined,
		};
	}

	/** Teléfono de un participante con fallback celular → casa → trabajo. */
	private pickPhone(p?: Participant | null): string | null {
		return p?.cellPhone || p?.homePhone || p?.workPhone || null;
	}

	/** Motivo legible cuando el destinatario indirecto no existe para el participante. */
	private missingRecipientReason(target: MessageRecipientTarget): string {
		switch (target) {
			case 'inviter':
				return 'el caminante no registró invitador';
			case 'tableLeader':
				return 'sin líder/colíder de mesa asignado';
			case 'responsibility':
				return 'sin titular para la responsabilidad';
			case 'emergencyContact1':
				return 'sin contacto de emergencia 1';
			case 'emergencyContact2':
				return 'sin contacto de emergencia 2';
			default:
				return 'destinatario no disponible';
		}
	}

	/** Líder (o colíder) de la mesa a la que está asignado el participante enrolado. */
	private async getParticipantTableLeader(
		participantId: string,
		retreatId: string,
	): Promise<Participant | null> {
		const rp = await AppDataSource.getRepository(RetreatParticipant).findOne({
			where: { participantId, retreatId },
		});
		if (!rp?.tableId) return null;
		const table = await AppDataSource.getRepository(TableMesa).findOne({ where: { id: rp.tableId } });
		const leaderId = table?.liderId || table?.colider1Id || table?.colider2Id;
		if (!leaderId) return null;
		return AppDataSource.getRepository(Participant).findOne({ where: { id: leaderId } });
	}

	/**
	 * Arma el contexto `table.*` para un líder/colíder: su mesa + roster de
	 * caminantes (con teléfonos y contactos de emergencia), para resolver las
	 * variables del briefing (`{table.name}`, `{table.walkersRoster}`, etc.).
	 * Devuelve null si el participante no lidera ninguna mesa.
	 */
	private async buildTableData(leaderId: string, retreatId: string): Promise<TableData | null> {
		const table = await AppDataSource.getRepository(TableMesa).findOne({
			where: [
				{ retreatId, liderId: leaderId },
				{ retreatId, colider1Id: leaderId },
				{ retreatId, colider2Id: leaderId },
			],
		});
		if (!table) return null;
		const pRepo = AppDataSource.getRepository(Participant);
		const nameOf = async (id?: string | null): Promise<string> => {
			if (!id) return '';
			const p = await pRepo.findOne({ where: { id } });
			return p ? `${p.firstName || ''} ${p.lastName || ''}`.trim() : '';
		};
		const rps = await AppDataSource.getRepository(RetreatParticipant).find({
			where: { retreatId, tableId: table.id },
		});
		const walkerIds = rps
			.filter((rp) => (rp.type || '') === 'walker')
			.map((rp) => rp.participantId);
		const walkerParts = walkerIds.length ? await pRepo.findBy({ id: In(walkerIds) }) : [];
		const walkers = walkerParts.map((p) => ({
			firstName: p.firstName,
			lastName: p.lastName,
			nickname: p.nickname,
			cellPhone: p.cellPhone,
			homePhone: p.homePhone,
			workPhone: p.workPhone,
			emergencyContact1Name: p.emergencyContact1Name,
			emergencyContact1Relation: p.emergencyContact1Relation,
			emergencyContact1CellPhone: p.emergencyContact1CellPhone,
			emergencyContact1HomePhone: p.emergencyContact1HomePhone,
			emergencyContact1WorkPhone: p.emergencyContact1WorkPhone,
			emergencyContact2Name: p.emergencyContact2Name,
			emergencyContact2Relation: p.emergencyContact2Relation,
			emergencyContact2CellPhone: p.emergencyContact2CellPhone,
			emergencyContact2HomePhone: p.emergencyContact2HomePhone,
			emergencyContact2WorkPhone: p.emergencyContact2WorkPhone,
		}));
		return {
			name: table.name,
			liderName: await nameOf(table.liderId),
			colider1Name: await nameOf(table.colider1Id),
			colider2Name: await nameOf(table.colider2Id),
			walkers,
		};
	}

	/**
	 * Contexto `{assignments.*}` (briefing de tareas del servidor): sus
	 * responsabilidades y los equipos de servicio donde es líder o miembro.
	 * Espejo del builder del cliente (`apps/web/src/utils/serverAssignments.ts`);
	 * los nombres van completos (nombre + apellidos), igual que en `buildTableData`.
	 *
	 * A diferencia de `buildTableData`, SIEMPRE devuelve un objeto válido:
	 * "sin tareas asignadas" es contenido legítimo del briefing, no un estado
	 * de error — por eso `processDue` no tiene skip-guard para `{assignments.*}`
	 * (una plantilla con el scope y un servidor sin tareas sí debe despacharse).
	 */
	private async buildAssignmentsData(participantId: string, retreatId: string): Promise<AssignmentsData> {
		const responsibilities = await AppDataSource.getRepository(Responsability).find({
			where: { retreatId, participantId, isActive: true },
		});
		responsibilities.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
		const teams = await AppDataSource.getRepository(ServiceTeam).find({
			where: { retreatId },
			relations: ['leader', 'members', 'members.participant'],
		});
		const relevant = teams
			.filter((t) => t.isActive !== false)
			.filter(
				(t) =>
					t.leaderId === participantId ||
					(t.members || []).some((m) => m.participantId === participantId),
			)
			.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
		// Un solo fetch para todos los nombres que hacen falta (líderes y
		// miembros de los equipos relevantes), en vez de uno por persona.
		const nameIds = new Set<string>();
		for (const t of relevant) {
			if (t.leaderId) nameIds.add(t.leaderId);
			for (const m of t.members || []) nameIds.add(m.participantId);
		}
		const nameParts = nameIds.size
			? await AppDataSource.getRepository(Participant).findBy({ id: In([...nameIds]) })
			: [];
		const nameById = new Map(
			nameParts.map((p) => [p.id, `${p.firstName || ''} ${p.lastName || ''}`.trim()]),
		);
		const nameOf = (id?: string | null): string => (id ? nameById.get(id) || '' : '');
		// Momentos del Minuto a Minuto y documentos: misma fuente que el envío
		// manual (specs/assignment-documents), vacío para quien no sea servidor.
		const documents = await assignmentDocumentsService.forParticipant(retreatId, participantId);
		return {
			...documents,
			responsibilities: responsibilities.map((r) => ({
				name: r.name,
				// La columna guarda un string, no el enum: si llegara un valor fuera
				// del catálogo, el label queda undefined y el roster omite el sufijo.
				typeLabel: RESPONSABILITY_TYPE_LABELS[r.responsabilityType as ResponsabilityType],
				isLeadership: !!r.isLeadership,
			})),
			teams: relevant.map((t) => {
				const isLeader = t.leaderId === participantId;
				const membership = (t.members || []).find((m) => m.participantId === participantId);
				const role = isLeader
					? 'Líder'
					: membership?.role?.trim()
						? `Miembro (${membership.role.trim()})`
						: 'Miembro';
				return {
					name: t.name,
					role,
					leaderName: nameOf(t.leaderId) || undefined,
					memberNames: (t.members || [])
						.filter((m) => m.participantId !== t.leaderId)
						.map((m) => nameOf(m.participantId))
						.filter(Boolean),
				};
			}),
		};
	}

	/**
	 * Resuelve el contenido de una plantilla reemplazando variables. Si la
	 * plantilla usa `{table.*}` (p. ej. el briefing de mesa), arma ese contexto
	 * para el participante (líder).
	 */
	private async resolveContent(
		message: string,
		participant: Participant,
		retreat: Retreat,
		contactKey: string | undefined,
		retreatId: string,
		escapeHtmlValues = false,
		// El llamador puede pasar el roster ya construido. `buildTableData` hace
		// ~6 consultas; el preview lo necesita también para `findEmptyVariables`
		// y sin esto lo armaba dos veces por vista previa de un briefing.
		precomputedTableData?: TableData | null,
		precomputedShirtOrder?: ShirtOrderContext | null,
		// Ídem {community.*} para el email, que renderiza DOS veces (texto y
		// HTML): sin esto `loadCommunityData` corría una vez por render (#6).
		precomputedCommunityData?: CommunityData,
		// Ídem {assignments.*} (briefing de tareas). `undefined` = "esta
		// plantilla no usa el scope, no lo consultes"; el objeto (aunque vacío)
		// es contenido válido y SÍ se pasa a `replaceAllVariables`.
		precomputedAssignmentsData?: AssignmentsData,
	): Promise<string> {
		const tableData =
			precomputedTableData !== undefined
				? precomputedTableData
				: message.includes('{table.')
					? await this.buildTableData(participant.id, retreatId)
					: null;
		// Mismo patrón lazy que {table.*}: las asignaciones sólo se consultan si
		// la plantilla las usa. A diferencia de la mesa, aquí no hay null de
		// "no aplica" — el builder siempre devuelve un objeto (vacío = contenido).
		const assignmentsData =
			precomputedAssignmentsData !== undefined
				? precomputedAssignmentsData
				: message.includes('{assignments.')
					? await this.buildAssignmentsData(participant.id, retreatId)
					: undefined;
		// Mismo patrón lazy que {table.*}: el pedido de prendas sólo se consulta
		// si la plantilla lo usa (confirmación de camisetas).
		const shirtOrder =
			precomputedShirtOrder !== undefined
				? precomputedShirtOrder
				: message.includes('{participant.shirt')
					? await getParticipantShirtOrderSummary(participant.id, retreatId)
					: null;
		// OJO: `{...participant, ...}` NO alcanza — un spread de la instancia solo
		// copia propiedades propias enumerables, y los getters de la clase
		// (paymentRemaining, chargeBreakdown, paymentStatus, ...) viven en el
		// prototipo, así que se perderían para CUALQUIER otra variable basada en
		// getter que la plantilla combine con {participant.shirt*}. `toJSON()` ya
		// resuelve exactamente este problema (ver su comentario en la entidad).
		const participantWithShirtOrder = shirtOrder
			? {
					...participant.toJSON(),
					shirtOrderSummary: shirtOrder.shirtOrderSummary,
					shirtCharge: shirtOrder.shirtCharge,
				}
			: participant;
		// El enlace de alta de servidores se resuelve aquí porque el origen es del
		// entorno, no del retiro. Mismo helper que usa el cliente, para que la
		// convocatoria mande exactamente la misma URL desde los dos caminos.
		const retreatWithLinks = {
			...retreat,
			serverRegistrationLink: buildServerRegistrationLink(
				process.env.FRONTEND_URL || 'http://localhost:5173',
				retreat,
			),
		};
		// Enlace personal de guardias del Santísimo: el navegador no puede
		// cifrarlo, así que aquí también lo resuelve el servidor (lazy, sólo si
		// la plantilla lo usa — specs/santisimo-guardia-links R4).
		const participantWithGuardiaLink =
			message.includes('{participant.santisimoGuardiaLink}') && participantWithShirtOrder
				? {
						...participantWithShirtOrder,
						santisimoGuardiaLink: buildSantisimoInviteUrl(
							process.env.FRONTEND_URL || 'http://localhost:5173',
							retreatId,
							participant.id,
						),
					}
				: participantWithShirtOrder;
		// Link de capacidad para que la familia envíe el comprobante de pago
		// (comprobantes por link): mismo patrón lazy — el navegador no puede
		// cifrar el token AES del enlace.
		const participantWithReceiptLink =
			message.includes('{participant.paymentReceiptLink}') && participantWithGuardiaLink
				? {
						...participantWithGuardiaLink,
						paymentReceiptLink: buildPaymentReceiptLinkUrl(
							process.env.FRONTEND_URL || 'http://localhost:5173',
							retreatId,
							participant.id,
						),
					}
				: participantWithGuardiaLink;
		// `{community.*}`: la comunidad REAL del retiro cuando la plantilla la usa
		// (lazy, igual que {table.*}). NUNCA pasar `null`: replaceAllVariables
		// sólo sustituye {community.*} si el argumento es !== undefined, y el
		// fallback a getMockCommunity() ("Comunidad Emaús Demo") existe SÓLO para
		// el preview de UI — al motor le llegaba texto inventado a destinatarios
		// reales. Sin comunidad vinculada queda undefined y el placeholder se
		// reporta como literal (la guarda de processDue lo skippea antes del envío).
		const communityData =
			precomputedCommunityData !== undefined
				? precomputedCommunityData
				: message.includes('{community.') && retreat.communityId
					? await this.loadCommunityData(retreat.communityId)
					: undefined;
		return replaceAllVariables(
			message,
			participantWithReceiptLink as any,
			retreatWithLinks as any,
			contactKey,
			communityData,
			// Ídem {table.*}: `null` (sin mesa) activaría el mock del briefing;
			// `undefined` deja el placeholder literal.
			tableData ?? undefined,
			escapeHtmlValues,
			// {spouse.*} aún no aplica al motor (sin retiros de parejas en cola):
			// se pasa undefined para llegar posicionalmente al 9º argumento.
			undefined,
			// {assignments.*}: a diferencia de {table.*}/{community.*} NO hay que
			// hacer `?? undefined` — el objeto vacío ES contenido ("Ninguna"),
			// no un estado de error. `undefined` (plantilla sin el scope) deja el
			// placeholder literal y la guarda de literales lo skippea.
			assignmentsData,
		);
	}

	/** Data parcial `{community.*}` (name/parish) desde la comunidad vinculada. */
	private async loadCommunityData(communityId: string): Promise<CommunityData | undefined> {
		const community = await AppDataSource.getRepository(Community).findOne({
			where: { id: communityId },
		});
		if (!community) return undefined;
		return { name: community.name, parish: community.parish ?? undefined };
	}

	/** Titular (asignado) de una responsabilidad del retiro, por nombre. */
	private async getResponsibilityHolder(
		retreatId: string,
		name: string,
	): Promise<Participant | null> {
		const resp = await AppDataSource.getRepository(Responsability).findOne({
			where: { retreatId, name },
			relations: ['participant'],
			order: { priority: 'ASC' },
		});
		return resp?.participant ?? null;
	}

	/** Participantes que tienen asignada alguna responsabilidad del retiro (distintos). */
	/**
	 * Padrón de la comunidad vinculada al retiro — para convocar a servir.
	 *
	 * Es la única audiencia que NO sale de `retreat_participants`: precisamente
	 * son los que todavía no se han inscrito. Sin `retreat.communityId` devuelve
	 * vacío (y la secuencia no enrola a nadie), que es el caso por defecto.
	 *
	 * Filtros: se excluyen los estados de canal roto / no-contactar
	 * (EMAIL_SILENT_STATES — la persona pidió pausa, tiene el contacto mal o está
	 * vetada) y los participantes que ejercieron su derecho de borrado. El resto
	 * del padrón entra: todos están invitados a servir, igual que todos están
	 * invitados a las reuniones.
	 */
	private async getCommunityRoster(retreat: Retreat): Promise<Participant[]> {
		if (!retreat.communityId) return [];
		const members = await AppDataSource.getRepository(CommunityMember)
			.createQueryBuilder('m')
			.innerJoinAndSelect('m.participant', 'p')
			.where('m.communityId = :cid', { cid: retreat.communityId })
			.andWhere('m.state NOT IN (:...silentStates)', {
				silentStates: [...EMAIL_SILENT_STATES],
			})
			.andWhere('p.dataDeletedAt IS NULL')
			.getMany();
		const byId = new Map<string, Participant>();
		for (const member of members) {
			if (member.participant) byId.set(member.participant.id, member.participant);
		}
		return [...byId.values()];
	}

	private async getResponsibleParticipants(retreatId: string): Promise<Participant[]> {
		const resps = await AppDataSource.getRepository(Responsability).find({
			where: { retreatId },
			relations: ['participant'],
		});
		const byId = new Map<string, Participant>();
		for (const r of resps) {
			if (r.participant) byId.set(r.participant.id, r.participant);
		}
		return [...byId.values()];
	}

	/** Servidores asignados como líder/colíder de alguna mesa del retiro. */
	private async getTableLeaders(retreatId: string): Promise<Participant[]> {
		const tables = await AppDataSource.getRepository(TableMesa).find({ where: { retreatId } });
		const ids = new Set<string>();
		for (const t of tables) {
			if (t.liderId) ids.add(t.liderId);
			if (t.colider1Id) ids.add(t.colider1Id);
			if (t.colider2Id) ids.add(t.colider2Id);
		}
		if (!ids.size) return [];
		return AppDataSource.getRepository(Participant).find({ where: { id: In([...ids]) } });
	}

	/**
	 * `{participant.paymentRemaining}` es la única variable de plantilla respaldada
	 * por getters de la entidad (computeCharges/totalPaid), que necesitan las
	 * relations y el overlay per-retiro para dar un monto real. El participante
	 * que llega del join de processDue (o del findOne de previewStep) viene
	 * "pelado": sin relations ni overlay la variable resolvía a $0.00.
	 *
	 * Se hidrata con el mismo criterio que el sidebar (findParticipantById,
	 * extraído a participantRetreatHydration para evitar el import circular), y
	 * solo cuando la plantilla usa la variable — patrón lazy igual que `{table.*}`.
	 * `shirtSizes` (+ su tipo) viene porque el saldo del servidor/angelito ya
	 * incluye el cargo por prendas: sin la relación, `totalShirtCharge` da 0 y el
	 * saldo de la confirmación de prendas saldría sin su propio cargo.
	 *
	 * Una futura variable basada en getters debe sumarse a este guard.
	 */
	private async hydrateParticipantForTemplateVariables(
		participant: Participant,
		retreatId: string,
		templateMessage: string,
	): Promise<Participant> {
		// letterMailbox vive en retreat_participants (contexto per-retiro): sin el
		// guard el placeholder quedaría literal en los correos de las secuencias.
		if (
			!templateMessage.includes('{participant.paymentRemaining}') &&
			!templateMessage.includes('{participant.letterMailbox}')
		)
			return participant;
		const hydrated = await AppDataSource.getRepository(Participant).findOne({
			where: { id: participant.id },
			// `sizePrices` incluida: totalShirtCharge da prioridad al sobreprecio
			// por talla sobre el precio base del tipo. findAllParticipants también
			// la carga; sin ella, el saldo de la plantilla diverge del de la app.
			relations: [
				'retreat',
				'payments',
				'debts',
				'shirtSizes',
				'shirtSizes.shirtType',
				'shirtSizes.shirtType.sizePrices',
			],
		});
		if (!hydrated) return participant;
		await hydrateParticipantRetreatContext(hydrated, retreatId);
		return hydrated;
	}

	/**
	 * Procesa los mensajes vencidos (status pending, scheduledFor <= now).
	 * EMAIL: envía y registra. WHATSAPP: encola para despacho asistido.
	 * El destinatario puede ser el participante o un contacto de emergencia.
	 * @returns número de mensajes procesados (enviados o encolados).
	 */
	/**
	 * Procesa los mensajes vencidos de secuencias ACTIVAS (status pending, o failed
	 * con reintentos disponibles, y scheduledFor <= now).
	 *  - Salta participantes cancelados (status cancelled).
	 *  - EMAIL: envía y registra; ante fallo SMTP reintenta hasta MAX_ATTEMPTS.
	 *  - WHATSAPP: encola (con snapshot del mensaje resuelto) para despacho asistido.
	 * @returns número de mensajes procesados (enviados o encolados).
	 */
	public async processDue(
		now: Date = new Date(),
		limit = Number(process.env.SEQUENCE_PROCESS_LIMIT) || 200,
		retreatId?: string,
		processedPerRetreat?: Map<string, number>,
		failedPerRetreat?: Map<string, number>,
	): Promise<number> {
		// Filas atascadas en `processing` (crash/restart a mitad de una corrida
		// previa) vuelven a `pending` antes de leer candidatas.
		await this.reapStaleProcessing();
		const repo = AppDataSource.getRepository(ScheduledMessage);
		// Solo de secuencias activas; pendientes o fallidos con reintentos restantes.
		const dueQb = repo
			.createQueryBuilder('sm')
			.leftJoinAndSelect('sm.participant', 'participant')
			.leftJoinAndSelect('sm.retreat', 'retreat')
			.leftJoinAndSelect('retreat.house', 'house')
			.leftJoinAndSelect('sm.step', 'step')
			.innerJoinAndSelect('sm.sequence', 'seq')
			.where('sm.scheduledFor <= :now', { now })
			.andWhere('seq.isActive = :active', { active: true })
			.andWhere("(sm.status = 'pending' OR (sm.status = 'failed' AND sm.attempts < :max))", {
				max: MAX_ATTEMPTS,
			});
		// Scope opcional por retiro: el disparo manual (runNow) solo debe procesar su
		// propio retiro; el cron horario lo llama sin filtro (global del sistema).
		if (retreatId) {
			dueQb.andWhere('sm.retreatId = :retreatId', { retreatId });
		}
		const due = await dueQb.orderBy('sm.scheduledFor', 'ASC').take(limit).getMany();

		// Tope diario por participante (0 = desactivado). Cuenta los ya enviados/encolados
		// hoy para no exceder el límite; los excedentes se posponen (quedan pending).
		const maxPerDay = Number(process.env.SEQUENCE_MAX_PER_PARTICIPANT_PER_DAY) || 0;
		const sentToday = new Map<string, number>();
		if (maxPerDay > 0) {
			const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
			const rows = await repo
				.createQueryBuilder('sm')
				.select('sm.participantId', 'pid')
				.addSelect('COUNT(*)', 'c')
				.where("sm.status IN ('sent','queued')")
				.andWhere('sm.updatedAt >= :start', { start: startOfDay })
				.groupBy('sm.participantId')
				.getRawMany();
			for (const r of rows) sentToday.set(r.pid, Number(r.c));
		}
		// Cache de evaluación de condiciones por (retiro + filtros) dentro de la corrida.
		const conditionCache = new Map<string, Set<string>>();
		// Realtime: ids encolados por retiro en esta corrida, para emitir un solo
		// evento 'enqueued' por retiro al final (el cron es multi-retiro).
		const enqueuedByRetreat = new Map<string, string[]>();

		// #6 batching: las tres cargas que el loop hacía UNA VEZ POR MENSAJE
		// (plantilla del retiro, retreat_participant del participante,
		// follow-up del participante) se precargan en una query por lote. Con
		// el tope de `limit` mensajes, eso son 3 queries fijas en vez de 3·N.
		const batchRetreatIds = [...new Set(due.map((sm) => sm.retreatId))];
		// M3: dos índices por lote. `templatesByType` conserva el fallback
		// determinista de siempre (primera fila por createdAt ASC); la ordenación
		// explícita reemplaza el "gana la de menor rowid" implícito. `templatesById`
		// resuelve el templateId del PASO, que gana sobre el tipo.
		const templatesByType = new Map<string, MessageTemplate>();
		const templatesById = new Map<string, MessageTemplate>();
		if (batchRetreatIds.length) {
			// M6: default first, so it takes the per-type slot of the batch map.
			const rows = await AppDataSource.getRepository(MessageTemplate).find({
				where: { retreatId: In(batchRetreatIds) },
				order: DEFAULT_TEMPLATE_ORDER,
			});
			for (const t of rows) {
				const key = `${t.retreatId}:${t.type}`;
				if (!templatesByType.has(key)) templatesByType.set(key, t);
				templatesById.set(`${t.retreatId}:${t.id}`, t);
			}
		}
		const cancelledRp = new Set<string>();
		const declinedFollowUp = new Set<string>();
		if (batchRetreatIds.length) {
			const rps = await AppDataSource.getRepository(RetreatParticipant).find({
				where: { retreatId: In(batchRetreatIds) },
				select: ['participantId', 'retreatId', 'isCancelled'],
			});
			for (const rp of rps) {
				if (rp.isCancelled) cancelledRp.add(`${rp.participantId}:${rp.retreatId}`);
			}
			const fus = await AppDataSource.getRepository(ParticipantFollowUp).find({
				where: { retreatId: In(batchRetreatIds) },
				select: ['participantId', 'retreatId', 'status'],
			});
			for (const fu of fus) {
				if (fu.status === 'declined') declinedFollowUp.add(`${fu.participantId}:${fu.retreatId}`);
			}
		}

		let processed = 0;
		for (const sm of due) {
			// Claim atómico: marca la fila como 'processing' solo si sigue en el estado
			// con que la leímos. Si otra corrida concurrente (cron, runNow, o el
			// fire-and-forget del alta) ya la tomó, affected=0 → la saltamos. Evita el
			// doble envío del mismo mensaje a un participante.
			// `updatedAt` va EXPLÍCITO: repo.update() NO pisa @UpdateDateColumn
			// solo (verificado con TypeORM 0.3.27) y reapStaleProcessing se guía
			// por updatedAt para devolver a `pending` filas huérfanas — sin esto
			// el reaper robaría un claim en curso.
			const claim = await repo.update(
				{ id: sm.id, status: sm.status },
				{ status: 'processing', updatedAt: new Date() },
			);
			if (!claim.affected) continue;

			try {
				const participant = sm.participant;
				const retreat = sm.retreat;
				if (!participant || !retreat) {
					sm.status = 'skipped';
					sm.error = 'participante o retiro no encontrado';
					await repo.save(sm);
					continue;
				}

				// Opt-out: lista de no-contacto.
				if (participant.doNotContact) {
					sm.status = 'skipped';
					sm.error = 'participante en lista de no-contacto';
					await repo.save(sm);
					continue;
				}

				// No enviar a participantes cancelados del retiro (precargado #6).
				if (cancelledRp.has(`${participant.id}:${sm.retreatId}`)) {
					sm.status = 'cancelled';
					sm.error = 'participante cancelado';
					await repo.save(sm);
					continue;
				}

				// Salvaguarda anti-backfill (red de seguridad): no enviar mensajes de un
				// retiro que ya cerró su ventana para este trigger, aunque quedaran filas
				// `pending` materializadas (p. ej. de una activación previa de la feature).
				const seq = sm.sequence;
				if (this.isRetreatClosed(retreat, seq?.trigger, now)) {
					sm.status = 'skipped';
					sm.error = 'retiro finalizado';
					await repo.save(sm);
					continue;
				}

				// Ventana de gracia: no enviar un paso vencido hace más de N días.
				if (seq?.maxOverdueDays != null) {
					const overdueDays = (now.getTime() - new Date(sm.scheduledFor).getTime()) / 86400000;
					if (overdueDays > seq.maxOverdueDays) {
						sm.status = 'skipped';
						sm.error = `vencido hace más de ${seq.maxOverdueDays} día(s)`;
						await repo.save(sm);
						continue;
					}
				}

				// Parar al responder: declinó → no enviar; confirmó → parar si la secuencia lo pide.
				// Freno global: si el coordinador marcó "declinó" en el seguimiento, no
				// se le envía nada. (Parar al CONFIRMAR no es un freno global: se modela
				// como condición de paso `attendanceFilter='pending'` sobre la
				// confirmación de asistencia real — ver resolveRecipient/condición.)
				// Follow-up precargado por corrida (#6).
				if (declinedFollowUp.has(`${participant.id}:${sm.retreatId}`)) {
					sm.status = 'skipped';
					sm.error = 'participante declinó (seguimiento)';
					await repo.save(sm);
					continue;
				}

				// Condición del paso: el participante debe cumplir los filtros.
				const condition = sm.step?.condition;
				if (condition && Object.keys(condition).length > 0) {
					const key = `${sm.retreatId}:${JSON.stringify(condition)}`;
					let allowed = conditionCache.get(key);
					if (!allowed) {
						const matches = await savedSegmentService.evaluateFilters(sm.retreatId, condition as any);
						allowed = new Set(matches.map((p) => p.id));
						conditionCache.set(key, allowed);
					}
					if (!allowed.has(participant.id)) {
						sm.status = 'skipped';
						sm.error = 'no cumple la condición del paso';
						await repo.save(sm);
						continue;
					}
				}

				// Tope diario por participante: posponer si ya alcanzó el límite. Se
				// revierte el claim al estado original (condicional sobre 'processing'
				// por si una corrida concurrente ya la movió) — antes este `continue`
				// dejaba la fila `processing` para siempre: el cron sólo toma
				// pending/failed, así que el mensaje nunca salía ni reportaba nada.
				if (maxPerDay > 0 && (sentToday.get(participant.id) ?? 0) >= maxPerDay) {
					await repo.update(
						{ id: sm.id, status: 'processing' },
						{ status: sm.status, updatedAt: new Date() },
					);
					continue;
				}

				// Plantilla precargada por corrida (#6): una query por lote en vez
				// de una por mensaje. M3: la plantilla del PASO (templateId) gana;
				// si su id no está en el lote (borrada / de otro retiro) cae al
				// fallback por tipo.
				const template =
					(sm.step?.templateId
						? templatesById.get(`${sm.retreatId}:${sm.step.templateId}`)
						: undefined) ??
					templatesByType.get(`${sm.retreatId}:${sm.templateType}`);
				if (!template) {
					sm.status = 'skipped';
					sm.error = `sin plantilla ${sm.templateType} en el retiro`;
					await repo.save(sm);
					continue;
				}
				// M4: hueco de envío manual en una secuencia — la bandeja no
				// edita el texto, sin esto el marcador saldría literal.
				if (hasManualPlaceholder(template.message)) {
					sm.status = 'skipped';
					sm.error = CUSTOM_MESSAGE_SKIP_ERROR;
					await repo.save(sm);
					continue;
				}

				// Variables basadas en getters ({participant.paymentRemaining}): el
				// participante del join viene sin relations ni overlay per-retiro.
				const participantForTemplate = await this.hydrateParticipantForTemplateVariables(
					participant,
					sm.retreatId,
					template.message,
				);

				const target = (sm.recipientTarget || 'participant') as MessageRecipientTarget;
				const recipient = await this.resolveRecipient(
					participantForTemplate,
					target,
					sm.retreatId,
					sm.step?.recipientResponsibility,
				);
				// Si el destinatario indirecto (invitador/líder/responsable) NO EXISTE
				// (sin nombre ni contacto), no es un error a corregir: el caminante
				// simplemente no tiene ese vínculo. Se cancela en silencio (fuera de la
				// lista de "Problemas"), con motivo claro para auditoría.
				if (
					target !== 'participant' &&
					!recipient.name &&
					!recipient.phone &&
					!recipient.email
				) {
					sm.status = 'cancelled';
					sm.error = this.missingRecipientReason(target);
					await repo.save(sm);
					continue;
				}
				// Guardas pre-envío para variables contextuales: si la plantilla usa
				// {table.*} el participante debe liderar una mesa, y si usa {community.*}
				// el retiro debe tener comunidad vinculada. Sin contexto real el mensaje
				// saldría con el placeholder literal (resolveContent ya no cae a mocks);
				// mejor skip con motivo accionable (visible en Problemas) que entregar
				// texto roto. El roster se arma UNA vez y se reutiliza en los dos renders
				// (texto y HTML del email) — buildTableData hace ~6 consultas.
				let precomputedTableData: TableData | null | undefined;
				if (template.message.includes('{table.')) {
					precomputedTableData = await this.buildTableData(participant.id, sm.retreatId);
					if (!precomputedTableData) {
						sm.status = 'skipped';
						sm.error = 'sin mesa asignada (briefing de mesa)';
						await repo.save(sm);
						continue;
					}
				}
				if (template.message.includes('{community.') && !retreat.communityId) {
					sm.status = 'skipped';
					sm.error = 'plantilla usa {community.*} sin comunidad vinculada';
					await repo.save(sm);
					continue;
				}
				// Contextos lazy compartidos por los DOS renders del email (texto
				// y HTML): {participant.shirt*} y {community.*} se resuelven una
				// sola vez por mensaje (#6) — antes cada render los consultaba solo.
				const shirtOrder = template.message.includes('{participant.shirt')
					? await getParticipantShirtOrderSummary(participant.id, sm.retreatId)
					: null;
				const communityData =
					template.message.includes('{community.') && retreat.communityId
						? await this.loadCommunityData(retreat.communityId)
						: undefined;
				// {assignments.*} (briefing de tareas): SIN skip-guard a propósito
				// (decisión D4) — a diferencia de {table.*}, "sin tareas" es
				// contenido válido del mensaje, no un motivo de skip. Se precomputa
				// aquí sólo para compartirlo entre los dos renders del email.
				const assignmentsData = template.message.includes('{assignments.')
					? await this.buildAssignmentsData(participant.id, sm.retreatId)
					: undefined;
				const content = await this.resolveContent(
					template.message,
					participantForTemplate,
					retreat,
					recipient.contactKey,
					sm.retreatId,
					false,
					precomputedTableData,
					shirtOrder,
					communityData,
					assignmentsData,
				);

				if (sm.channel === 'whatsapp') {
					if (!recipient.phone) {
						sm.status = 'skipped';
						sm.error = 'destinatario sin teléfono';
						await repo.save(sm);
						continue;
					}
					// Snapshot del envío para la bandeja (no recalcula variables al despachar).
					sm.status = 'queued';
					sm.resolvedContent = content;
					sm.resolvedContact = recipient.phone;
					sm.recipientName = recipient.name;
					await repo.save(sm);
					const enqueuedIds = enqueuedByRetreat.get(sm.retreatId) ?? [];
					enqueuedIds.push(sm.id);
					enqueuedByRetreat.set(sm.retreatId, enqueuedIds);
					sentToday.set(participant.id, (sentToday.get(participant.id) ?? 0) + 1);
					processed++;
					if (processedPerRetreat) {
						processedPerRetreat.set(
							sm.retreatId,
							(processedPerRetreat.get(sm.retreatId) ?? 0) + 1,
						);
					}
					continue;
				}

				// EMAIL desatendido.
				if (!recipient.email) {
					sm.status = 'skipped';
					sm.error = 'destinatario sin email';
					await repo.save(sm);
					continue;
				}
				const subject = template.name || 'Mensaje';
				// HTML del email: re-resuelve escapando los valores de las variables
				// (anti-inyección de HTML vía datos del participante). El `text` plano usa
				// el `content` sin escapar para no mostrar entidades (&amp;) al destinatario.
				const htmlContent = await this.resolveContent(
					template.message,
					participantForTemplate,
					retreat,
					recipient.contactKey,
					sm.retreatId,
					true,
					precomputedTableData,
					shirtOrder,
					communityData,
					assignmentsData,
				);
				const html = convertHtmlToEmail(htmlContent, { format: 'enhanced' });
				const text = content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
				try {
					const ok = await this.emailService.sendEmail({ to: recipient.email, subject, html, text });
					if (!ok) {
						sm.attempts += 1;
						sm.status = 'failed';
						sm.error = 'envío SMTP falló';
						await repo.save(sm);
						if (failedPerRetreat) {
							failedPerRetreat.set(
								sm.retreatId,
								(failedPerRetreat.get(sm.retreatId) ?? 0) + 1,
							);
						}
						continue;
					}
					sm.status = 'sent';
					sm.sentAt = now;
					sm.resolvedContent = html;
					sm.resolvedContact = recipient.email;
					sm.recipientName = recipient.name;
					await repo.save(sm);
					await this.recordCommunication(sm, template, recipient, html, subject);
					sentToday.set(participant.id, (sentToday.get(participant.id) ?? 0) + 1);
					processed++;
					if (processedPerRetreat) {
						processedPerRetreat.set(
							sm.retreatId,
							(processedPerRetreat.get(sm.retreatId) ?? 0) + 1,
						);
					}
				} catch (err) {
					sm.attempts += 1;
					sm.status = 'failed';
					sm.error = err instanceof Error ? err.message : 'error desconocido';
					await repo.save(sm);
					if (failedPerRetreat) {
						failedPerRetreat.set(
							sm.retreatId,
							(failedPerRetreat.get(sm.retreatId) ?? 0) + 1,
						);
					}
				}
			} catch (err) {
				// Excepción inesperada post-claim: sin esto la fila quedaba `processing`
				// para siempre (el cron sólo toma pending/failed). Mismo formato que el
				// catch de SMTP: failed + attempts++ con el mensaje como motivo. La
				// corrida sigue con las demás filas del lote.
				sm.attempts += 1;
				sm.status = 'failed';
				sm.error = err instanceof Error ? err.message : 'error desconocido';
				// Same count as the SMTP and send-exception paths: a retreat whose
				// rows all die here (template, participant or render errors) must
				// still show `failed` in cron_run/run_now.
				if (failedPerRetreat) {
					failedPerRetreat.set(sm.retreatId, (failedPerRetreat.get(sm.retreatId) ?? 0) + 1);
				}
				try {
					await repo.save(sm);
				} catch (saveErr) {
					console.error(`❌ Sequences: no se pudo registrar el fallo del mensaje ${sm.id}:`, saveErr);
				}
			}
		}
		// Realtime: un aviso por retiro con nuevos pendientes en la bandeja.
		for (const [retreatId, ids] of enqueuedByRetreat) {
			emitSequenceQueueChanged({ retreatId, action: 'enqueued', scheduledMessageIds: ids });
		}
		return processed;
	}

	/**
	 * Devuelve a `pending` las filas `processing` cuya última actualización es más
	 * vieja que SEQUENCE_PROCESSING_STALE_MINUTES (default 10, env-configurable).
	 * Cubre el crash/restart del API a mitad de processDue: el cron sólo toma
	 * pending/failed, así que sin esto esas filas quedaban huérfanas para siempre.
	 *
	 * Corre al inicio de processDue (cron horario, runNow manual y el disparo del
	 * alta de participante). NO se agrega `processing` al WHERE de processDue:
	 * competiría con corridas concurrentes legítimas por el claim condicional.
	 *
	 * Riesgo aceptado: puede re-procesar un mensaje cuyo email salió pero que
	 * crasheó antes del save → doble envío en una ventana minúscula (mismo
	 * trade-off que un restart del proceso a mitad de corrida).
	 */
	async reapStaleProcessing(now: Date = new Date()): Promise<number> {
		const staleMinutes = Number(process.env.SEQUENCE_PROCESSING_STALE_MINUTES) || 10;
		const cutoff = new Date(now.getTime() - staleMinutes * 60_000);
		const repo = AppDataSource.getRepository(ScheduledMessage);
		// updatedAt va explícito: qb.update() NO pisa @UpdateDateColumn solo
		// (verificado con TypeORM 0.3.27), y el claim también lo escribe — sin
		// esto una fila re-claimada al vuelo volvería a parecer "vieja".
		// OJO: sin alias 'sm' — SQLite rechaza alias en UPDATE ("no such column:
		// sm.status"); las columnas van sin prefijo.
		const res = await repo
			.createQueryBuilder()
			.update(ScheduledMessage)
			.set({ status: 'pending', updatedAt: now })
			.where("status = 'processing'")
			.andWhere('updatedAt < :cutoff', { cutoff })
			.execute();
		return res.affected ?? 0;
	}

	/** Registra el envío automático en participant_communications (sentBy = null). */
	private async recordCommunication(
		sm: ScheduledMessage,
		template: MessageTemplate,
		recipient: { email?: string | null; name: string; contactKey?: string },
		html: string,
		subject: string,
	): Promise<void> {
		try {
			const repo = AppDataSource.getRepository(ParticipantCommunication);
			const contactKey = recipient.contactKey ? `${recipient.contactKey}:email` : 'participant:email';
			await repo.save(
				repo.create({
					participantId: sm.participantId,
					scope: 'retreat',
					retreatId: sm.retreatId,
					messageType: 'email',
					recipientContact: recipient.email || '',
					recipientContactKey: contactKey,
					recipientName: recipient.name || null,
					audience: getMessageTemplateAudience(template.type),
					messageContent: html,
					templateId: template.id,
					templateName: template.name,
					subject,
					sentBy: null as any, // automático
				} as any),
			);
		} catch (err) {
			console.error('[messageSequenceService] failed to record communication:', err);
		}
	}

	/**
	 * Registra en participant_communications el despacho MANUAL de WhatsApp
	 * (bandeja de Secuencias). Espejo del recordCommunication de email: mismo
	 * patrón try/catch sin propagar — un fallo de historial no debe deshacer
	 * la marca de enviado.
	 *
	 * M3: la plantilla se resuelve como en el motor (templateId del paso
	 * primero, fallback por tipo); si ya no existe, la fila se registra igual
	 * (el envío ocurrió), sólo sin templateId/templateName.
	 */
	private async recordWhatsappCommunication(
		sm: ScheduledMessage,
		userId?: string | null,
	): Promise<void> {
		try {
			const step = sm.step ?? (sm.stepId
				? await AppDataSource.getRepository(SequenceStep).findOne({ where: { id: sm.stepId } })
				: null);
			const template = await this.resolveTemplateForStep(sm.retreatId, step ?? undefined);
			const repo = AppDataSource.getRepository(ParticipantCommunication);
			await repo.save(
				repo.create({
					participantId: sm.participantId,
					scope: 'retreat',
					retreatId: sm.retreatId,
					messageType: 'whatsapp',
					recipientContact: sm.resolvedContact || '',
					recipientContactKey: `${sm.recipientTarget || 'participant'}:whatsapp`,
					recipientName: sm.recipientName || null,
					audience: getMessageTemplateAudience(sm.templateType),
					messageContent: sm.resolvedContent || '',
					templateId: template?.id ?? null,
					templateName: template?.name ?? null,
					subject: null,
					sentBy: userId ?? null,
				} as any),
			);
		} catch (err) {
			console.error('[messageSequenceService] failed to record whatsapp communication:', err);
		}
	}

	// ---------------------------------------------------------------------
	// Gestión (admin) — usada por el controller / UI de secuencias.
	// ---------------------------------------------------------------------

	async findByRetreat(retreatId: string): Promise<MessageSequence[]> {
		const seqs = await AppDataSource.getRepository(MessageSequence).find({
			where: { retreatId },
			relations: ['steps'],
			order: { createdAt: 'DESC' },
		});
		// Los pasos archivados no se exponen: el editor no debe revivirlos ni
		// volver a enrolarlos (B4). Sus mensajes siguen visibles en Programados.
		for (const seq of seqs) seq.steps = (seq.steps ?? []).filter((s) => !s.isArchived);
		return seqs;
	}

	async findById(id: string): Promise<MessageSequence | null> {
		const seq = await AppDataSource.getRepository(MessageSequence).findOne({
			where: { id },
			relations: ['steps'],
		});
		if (seq) seq.steps = (seq.steps ?? []).filter((s) => !s.isArchived);
		return seq;
	}

	async createSequence(input: {
		name: string;
		description?: string | null;
		retreatId: string;
		trigger: MessageSequence['trigger'];
		audience?: MessageSequence['audience'];
		segmentId?: string | null;
		isActive?: boolean;
		maxOverdueDays?: number | null;
		createdBy?: string | null;
		steps?: StepSyncInput[];
		/** Sólo traza de auditoría (metadata clonedFrom): secuencia origen de una copia. */
		clonedFrom?: string | null;
	}): Promise<MessageSequence> {
		const seqRepo = AppDataSource.getRepository(MessageSequence);
		const seq = await seqRepo.save(
			seqRepo.create({
				name: input.name,
				description: input.description ?? null,
				retreatId: input.retreatId,
				trigger: input.trigger,
				audience: input.audience ?? 'all',
				segmentId: input.segmentId ?? null,
				isActive: input.isActive ?? true,
				maxOverdueDays: input.maxOverdueDays ?? null,
				createdBy: input.createdBy ?? null,
			}),
		);
		await this.syncSteps(seq.id, input.steps ?? []);
		void domainAuditService.logCreate('message_sequence', seq.id, seq, {
			retreatId: seq.retreatId,
			fields: ['name', 'trigger', 'audience', 'isActive', 'maxOverdueDays'],
			metadata: {
				...(input.clonedFrom ? { clonedFrom: input.clonedFrom } : {}),
			},
		});
		return (await this.findById(seq.id))!;
	}

	/**
	 * Cuenta lo que el edit le hizo a las filas ya materializadas, para que la
	 * UI pueda avisar ("N mensajes re-programados"). Ad-hoc en la respuesta del
	 * PUT, NO en la entity.
	 */
	async updateSequence(
		id: string,
		input: {
			name?: string;
			description?: string | null;
			trigger?: MessageSequence['trigger'];
			audience?: MessageSequence['audience'];
			segmentId?: string | null;
			isActive?: boolean;
			maxOverdueDays?: number | null;
			steps?: StepSyncInput[];
		},
	): Promise<
		| (MessageSequence & {
				cancelledPendingCount: number;
				archivedStepCount: number;
				archivedPendingCount: number;
		  })
		| null
	> {
		const seqRepo = AppDataSource.getRepository(MessageSequence);
		const seq = await seqRepo.findOne({ where: { id } });
		if (!seq) return null;
		// Snapshot ANTES de mutar: el diff de auditoría se calcula contra esto.
		const beforeAudit = {
			name: seq.name,
			description: seq.description,
			trigger: seq.trigger,
			audience: seq.audience,
			segmentId: seq.segmentId ?? null,
			isActive: seq.isActive,
			maxOverdueDays: seq.maxOverdueDays,
		};
		// B3: cambio semántico (a quién/cuándo llega) → las pending materializadas
		// con la semántica vieja ya no representan la realidad. Se detecta ANTES
		// de mutar la entity.
		const semanticsChanged =
			(input.trigger !== undefined && input.trigger !== seq.trigger) ||
			(input.audience !== undefined && input.audience !== seq.audience) ||
			(input.segmentId !== undefined &&
				(input.segmentId ?? null) !== (seq.segmentId ?? null));
		if (input.name !== undefined) seq.name = input.name;
		if (input.description !== undefined) seq.description = input.description;
		if (input.trigger !== undefined) seq.trigger = input.trigger;
		if (input.audience !== undefined) seq.audience = input.audience;
		if (input.segmentId !== undefined) seq.segmentId = input.segmentId;
		if (input.isActive !== undefined) seq.isActive = input.isActive;
		if (input.maxOverdueDays !== undefined) seq.maxOverdueDays = input.maxOverdueDays;
		await seqRepo.save(seq);
		let archived = { archivedSteps: 0, cancelledPending: 0 };
		if (input.steps !== undefined) {
			archived = await this.syncSteps(id, input.steps);
		}
		let cancelledPendingCount = 0;
		if (semanticsChanged) {
			// DELETE (no cancel): la UQ (stepId, participantId, occurrenceYear)
			// aplica a TODAS las filas, así que una cancelled bloquearía el
			// re-enrolamiento. Las sent/queued se conservan — la idempotencia las
			// respeta al re-crear.
			const del = await AppDataSource.getRepository(ScheduledMessage)
				.createQueryBuilder()
				.delete()
				.where('sequenceId = :sequenceId AND status = :status', {
					sequenceId: id,
					status: 'pending',
				})
				.execute();
			cancelledPendingCount = del.affected ?? 0;
			if (seq.isActive) await this.enrollSequence(seq);
		}
		const updated = await this.findById(id);
		void domainAuditService.logUpdate('message_sequence', id, beforeAudit, seq, {
			retreatId: seq.retreatId,
			// `description` is free text: out of the diff (like create/delete),
			// only its size and whether it changed travel in metadata.
			fields: ['name', 'trigger', 'audience', 'segmentId', 'isActive', 'maxOverdueDays'],
			// Los cambios de pasos no son columnas de la secuencia: se resume lo
			// que syncSteps/B3 le hicieron a las filas materializadas.
			metadata: {
				descriptionChars: seq.description?.length ?? 0,
				descriptionChanged: beforeAudit.description !== seq.description,
				archivedStepCount: archived.archivedSteps,
				archivedPendingCount: archived.cancelledPending,
				cancelledPendingCount,
			},
		});
		return updated
			? {
					...updated,
					cancelledPendingCount,
					archivedStepCount: archived.archivedSteps,
					archivedPendingCount: archived.cancelledPending,
			  }
			: null;
	}

	/**
	 * Sincroniza los pasos de una secuencia preservando la identidad de los
	 * existentes (los que llegan con `id`): así NO cambia el `stepId` y la
	 * idempotencia (stepId, participantId, occurrenceYear) se mantiene — editar no re-envía a
	 * quien ya recibió. Los pasos quitados se ARCHIVAN (borrarlos cascadería
	 * hasta sus scheduled_messages sent) y sus `pending` se CANCELAN.
	 *
	 * Diff real (#7): el editor reenvía TODOS los pasos en cada save; un paso
	 * cuyo payload no cambió no se escribe — sin esto cada guardado disparaba
	 * un UPDATE por paso (puntual, pero pisaba `updatedAt` de pasos intactos).
	 */
	private async syncSteps(
		sequenceId: string,
		steps: StepSyncInput[],
	): Promise<{ archivedSteps: number; cancelledPending: number }> {
		const stepRepo = AppDataSource.getRepository(SequenceStep);
		const existing = await stepRepo.find({ where: { sequenceId } });
		const keep = new Set<string>();
		for (let i = 0; i < steps.length; i++) {
			const s = steps[i];
			const data: StepWriteData = {
				stepOrder: s.stepOrder ?? i,
				offsetDays: s.offsetDays ?? 0,
				sendHour: s.sendHour ?? 9,
				templateType: s.templateType,
				// M3: plantilla específica. Los llamadores legacy que aún mandan
				// solo templateType dejan NULL → fallback por tipo (compat hacia
				// atrás con el editor viejo desplegado).
				templateId: s.templateId ?? null,
				channel: s.channel,
				recipientTarget: s.recipientTarget ?? 'participant',
				recipientResponsibility: s.recipientResponsibility ?? null,
				condition: s.condition ?? null,
			};
			const current = s.id ? existing.find((e) => e.id === s.id) : undefined;
			if (current) {
				keep.add(current.id);
				if (stepPayloadChanged(current, data)) {
					await stepRepo.update(current.id, data as any);
				}
			} else {
				const created = await stepRepo.save(stepRepo.create({ sequenceId, ...data }) as any);
				keep.add(created.id);
			}
		}
		const remove = existing.filter((e) => !keep.has(e.id));
		if (!remove.length) return { archivedSteps: 0, cancelledPending: 0 };
		// Archivar (soft): repo.update NO pisa @UpdateDateColumn en 0.3.27.
		const now = new Date();
		await stepRepo.update(
			remove.map((r) => r.id),
			{ isArchived: true, updatedAt: now },
		);
		// Cancelar (no borrar) las pending del paso archivado: queued sigue en la
		// bandeja, sent queda como auditoría. UPDATE sin alias (SQLite lo rechaza).
		const res = await AppDataSource.getRepository(ScheduledMessage)
			.createQueryBuilder()
			.update(ScheduledMessage)
			.set({ status: 'cancelled', error: 'paso archivado', updatedAt: now })
			.where('stepId IN (:...stepIds) AND status = :status', {
				stepIds: remove.map((r) => r.id),
				status: 'pending',
			})
			.execute();
		return { archivedSteps: remove.length, cancelledPending: res.affected ?? 0 };
	}

	async deleteSequence(id: string): Promise<boolean> {
		const repo = AppDataSource.getRepository(MessageSequence);
		// Snapshot previo para la auditoría: sus scheduled_messages caen en
		// cascade y no quedan consultables después.
		const seq = await repo.findOne({ where: { id } });
		if (!seq) return false;
		const result = await repo.delete(id);
		const deleted = (result.affected ?? 0) > 0;
		if (deleted) {
			void domainAuditService.logDelete('message_sequence', id, seq, {
				retreatId: seq.retreatId,
				fields: ['name', 'trigger', 'audience', 'isActive', 'maxOverdueDays'],
			});
		}
		return deleted;
	}

	/**
	 * Bandeja de pendientes de WhatsApp (status queued) de un retiro. Cada ítem se
	 * enriquece con `followUpStatus` (estado de seguimiento del participante),
	 * `templateName` (M3: nombre de la plantilla resuelto server-side, id del paso
	 * gana sobre el tipo), `palancasCoordinator`/`palanqueroName` (el palanquero
	 * asignado al caminante: nombre de la responsabilidad y su titular) y
	 * `assignedToName` (display name del usuario que tomó el ítem) para dar
	 * contexto al coordinador antes de enviar.
	 */
	async listQueued(
		retreatId: string,
	): Promise<
		Array<
			ScheduledMessage & {
				followUpStatus?: string | null;
				templateName?: string | null;
				palancasCoordinator?: string | null;
				palanqueroName?: string | null;
				assignedToName?: string | null;
			}
		>
	> {
		const items = await AppDataSource.getRepository(ScheduledMessage).find({
			where: { retreatId, status: 'queued', channel: 'whatsapp' },
			relations: ['participant', 'step'],
			order: { scheduledFor: 'ASC' },
		});
		if (!items.length) return items;
		const followUps = await AppDataSource.getRepository(ParticipantFollowUp).find({
			where: { retreatId },
		});
		const statusByParticipant = new Map(followUps.map((f) => [f.participantId, f.status]));
		// Palanquero assignment lives in retreat_participants.palancasCoordinator as
		// the responsibility NAME ('Palanquero 1'…), not an id — resolve the holder
		// with the same name-match as /responsibilities/palanquero-options.
		const retreatParticipants = await AppDataSource.getRepository(RetreatParticipant).find({
			where: { retreatId, participantId: In([...new Set(items.map((i) => i.participantId))]) },
			select: ['participantId', 'palancasCoordinator'],
		});
		const coordinatorByParticipant = new Map(
			retreatParticipants.map((rp) => [rp.participantId, rp.palancasCoordinator || null]),
		);
		const holderByName = new Map(
			(await findPalanqueroAssignments(retreatId))
				.filter((r) => r.participant)
				.map((r) => [
					r.name,
					`${r.participant!.firstName ?? ''} ${r.participant!.lastName ?? ''}`.trim(),
				]),
		);
		// Display name of whoever took each item (ownership lives in `assignedTo`
		// as a user id): one bulk lookup for the whole queue.
		const assigneeIds = [...new Set(items.map((i) => i.assignedTo).filter((id): id is string => !!id))];
		const nameByAssignee = new Map(
			assigneeIds.length
				? (await AppDataSource.getRepository(User).find({
						where: { id: In(assigneeIds) },
						select: ['id', 'displayName'],
					})).map((u) => [u.id, u.displayName])
				: [],
		);
		const names = await this.buildTemplateNameMaps(retreatId);
		return items.map((it) => {
			const coordinator = coordinatorByParticipant.get(it.participantId) ?? null;
			return Object.assign(it, {
				followUpStatus: statusByParticipant.get(it.participantId) ?? null,
				templateName: names.resolve(it.step, it.templateType),
				palancasCoordinator: coordinator,
				palanqueroName: coordinator ? holderByName.get(coordinator) ?? null : null,
				assignedToName: it.assignedTo ? nameByAssignee.get(it.assignedTo) ?? null : null,
			});
		});
	}

	/**
	 * Listado paginado de los mensajes materializados de un retiro (A1) — la
	 * pestaña "Programados": lo que SALDRÁ (pending), lo que salió (sent), lo que
	 * quedó en bandeja (queued)… Filtra por estado/secuencia/participante/texto,
	 * ordena por fecha de envío (o última actualización) y resuelve la TZ del
	 * retiro en el servidor — el cliente nunca infiere la zona.
	 *
	 * Devuelve un DTO plano (no la entity): la tabla sólo necesita nombre del
	 * participante, no arrastrar su PII completa a una lista.
	 */
	async listScheduled(
		retreatId: string,
		opts: {
			statuses?: string[];
			sequenceId?: string;
			participantId?: string;
			search?: string;
			page?: number;
			limit?: number;
			order?: 'scheduled' | 'recent' | 'name' | 'sequence';
			// A paused row = `pending` of an inactive sequence: it won't go out
			// while the sequence stays off. 'hide' drops them (the tab's default),
			// 'only' lists just them, 'include' (default) keeps the old contract.
			paused?: 'include' | 'hide' | 'only';
			// M6 (D8): template filters use the same composite key the inbox
			// groups by — `step.templateId` when the step points at a concrete
			// template, else the raw `sm.templateType`. Passing BOTH is a plain AND.
			templateId?: string;
			templateType?: string;
			/** User id, or the literal 'unassigned' for rows nobody took. */
			assignedTo?: string;
			/** Row channel ('whatsapp' | 'email'); absent = all channels. */
			channel?: MessageChannel;
		} = {},
	): Promise<{
		items: Array<{
			id: string;
			sequenceId: string;
			stepId: string;
			participantId: string;
			participantName: string;
			templateType: string;
			templateName: string | null;
			/** Template id of the step, when it points at a concrete template. */
			templateId: string | null;
			channel: MessageChannel;
			recipientTarget: string;
			recipientName: string | null;
			status: string;
			scheduledFor: Date;
			error: string | null;
			stepOrder: number | null;
			offsetDays: number | null;
			sendHour: number | null;
			updatedAt: Date;
			assignedTo: string | null;
			assignedToName: string | null;
			/** Minimal participant projection (no PII dump) for row actions. */
			participant: {
				id: string;
				firstName: string | null;
				lastName: string | null;
				cellPhone: string | null;
				emergencyContact1CellPhone: string | null;
				emergencyContact2CellPhone: string | null;
				country: string | null;
			} | null;
		}>;
		total: number;
		page: number;
		totalPages: number;
		timezone: string;
		/** Paused rows matching the other filters, whatever `paused` mode was used. */
		pausedCount: number;
	}> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		// leftJoinAndSelect (no leftJoin plano): el DTO lee participant/step de la
		// entity hidratada. Con tope de 200 filas por página el costo es acotado,
		// y la respuesta al cliente sigue siendo el DTO plano sin PII.
		const qb = repo
			.createQueryBuilder('sm')
			.leftJoinAndSelect('sm.participant', 'participant')
			.leftJoinAndSelect('sm.step', 'step')
			.innerJoin('sm.sequence', 'seq')
			.where('sm.retreatId = :retreatId', { retreatId });
		const statuses = opts.statuses?.length ? opts.statuses : ['pending'];
		qb.andWhere('sm.status IN (:...statuses)', { statuses });
		if (opts.sequenceId) {
			qb.andWhere('sm.sequenceId = :sequenceId', { sequenceId: opts.sequenceId });
		}
		if (opts.participantId) {
			qb.andWhere('sm.participantId = :participantId', { participantId: opts.participantId });
		}
		if (opts.search) {
			qb.andWhere(
				'(participant.firstName LIKE :q OR participant.lastName LIKE :q OR participant.nickname LIKE :q)',
				{ q: `%${opts.search}%` },
			);
		}
		// M6: plantilla por clave compuesta (D3) — el id del paso si apunta a una
		// plantilla concreta; el tipo crudo cubre SOLO los ítems sin plantilla
		// concreta (los que usan la del tipo no aparecen bajo el tipo crudo en la
		// UI, así que el filtro tampoco los trae).
		if (opts.templateId) {
			qb.andWhere('step.templateId = :templateId', { templateId: opts.templateId });
		}
		if (opts.templateType) {
			qb.andWhere('(step.templateId IS NULL AND sm.templateType = :templateType)', {
				templateType: opts.templateType,
			});
		}
		if (opts.assignedTo === 'unassigned') {
			qb.andWhere('sm.assignedTo IS NULL');
		} else if (opts.assignedTo) {
			qb.andWhere('sm.assignedTo = :assignedTo', { assignedTo: opts.assignedTo });
		}
		if (opts.channel) {
			qb.andWhere('sm.channel = :channel', { channel: opts.channel });
		}
		const pausedWhere = "(sm.status = 'pending' AND seq.isActive = :seqActive)";
		const pausedParams = { seqActive: false };
		const pausedCount = await qb.clone().andWhere(pausedWhere, pausedParams).getCount();
		if (opts.paused === 'hide') qb.andWhere(`NOT ${pausedWhere}`, pausedParams);
		else if (opts.paused === 'only') qb.andWhere(pausedWhere, pausedParams);
		const total = await qb.clone().getCount();
		const page = Math.max(1, opts.page ?? 1);
		const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
		if (opts.order === 'recent') {
			qb.orderBy('sm.updatedAt', 'DESC');
		} else if (opts.order === 'name') {
			// Participante: apellido → nombre (mismo desempate del orden por fecha).
			qb.orderBy('participant.lastName', 'ASC').addOrderBy('participant.firstName', 'ASC');
		} else if (opts.order === 'sequence') {
			// La secuencia no viaja en el DTO, pero ordenar por su nombre agrupa
			// las filas de cada una (la fecha desempata dentro del grupo).
			qb.orderBy('seq.name', 'ASC').addOrderBy('sm.scheduledFor', 'ASC');
		} else {
			qb.orderBy('sm.scheduledFor', 'ASC').addOrderBy('participant.lastName', 'ASC');
		}
		// offset/limit (NO skip/take): la paginación de skip/take envuelve en un
		// SELECT DISTINCT subquery que no soporta ORDER BY sobre columnas del join
		// en SQLite ("no such column: distinctAlias.participant_lastName"). Los dos
		// joins son many-to-one → no hay duplicación de filas, offset es seguro.
		qb.offset((page - 1) * limit).limit(limit);
		const rows = await qb.getMany();
		const retreat = await AppDataSource.getRepository(Retreat).findOne({
			where: { id: retreatId },
			relations: ['house'],
		});
		// Sólo si hay filas: en página vacía la consulta sería en vano.
		const names = rows.length ? await this.buildTemplateNameMaps(retreatId) : null;
		// Display name of whoever took each row (bulk, molde listQueued M1).
		const assigneeIds = [...new Set(rows.map((r) => r.assignedTo).filter((id): id is string => !!id))];
		const nameByAssignee = new Map(
			assigneeIds.length
				? (await AppDataSource.getRepository(User).find({
						where: { id: In(assigneeIds) },
						select: ['id', 'displayName'],
					})).map((u) => [u.id, u.displayName])
				: [],
		);
		return {
			items: rows.map((sm) => ({
				id: sm.id,
				sequenceId: sm.sequenceId,
				stepId: sm.stepId,
				participantId: sm.participantId,
				participantName: sm.participant
					? `${sm.participant.firstName || ''} ${sm.participant.lastName || ''}`.trim()
					: '',
				templateType: sm.templateType,
				templateName: names ? names.resolve(sm.step, sm.templateType) : null,
				templateId: sm.step?.templateId ?? null,
				channel: sm.channel,
				recipientTarget: sm.recipientTarget,
				recipientName: sm.recipientName ?? null,
				status: sm.status,
				scheduledFor: sm.scheduledFor,
				error: sm.error ?? null,
				stepOrder: sm.step?.stepOrder ?? null,
				offsetDays: sm.step?.offsetDays ?? null,
				sendHour: sm.step?.sendHour ?? null,
				updatedAt: sm.updatedAt,
				assignedTo: sm.assignedTo ?? null,
				assignedToName: sm.assignedTo ? nameByAssignee.get(sm.assignedTo) ?? null : null,
				participant: sm.participant
					? {
							id: sm.participant.id,
							firstName: sm.participant.firstName ?? null,
							lastName: sm.participant.lastName ?? null,
							cellPhone: sm.participant.cellPhone ?? null,
							emergencyContact1CellPhone: sm.participant.emergencyContact1CellPhone ?? null,
							emergencyContact2CellPhone: sm.participant.emergencyContact2CellPhone ?? null,
							country: sm.participant.country ?? null,
						}
					: null,
			})),
			total,
			page,
			totalPages: Math.max(1, Math.ceil(total / limit)),
			timezone: this.resolveTz(retreat),
			pausedCount,
		};
	}

	/**
	 * Fechas de envío que TENDRÍA cada paso para un participante real (A4): el
	 * editor muestra "→ 12 sep, 9:00 (CDMX)" junto a cada paso. Loopéa
	 * `computeScheduledFor` — la misma función del enrolamiento — para que el
	 * preview y lo materializado nunca diverjan. `null` en un paso = falta el
	 * dato del disparador (fecha de alta, fecha del retiro, cumpleaños…).
	 */
	async schedulePreview(input: {
		retreatId: string;
		participantId: string;
		trigger: MessageSequence['trigger'];
		steps: Array<{ offsetDays?: number; sendHour?: number }>;
	}): Promise<{ dates: Array<Date | null>; past: boolean[]; timezone: string } | null> {
		const [participant, retreat] = await Promise.all([
			AppDataSource.getRepository(Participant).findOne({ where: { id: input.participantId } }),
			AppDataSource.getRepository(Retreat).findOne({
				where: { id: input.retreatId },
				relations: ['house'],
			}),
		]);
		if (!participant || !retreat) return null;
		const tz = this.resolveTz(retreat);
		const joinedAt =
			input.trigger === 'participant_created'
				? (await this.getRetreatJoinDates(input.retreatId, input.participantId)).get(participant.id)
				: undefined;
		const dates = input.steps.map((s) =>
			this.computeScheduledFor(
				input.trigger,
				{ offsetDays: s.offsetDays ?? 0, sendHour: s.sendHour ?? 9 },
				participant,
				retreat,
				joinedAt,
			),
		);
		// M2: misma definición de retroactividad que el enrolamiento, para que
		// el ámbar del editor coincida exactamente con lo que el motor hará al
		// activar. Paso sin fecha (falta el dato del disparador) → false.
		const now = new Date();
		const past = dates.map((d) => (d ? this.isRetroactiveAtEnroll(input.trigger, d, now, tz) : false));
		return { dates, past, timezone: tz };
	}

	/** Paso con su secuencia (para que el controller valide el retiro correcto). */
	async findStepWithSequence(stepId: string) {
		return AppDataSource.getRepository(SequenceStep).findOne({
			where: { id: stepId },
			relations: ['sequence'],
		});
	}

	/**
	 * Reprogramar un paso ya materializado (B1): mueve TODOS sus `pending` a
	 * una fecha absoluta interpretada en la TZ del retiro. `hour` sin valor
	 * conserva el `sendHour` del paso. Sólo toca `pending`: lo `queued` ya está
	 * en la bandeja y lo `sent` es historial. B2 ("encolar ya") es este mismo
	 * método con fecha=ahora; el run encadenado lo dispara el controller.
	 *
	 * Nota birthday: el `occurrenceYear` de las filas NO se recalcula — es el
	 * año que el motor agendó y sigue siendo la clave de idempotencia; el
	 * siguiente ciclo anual lo computa fresh en el re-enrolamiento.
	 */
	async rescheduleStep(
		step: SequenceStep,
		payload: { immediate?: boolean; date?: string; hour?: number },
	): Promise<{ affected: number; scheduledFor: Date }> {
		let target: Date;
		if (payload.immediate) {
			target = new Date();
		} else {
			if (!payload.date) throw new Error('Se requiere immediate o date');
			const [y, m0, d] = payload.date.split('-').map((n) => parseInt(n, 10));
			// La fecha es "de pared" en la TZ del retiro: se resuelve vía la
			// secuencia del paso (el controller ya cargó la relación).
			const retreatRow = await AppDataSource.getRepository(Retreat).findOne({
				where: { id: step.sequence?.retreatId },
			});
			const tz = this.resolveTz(retreatRow);
			target = makeDateInTimezone(y, m0 - 1, d, payload.hour ?? step.sendHour ?? 9, 0, tz);
		}
		const now = new Date();
		const res = await AppDataSource.getRepository(ScheduledMessage)
			.createQueryBuilder()
			.update(ScheduledMessage)
			.set({ scheduledFor: target, updatedAt: now })
			.where('stepId = :stepId AND status = :status', { stepId: step.id, status: 'pending' })
			.execute();
		const affected = res.affected ?? 0;
		// El recurso es el PASO: el UPDATE mueve N pendientes a la misma fecha,
		// así que el conteo va en metadata y no una fila por mensaje.
		void domainAuditService.log({
			action: DomainAuditAction.SEQUENCE_STEP_RESCHEDULE,
			resourceType: 'sequence_step',
			resourceId: step.id,
			retreatId: step.sequence?.retreatId ?? null,
			newValues: { scheduledFor: target },
			metadata: {
				affected,
				immediate: payload.immediate === true,
				...(payload.date ? { date: payload.date } : {}),
				...(payload.hour !== undefined ? { hour: payload.hour } : {}),
			},
		});
		return { affected, scheduledFor: target };
	}

	/**
	 * Second half of a step's "Ejecutar ahora": after rescheduleStep moved its
	 * pending rows to now, process this retreat's queue. processDue also sends
	 * any OTHER due message of the retreat, so the send leaves its own run_now
	 * row with counts — sequence_step.reschedule only records the move.
	 */
	async processDueAfterStepReschedule(retreatId: string, stepId: string): Promise<number> {
		const failedPerRetreat = new Map<string, number>();
		const processed = await this.processDue(
			new Date(),
			undefined,
			retreatId,
			undefined,
			failedPerRetreat,
		);
		// Always logged, like a manual run_now: a person clicked it.
		void domainAuditService.log({
			action: DomainAuditAction.MESSAGE_SEQUENCE_RUN_NOW,
			resourceType: 'message_sequence',
			resourceId: null,
			retreatId,
			metadata: {
				trigger: 'step_reschedule',
				sendNowStepIds: [stepId],
				enrolled: 0,
				processed,
				failed: failedPerRetreat.get(retreatId) ?? 0,
				pastStepsCount: 0,
			},
		});
		return processed;
	}

	/**
	 * Detalle del participante de un pendiente de la bandeja, para que el
	 * coordinador decida si enviar u omitir con todo el contexto a la vista:
	 * notas, cartas/palancas recibidas, estado de seguimiento (+ nota) y las
	 * últimas comunicaciones que se le enviaron. Las notas/palancas se toman de
	 * `retreat_participants` (fuente per-retiro), con fallback al participante.
	 */
	/**
	 * Vista previa de UN paso, resuelta como la resolvería el motor.
	 *
	 * Vive en el servidor porque el cliente no puede calcularla: `resolveRecipient`
	 * es async y consulta la base para `inviter`/`tableLeader`/`responsibility`, y
	 * `resolveContent` arma el contexto `{table.*}` con el roster e inyecta el
	 * enlace de alta de servidores. El preview del cliente pasaba
	 * `recipientTarget` como `contactKey` a secas, lo cual sólo es correcto para
	 * los contactos de emergencia y da un resultado equivocado para los otros.
	 */
	async previewStep(input: {
		retreatId: string;
		participantId: string;
		templateType: string;
		// M3: plantilla específica del paso (la que el editor tiene seleccionada);
		// si no llega o no es del retiro, fallback por tipo como siempre.
		templateId?: string | null;
		channel: MessageChannel;
		recipientTarget: MessageRecipientTarget;
		recipientResponsibility?: string | null;
	}): Promise<{
		content: string;
		recipientName: string | null;
		recipientContact: string | null;
		emptyVariables: string[];
		warning: string | null;
	} | null> {
		const [participant, retreat, template] = await Promise.all([
			AppDataSource.getRepository(Participant).findOne({ where: { id: input.participantId } }),
			AppDataSource.getRepository(Retreat).findOne({ where: { id: input.retreatId } }),
			this.resolveTemplateForStep(input.retreatId, {
				templateId: input.templateId ?? null,
				templateType: input.templateType,
			}),
		]);
		if (!participant || !retreat) return null;
		if (!template) {
			return {
				content: '',
				recipientName: null,
				recipientContact: null,
				emptyVariables: [],
				warning: `El retiro no tiene una plantilla de tipo ${input.templateType}`,
			};
		}
		// M4: mismo canal que el de plantilla faltante — el paso NO despachará
		// (el motor lo salta), el preview no debe pintar un contenido que no
		// va a salir.
		if (hasManualPlaceholder(template.message)) {
			return {
				content: '',
				recipientName: null,
				recipientContact: null,
				emptyVariables: [],
				warning:
					'La plantilla tiene un hueco de envío manual ({custom_message}): edítala antes de usarla en una secuencia',
			};
		}

		// Variables basadas en getters ({participant.paymentRemaining}): el
		// findOne de arriba viene sin relations ni overlay per-retiro.
		const participantForTemplate = await this.hydrateParticipantForTemplateVariables(
			participant,
			input.retreatId,
			template.message,
		);

		const recipient = await this.resolveRecipient(
			participantForTemplate,
			input.recipientTarget,
			input.retreatId,
			input.recipientResponsibility,
		);

		// Un solo armado del roster, compartido por el render y por el chequeo de
		// variables vacías.
		const tableData = template.message.includes('{table.')
			? await this.buildTableData(participantForTemplate.id, input.retreatId)
			: null;
		// Pedido de prendas para {participant.shirt*} (confirmación de camisetas):
		// un solo armado, compartido por render y chequeo de vacías.
		const shirtOrder = template.message.includes('{participant.shirt')
			? await getParticipantShirtOrderSummary(participant.id, input.retreatId)
			: null;
		// Ídem {assignments.*} (briefing de tareas): un solo armado, compartido
		// por render y chequeo de vacías. `undefined` si la plantilla no lo usa.
		const assignmentsData = template.message.includes('{assignments.')
			? await this.buildAssignmentsData(participantForTemplate.id, input.retreatId)
			: undefined;
		// Mismo motivo que en resolveContent: toJSON() en vez de spread para no
		// perder los getters (paymentRemaining, chargeBreakdown, ...) cuando la
		// plantilla combina {participant.shirt*} con otra variable calculada.
		// Se arma desde el participante HIDRATADO: toJSON() resuelve los getters
		// contra las relations y el overlay per-retiro, no contra el findOne pelado.
		const participantWithShirtOrder = shirtOrder
			? {
					...participantForTemplate.toJSON(),
					shirtOrderSummary: shirtOrder.shirtOrderSummary,
					shirtCharge: shirtOrder.shirtCharge,
				}
			: participantForTemplate;

		const content = await this.resolveContent(
			template.message,
			participantForTemplate,
			retreat,
			recipient.contactKey,
			input.retreatId,
			input.channel === 'email',
			tableData,
			shirtOrder,
			// {community.*} sin precompute (lazy en resolveContent); las
			// asignaciones ya están armadas arriba para no repetir consultas.
			undefined,
			assignmentsData,
		);

		// `findEmptyVariables` se evalúa sobre la plantilla CRUDA y su contexto,
		// no sobre el texto ya resuelto (donde las variables ya no están).
		const emptyVariables = findEmptyVariables(
			template.message,
			participantWithShirtOrder as any,
			retreat as any,
			recipient.contactKey,
			null,
			tableData,
			assignmentsData,
		);

		const contact = input.channel === 'email' ? recipient.email : recipient.phone;

		// Mismo criterio que el motor: destinatario sin contacto es accionable.
		let warning: string | null = null;
		if (!recipient.name && !contact) {
			// El mismo texto que el motor pone en `error` al cancelar, para que el
			// preview y el motivo real del log digan lo mismo.
			warning = this.missingRecipientReason(input.recipientTarget);
		} else if (!contact) {
			warning =
				input.channel === 'email'
					? 'El destinatario no tiene correo'
					: 'El destinatario no tiene teléfono';
		}

		return {
			content,
			recipientName: recipient.name || null,
			recipientContact: contact ?? null,
			emptyVariables,
			warning,
		};
	}

	async getQueueItemDetail(id: string): Promise<{
		message: {
			id: string;
			templateType: string;
			// M3: nombre resuelto server-side (templateId del paso primero,
			// fallback por tipo) — la bandeja no adivina desde el tipo crudo.
			templateName: string | null;
			recipientTarget: string;
			recipientName: string | null;
			resolvedContent: string | null;
			scheduledFor: Date;
			status: string;
			retreatId: string;
		};
		participant: {
			id: string;
			firstName: string;
			lastName: string;
			notes: string | null;
			doNotContact: boolean;
		};
		palancas: {
			requested: boolean | null;
			received: string | null;
			notes: string | null;
			coordinator: string | null;
		};
		followUp: { status: string; note: string | null } | null;
		communications: Array<{
			id: string;
			messageType: string;
			templateName: string | null;
			subject: string | null;
			recipientName: string | null;
			sentAt: Date;
		}>;
	} | null> {
		const sm = await AppDataSource.getRepository(ScheduledMessage).findOne({
			where: { id },
			relations: ['participant', 'retreat', 'step'],
		});
		if (!sm || !sm.participant) return null;
		const p = sm.participant;

		// Vista previa: usa el snapshot si existe; si no (pendientes encolados antes
		// de tener snapshot), la resuelve al vuelo desde la plantilla del paso
		// (templateId primero, fallback por tipo — misma resolución que el motor).
		let preview = sm.resolvedContent ?? null;
		if (!preview && sm.retreat) {
			const template = await this.resolveTemplateForStep(sm.retreatId, sm.step ?? undefined);
			if (template) {
				const recipient = await this.resolveRecipient(
					p,
					(sm.recipientTarget || 'participant') as MessageRecipientTarget,
					sm.retreatId,
					sm.step?.recipientResponsibility,
				);
				preview = replaceAllVariables(
					template.message,
					p as any,
					sm.retreat as any,
					recipient.contactKey,
				);
			}
		}

		const rp = await AppDataSource.getRepository(RetreatParticipant).findOne({
			where: { participantId: p.id, retreatId: sm.retreatId },
		});
		const followUp = await AppDataSource.getRepository(ParticipantFollowUp).findOne({
			where: { participantId: p.id, retreatId: sm.retreatId },
		});
		const comms = await AppDataSource.getRepository(ParticipantCommunication).find({
			where: { participantId: p.id, retreatId: sm.retreatId },
			order: { sentAt: 'DESC' },
			take: 10,
		});

		return {
			message: {
				id: sm.id,
				templateType: sm.templateType,
				templateName: (await this.resolveTemplateForStep(sm.retreatId, sm.step ?? undefined))?.name ?? null,
				recipientTarget: sm.recipientTarget || 'participant',
				recipientName: sm.recipientName ?? null,
				resolvedContent: preview,
				scheduledFor: sm.scheduledFor,
				status: sm.status,
				retreatId: sm.retreatId,
			},
			participant: {
				id: p.id,
				firstName: p.firstName,
				lastName: p.lastName,
				notes: rp?.notes ?? p.notes ?? null,
				doNotContact: !!p.doNotContact,
			},
			palancas: {
				requested: rp?.palancasRequested ?? null,
				received: rp?.palancasReceived ?? null,
				notes: rp?.palancasNotes ?? null,
				coordinator: rp?.palancasCoordinator ?? null,
			},
			followUp: followUp ? { status: followUp.status, note: followUp.note ?? null } : null,
			communications: comms.map((c) => ({
				id: c.id,
				messageType: c.messageType,
				templateName: c.templateName ?? null,
				subject: c.subject ?? null,
				recipientName: c.recipientName ?? null,
				sentAt: c.sentAt,
			})),
		};
	}

	/**
	 * Máquina de estados de las acciones manuales sobre scheduled_messages.
	 * Una sola fuente de verdad para qué acción es legal desde qué estado:
	 *  - `sent`/`cancelled` son terminales de auditoría: nada sale de ellos.
	 *  - `processing` es transient del motor (claim de processDue): ninguna acción
	 *    manual lo toma como origen — la fila está enviándose justo ahora.
	 */
	private static readonly MANUAL_TRANSITIONS: Record<
		string,
		{ from: ScheduledMessageStatus[]; label: string }
	> = {
		dispatch: { from: ['queued'], label: 'marcar como enviado' },
		skip: { from: ['queued'], label: 'omitir' },
		retry: { from: ['failed', 'skipped'], label: 'reintentar' },
		discard: { from: ['pending', 'queued', 'failed', 'skipped'], label: 'descartar' },
		assign: { from: ['queued'], label: 'asignar' },
	};

	/**
	 * Valida que la acción manual sea legal desde el estado actual de la fila.
	 * Lanza InvalidTransitionError (→ 409 en el controller) si no lo es.
	 */
	private assertTransition(sm: ScheduledMessage, action: string): void {
		const rule = MessageSequenceService.MANUAL_TRANSITIONS[action];
		if (!rule) throw new Error(`Acción manual desconocida: ${action}`);
		if (!rule.from.includes(sm.status)) {
			throw new InvalidTransitionError(sm.status, rule.label, rule.from);
		}
	}

	/**
	 * Marca un pendiente de WhatsApp como despachado (el coordinador YA lo envió).
	 *
	 * Update CONDICIONAL sobre `status='queued'`: si dos coordinadores tienen la
	 * bandeja abierta a la vez, el segundo recibe `affected=0` → 409, en vez de
	 * pisar la marca del primero o "despachar" algo que el otro ya omitió.
	 * `updatedAt` va explícito (repo.update NO pisa @UpdateDateColumn solo).
	 */
	async markDispatched(id: string, userId?: string | null): Promise<ScheduledMessage | null> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const res = await repo.update(
			{ id, status: 'queued' },
			{
				status: 'sent',
				sentAt: new Date(),
				dispatchedBy: userId ?? null,
				updatedAt: new Date(),
			},
		);
		if (!res.affected) {
			// Distinguir 404 (no existe) de 409 (existe pero ya no está queued).
			const existing = await repo.findOne({ where: { id } });
			if (!existing) return null;
			throw new InvalidTransitionError(existing.status, 'marcar como enviado', ['queued']);
		}
		const sm = await repo.findOne({ where: { id } });
		// El historial del participante ("Mensajes ya enviados" del detalle) se
		// alimenta de participant_communications: sin esto, el despacho manual
		// de WhatsApp quedaba sin rastro (incidente 2026-09-12).
		if (sm) {
			await this.recordWhatsappCommunication(sm, userId);
			emitSequenceQueueChanged({
				retreatId: sm.retreatId,
				action: 'dispatched',
				scheduledMessageIds: [sm.id],
			});
			void domainAuditService.log({
				action: DomainAuditAction.SCHEDULED_MESSAGE_DISPATCH,
				resourceType: 'scheduled_message',
				resourceId: sm.id,
				retreatId: sm.retreatId,
				oldValues: { status: 'queued' },
				newValues: { status: 'sent', dispatchedBy: userId ?? null },
				metadata: { channel: sm.channel },
			});
		}
		return sm;
	}

	/**
	 * Registra que el coordinador ABRIÓ el deep-link (≠ enviado). No cambia el
	 * status: el pendiente sigue en la bandeja hasta confirmarse el envío real.
	 */
	async markOpened(id: string): Promise<ScheduledMessage | null> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const sm = await repo.findOne({ where: { id } });
		if (!sm) return null;
		sm.openedAt = new Date();
		const saved = await repo.save(sm);
		emitSequenceQueueChanged({ retreatId: saved.retreatId, action: 'opened', scheduledMessageIds: [saved.id] });
		return saved;
	}

	/** Asigna (o reasigna) el pendiente a un coordinador responsable de enviarlo. */
	/** Carga un mensaje programado sin mutarlo (para validar acceso antes de actuar). */
	async getScheduledById(id: string): Promise<ScheduledMessage | null> {
		return AppDataSource.getRepository(ScheduledMessage).findOne({ where: { id } });
	}

	async assign(id: string, userId: string | null): Promise<ScheduledMessage | null> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const sm = await repo.findOne({ where: { id } });
		if (!sm) return null;
		// Sólo pendientes de la bandeja (queued): asignar un enviado/cancelado no
		// tiene a quién responsabilizar y contamina la auditoría de ownership.
		this.assertTransition(sm, 'assign');
		const previousAssignee = sm.assignedTo ?? null;
		sm.assignedTo = userId;
		const saved = await repo.save(sm);
		emitSequenceQueueChanged({ retreatId: saved.retreatId, action: 'assigned', scheduledMessageIds: [saved.id] });
		void domainAuditService.logUpdate('scheduled_message', id, { assignedTo: previousAssignee }, { assignedTo: userId }, {
			retreatId: saved.retreatId,
			action: DomainAuditAction.SCHEDULED_MESSAGE_ASSIGN,
		});
		return saved;
	}

	/** Omite un pendiente (no se enviará): el coordinador decidió saltarlo. */
	async markSkipped(id: string, userId?: string | null): Promise<ScheduledMessage | null> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const sm = await repo.findOne({ where: { id } });
		if (!sm) return null;
		this.assertTransition(sm, 'skip');
		const previousStatus = sm.status;
		sm.status = 'skipped';
		sm.error = 'omitido manualmente';
		sm.dispatchedBy = userId ?? null;
		const saved = await repo.save(sm);
		emitSequenceQueueChanged({ retreatId: saved.retreatId, action: 'skipped', scheduledMessageIds: [saved.id] });
		void domainAuditService.log({
			action: DomainAuditAction.SCHEDULED_MESSAGE_SKIP,
			resourceType: 'scheduled_message',
			resourceId: id,
			retreatId: saved.retreatId,
			oldValues: { status: previousStatus },
			newValues: { status: 'skipped' },
			metadata: { reason: sm.error },
		});
		return saved;
	}

	/**
	 * Re-encola un mensaje (típicamente uno `failed`) para que vuelva a intentarse:
	 * resetea los reintentos y lo marca `pending` con vencimiento ahora. El próximo
	 * ciclo del cron (o "Procesar ahora") lo procesará. Útil tras corregir el dato
	 * que lo hizo fallar (email/teléfono faltante, SMTP, etc.).
	 */
	async retryScheduled(id: string, userId?: string | null): Promise<ScheduledMessage | null> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const sm = await repo.findOne({ where: { id } });
		if (!sm) return null;
		this.assertTransition(sm, 'retry');
		const previousStatus = sm.status;
		sm.status = 'pending';
		sm.attempts = 0;
		sm.error = null;
		sm.scheduledFor = new Date();
		sm.dispatchedBy = userId ?? null;
		const saved = await repo.save(sm);
		emitSequenceQueueChanged({ retreatId: saved.retreatId, action: 'retried', scheduledMessageIds: [saved.id] });
		void domainAuditService.log({
			action: DomainAuditAction.SCHEDULED_MESSAGE_RETRY,
			resourceType: 'scheduled_message',
			resourceId: id,
			retreatId: saved.retreatId,
			oldValues: { status: previousStatus },
			newValues: { status: 'pending', scheduledFor: sm.scheduledFor },
		});
		return saved;
	}

	/**
	 * Descarta un mensaje con problema: lo saca de la lista de problemas
	 * (estado `cancelled`) sin enviarlo y sin que el cron lo reintente ni reaparezca.
	 * Deja registro para auditoría.
	 */
	async discardScheduled(id: string, userId?: string | null): Promise<ScheduledMessage | null> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const sm = await repo.findOne({ where: { id } });
		if (!sm) return null;
		this.assertTransition(sm, 'discard');
		const previousStatus = sm.status;
		sm.status = 'cancelled';
		sm.error = 'descartado por el coordinador';
		sm.dispatchedBy = userId ?? null;
		const saved = await repo.save(sm);
		emitSequenceQueueChanged({ retreatId: saved.retreatId, action: 'discarded', scheduledMessageIds: [saved.id] });
		void domainAuditService.log({
			action: DomainAuditAction.SCHEDULED_MESSAGE_DISCARD,
			resourceType: 'scheduled_message',
			resourceId: id,
			retreatId: saved.retreatId,
			oldValues: { status: previousStatus },
			newValues: { status: 'cancelled' },
			metadata: { reason: sm.error },
		});
		return saved;
	}

	/**
	 * Acción masiva sobre los mensajes con problema (failed/skipped) de un retiro:
	 *  - 'retry'   → los re-encola (pending, attempts=0, vencimiento ahora).
	 *  - 'discard' → los descarta (cancelled): salen de la lista y no reaparecen.
	 *
	 * `ids` opcional acota el UPDATE a las filas visibles/filtradas en la UI (el
	 * bulk de "Problemas" sobre una búsqueda activa); tope de 500 por IN gigantes.
	 *
	 * Un solo UPDATE y `res.affected` como conteo REAL: el count-then-update de
	 * antes reportaba filas que la carrera ya había movido. OJO SQLite: sin alias
	 * en el update (columnas sin prefijo) y `new Date()` explícito para las fechas
	 * — `datetime('now')` escribía UTC crudo sin pasar por el DateTimeTransformer,
	 * y qb.update() NO pisa @UpdateDateColumn solo (TypeORM 0.3.27).
	 */
	async bulkResolveIssues(
		retreatId: string,
		action: 'retry' | 'discard',
		ids?: string[],
	): Promise<number> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const qb = repo
			.createQueryBuilder()
			.update(ScheduledMessage)
			.where('retreatId = :retreatId', { retreatId })
			.andWhere("status IN ('failed','skipped')");
		if (ids?.length) {
			qb.andWhere('id IN (:...ids)', { ids: ids.slice(0, 500) });
		}
		const now = new Date();
		if (action === 'retry') {
			qb.set({
				status: 'pending',
				attempts: 0,
				error: null,
				scheduledFor: now,
				updatedAt: now,
			});
		} else {
			qb.set({ status: 'cancelled', error: 'descartado (masivo)', updatedAt: now });
		}
		const res = await qb.execute();
		const affected = res.affected ?? 0;
		if (affected > 0) {
			void domainAuditService.log({
				action: DomainAuditAction.SCHEDULED_MESSAGE_BULK_RESOLVE,
				resourceType: 'scheduled_message',
				resourceId: null,
				retreatId,
				metadata: { bulkAction: action, affected, idsCount: ids?.length ?? null },
			});
		}
		return affected;
	}

	/**
	 * Re-resuelve el contenido de los mensajes de WhatsApp ya `queued` de un retiro
	 * contra la plantilla VIGENTE (snapshot `resolvedContent`/`resolvedContact`/
	 * `recipientName`). Útil tras editar una plantilla: la bandeja muestra el
	 * snapshot congelado al encolar, así que esto lo "renueva" sin cambiar su
	 * programación ni re-enrolar.
	 *
	 * Devuelve `{ regenerated, skipped }`: los saltados (participante/plantilla
	 * desaparecidos, sin teléfono, o sin el contexto que exige la plantilla —
	 * `{table.*}` sin mesa, `{community.*}` sin comunidad) conservan su snapshot
	 * anterior en vez de quedar con placeholders literales.
	 */
	async regenerateQueuedForRetreat(retreatId: string): Promise<{
		regenerated: number;
		skipped: number;
	}> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const queued = await repo
			.createQueryBuilder('sm')
			.leftJoinAndSelect('sm.participant', 'participant')
			.leftJoinAndSelect('sm.retreat', 'retreat')
			.leftJoinAndSelect('sm.step', 'step')
			.where('sm.retreatId = :retreatId', { retreatId })
			.andWhere("sm.status = 'queued'")
			.andWhere("sm.channel = 'whatsapp'")
			.getMany();

		let regenerated = 0;
		let skipped = 0;
		for (const sm of queued) {
			const participant = sm.participant;
			const retreat = sm.retreat;
			if (!participant || !retreat) {
				skipped++;
				continue;
			}
			const template = await this.resolveTemplateForStep(retreatId, sm.step ?? undefined);
			if (!template) {
				skipped++;
				continue;
			}
			// M4: hueco de envío manual — "renovar" el snapshot con el marcador
			// literal es peor que conservar el viejo; quien lo corrige edita la
			// plantilla (el motor ya no la despacha con el hueco).
			if (hasManualPlaceholder(template.message)) {
				skipped++;
				continue;
			}
			// Variables basadas en getters ({participant.paymentRemaining}): el
			// participante del join viene sin relations ni overlay per-retiro — sin
			// hidratar, el saldo se regeneraba en $0.00 (pariente de aac190fe).
			const participantForTemplate = await this.hydrateParticipantForTemplateVariables(
				participant,
				retreatId,
				template.message,
			);
			const target = (sm.recipientTarget || 'participant') as MessageRecipientTarget;
			const recipient = await this.resolveRecipient(
				participantForTemplate,
				target,
				retreatId,
				sm.step?.recipientResponsibility,
			);
			if (!recipient.phone) {
				skipped++;
				continue;
			}
			// Mismas guardas de contexto que processDue: sin mesa/comunidad real el
			// render saldría con placeholders literales — mejor conservar el
			// snapshot viejo que "renovarlo" a algo inservible.
			const tableData = template.message.includes('{table.')
				? await this.buildTableData(participant.id, retreatId)
				: null;
			if (template.message.includes('{table.') && !tableData) {
				skipped++;
				continue;
			}
			if (template.message.includes('{community.') && !retreat.communityId) {
				skipped++;
				continue;
			}
			// {assignments.*} SIN skip-guard a propósito (decisión D4): a
			// diferencia de la mesa, "sin tareas" es contenido válido del briefing
			// — un servidor sin asignaciones sí debe regenerar su snapshot.
			const assignmentsData = template.message.includes('{assignments.')
				? await this.buildAssignmentsData(participant.id, retreatId)
				: undefined;
			sm.resolvedContent = await this.resolveContent(
				template.message,
				participantForTemplate,
				retreat,
				recipient.contactKey,
				retreatId,
				false,
				tableData,
				undefined, // shirtOrder sin precompute (lazy en resolveContent)
				undefined, // {community.*} sin precompute (guard propio arriba)
				assignmentsData,
			);
			sm.resolvedContact = recipient.phone;
			sm.recipientName = recipient.name;
			await repo.save(sm);
			regenerated++;
		}
		if (regenerated > 0 || skipped > 0) {
			void domainAuditService.log({
				action: DomainAuditAction.MESSAGE_SEQUENCE_REGENERATE_QUEUE,
				resourceType: 'message_sequence',
				resourceId: null,
				retreatId,
				metadata: { regenerated, skipped },
			});
		}
		return { regenerated, skipped };
	}

	/**
	 * Observabilidad: conteo de mensajes por secuencia y estado
	 * (sent/queued/skipped/failed/cancelled/pending) para el retiro.
	 * → { [sequenceId]: { [status]: count } }
	 */
	async getStatsByRetreat(retreatId: string): Promise<Record<string, Record<string, number>>> {
		const rows = await AppDataSource.getRepository(ScheduledMessage)
			.createQueryBuilder('sm')
			.select('sm.sequenceId', 'sequenceId')
			.addSelect('sm.status', 'status')
			.addSelect('COUNT(*)', 'count')
			.where('sm.retreatId = :retreatId', { retreatId })
			.groupBy('sm.sequenceId')
			.addGroupBy('sm.status')
			.getRawMany();
		const out: Record<string, Record<string, number>> = {};
		for (const r of rows) {
			(out[r.sequenceId] ||= {})[r.status] = Number(r.count);
		}
		return out;
	}

	/**
	 * Same counts broken down by step → { [stepId]: { [status]: count } }, so a
	 * sequence card can show where each step's messages are (e.g. "Paso 1: 28
	 * en cola, 1 enviado") without querying Programados.
	 */
	async getStepStatsByRetreat(retreatId: string): Promise<Record<string, Record<string, number>>> {
		const rows = await AppDataSource.getRepository(ScheduledMessage)
			.createQueryBuilder('sm')
			.select('sm.stepId', 'stepId')
			.addSelect('sm.status', 'status')
			.addSelect('COUNT(*)', 'count')
			.where('sm.retreatId = :retreatId', { retreatId })
			.groupBy('sm.stepId')
			.addGroupBy('sm.status')
			.getRawMany();
		const out: Record<string, Record<string, number>> = {};
		for (const r of rows) {
			(out[r.stepId] ||= {})[r.status] = Number(r.count);
		}
		return out;
	}

	/**
	 * Mensajes con problema (omitidos o fallidos) del retiro, con el participante
	 * y el motivo (`error`), para que el coordinador sepa qué no salió y por qué.
	 *
	 * Devuelve `{ items, total }`: `total` es el conteo REAL de problemas (sin
	 * cap) para que el contador del tab no mienta cuando hay más de `limit` —
	 * la UI pagina con "cargar más" (offset) en vez de recortar en silencio.
	 *
	 * v1.1 M7: cada ítem es un DTO plano (molde listScheduled) con
	 * `templateName` resuelto server-side, `templateId` del paso, `assignedTo` +
	 * `assignedToName` (lookup bulk molde M1) y una proyección mínima del
	 * participante — la entity cruda viajaba con TODO el participante (notas,
	 * correos: PII que la lista no usa).
	 */
	async getIssuesByRetreat(
		retreatId: string,
		opts: { limit?: number; offset?: number } = {},
	): Promise<{
		items: Array<{
			id: string;
			sequenceId: string;
			stepId: string;
			participantId: string;
			templateType: string;
			templateName: string | null;
			/** Template id of the step, when it points at a concrete template. */
			templateId: string | null;
			channel: MessageChannel;
			recipientTarget: string;
			recipientName: string | null;
			status: string;
			scheduledFor: Date;
			error: string | null;
			updatedAt: Date;
			assignedTo: string | null;
			assignedToName: string | null;
			/** Minimal participant projection (no PII dump) for row actions. */
			participant: {
				id: string;
				firstName: string | null;
				lastName: string | null;
				cellPhone: string | null;
				emergencyContact1CellPhone: string | null;
				emergencyContact2CellPhone: string | null;
				country: string | null;
			} | null;
		}>;
		total: number;
	}> {
		const repo = AppDataSource.getRepository(ScheduledMessage);
		const where = [
			{ retreatId, status: 'skipped' as const },
			{ retreatId, status: 'failed' as const },
		];
		// Orden sobre columna de la tabla raíz → skip/take es seguro aquí (el
		// problema del DISTINCT subquery solo aparece ordenando por el join).
		const [items, total] = await Promise.all([
			repo.find({
				where,
				relations: ['participant', 'step'],
				order: { updatedAt: 'DESC' },
				take: opts.limit ?? 100,
				skip: opts.offset ?? 0,
			}),
			repo.count({ where }),
		]);
		if (!items.length) return { items: [], total };
		const names = await this.buildTemplateNameMaps(retreatId);
		// Display name of whoever took each item (bulk, molde listQueued M1).
		const assigneeIds = [...new Set(items.map((i) => i.assignedTo).filter((id): id is string => !!id))];
		const nameByAssignee = new Map(
			assigneeIds.length
				? (await AppDataSource.getRepository(User).find({
						where: { id: In(assigneeIds) },
						select: ['id', 'displayName'],
					})).map((u) => [u.id, u.displayName])
				: [],
		);
		return {
			items: items.map((it) => ({
				id: it.id,
				sequenceId: it.sequenceId,
				stepId: it.stepId,
				participantId: it.participantId,
				templateType: it.templateType,
				templateName: names.resolve(it.step, it.templateType),
				templateId: it.step?.templateId ?? null,
				channel: it.channel,
				recipientTarget: it.recipientTarget,
				recipientName: it.recipientName ?? null,
				status: it.status,
				scheduledFor: it.scheduledFor,
				error: it.error ?? null,
				updatedAt: it.updatedAt,
				assignedTo: it.assignedTo ?? null,
				assignedToName: it.assignedTo ? nameByAssignee.get(it.assignedTo) ?? null : null,
				participant: it.participant
					? {
							id: it.participant.id,
							firstName: it.participant.firstName ?? null,
							lastName: it.participant.lastName ?? null,
							cellPhone: it.participant.cellPhone ?? null,
							emergencyContact1CellPhone: it.participant.emergencyContact1CellPhone ?? null,
							emergencyContact2CellPhone: it.participant.emergencyContact2CellPhone ?? null,
							country: it.participant.country ?? null,
						}
					: null,
			})),
			total,
		};
	}

	/**
	 * Enrola + procesa AHORA las secuencias activas de un retiro. Lo usan el alta
	 * de un participante (para que los pasos `participant_created` offset-0 —
	 * bienvenida, privacidad, aviso al palanquero — salgan al momento, sin esperar
	 * al cron horario) y el endpoint manual "Procesar ahora" del controller (#11:
	 * una sola implementación, sin duplicar la rutina en el controller).
	 */
	async runForRetreat(
		retreatId: string,
		opts: { sendNowStepIds?: readonly string[]; trigger?: 'manual' | 'participant_create' } = {},
	): Promise<SequenceRunResult> {
		const sequences = await this.findByRetreat(retreatId);
		// Only this retreat's sequences are walked, so step ids from another
		// retreat in `sendNowStepIds` have nothing to match and are ignored.
		const sendNow = new Set(opts.sendNowStepIds ?? []);
		let enrolled = 0;
		const pastSteps: SequencePastStep[] = [];
		for (const seq of sequences) {
			if (!seq.isActive) continue;
			const result = await this.enrollSequenceDetailed(seq, new Date(), sendNow);
			enrolled += result.created;
			pastSteps.push(...result.pastSteps);
		}
		// Scopeado a este retiro: el alta de un participante no debe disparar envíos
		// de otros retiros.
		const failedPerRetreat = new Map<string, number>();
		const processed = await this.processDue(
			new Date(),
			undefined,
			retreatId,
			undefined,
			failedPerRetreat,
		);
		const failed = failedPerRetreat.get(retreatId) ?? 0;
		// Manual runs always leave a row — even a no-op one records the
		// operator's intent, which is exactly what the incident post-mortem
		// needed. Automatic runs (participant signup) only log when something
		// actually happened: otherwise every signup adds an empty run_now row.
		const trigger = opts.trigger ?? 'participant_create';
		if (trigger === 'manual' || enrolled > 0 || processed > 0 || failed > 0 || pastSteps.length > 0) {
			void domainAuditService.log({
				action: DomainAuditAction.MESSAGE_SEQUENCE_RUN_NOW,
				resourceType: 'message_sequence',
				resourceId: null,
				retreatId,
				// El actor sale del auditContext: "Ejecutar ahora" manual o el alta
				// de participantes que dispara la corrida — ambos son personas.
				metadata: {
					trigger,
					sendNowStepIds: [...(opts.sendNowStepIds ?? [])],
					enrolled,
					processed,
					failed,
					pastStepsCount: pastSteps.length,
				},
			});
		}
		return { enrolled, processed, pastSteps };
	}

	/**
	 * Late-enrollment check for the UI: which past-dated steps is the M2 guard
	 * currently suppressing for this retreat — only people who still lack the
	 * message (sent/skipped rows don't count, so an executed or dismissed
	 * "Ejecutar" stops reporting). Walks the real enrollment on purpose: same
	 * audience/guard/closed-retreat rules as the engine, and it is idempotent
	 * (the hourly cron does the same work). Unlike `runForRetreat` it never
	 * calls `processDue`: checking must not send or queue anything.
	 */
	async listPastDueSteps(retreatId: string): Promise<SequencePastStep[]> {
		const sequences = await this.findByRetreat(retreatId);
		const pastSteps: SequencePastStep[] = [];
		for (const seq of sequences) {
			if (!seq.isActive) continue;
			const result = await this.enrollSequenceDetailed(seq, new Date());
			pastSteps.push(...result.pastSteps);
		}
		return pastSteps;
	}

	/**
	 * Siembra las secuencias de "registro" de un retiro (las que reemplazan los
	 * envíos automáticos del alta). Idempotente por nombre. Respeta los flags del
	 * retiro: `notifyParticipant`/`notifyInviter` (false ⇒ se crean inactivas).
	 */
	async createDefaultMessageSequencesForRetreat(retreat: {
		id: string;
		notifyParticipant?: boolean | null;
		notifyInviter?: boolean | null;
		notifyPalanqueros?: number[] | null;
	}): Promise<void> {
		const notifyParticipant = retreat.notifyParticipant !== false;
		const notifyInviter = retreat.notifyInviter !== false;
		const palanqueroActive = (retreat.notifyPalanqueros?.length ?? 0) > 0;
		const defs: Array<{
			name: string;
			audience: MessageSequence['audience'];
			isActive: boolean;
			steps: StepSyncInput[];
		}> = [
			{
				name: 'Bienvenida al caminante',
				audience: 'walker',
				isActive: notifyParticipant,
				steps: [
					{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'WALKER_WELCOME', channel: 'whatsapp' },
				],
			},
			{
				name: 'Bienvenida al servidor',
				audience: 'server',
				isActive: notifyParticipant,
				steps: [
					{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'SERVER_WELCOME', channel: 'whatsapp' },
				],
			},
			{
				name: 'Aviso de privacidad',
				audience: 'all',
				isActive: notifyParticipant,
				steps: [
					{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'PRIVACY_DATA_DELETE', channel: 'whatsapp' },
				],
			},
			{
				// Aviso al INVITADOR personal del caminante (servidor en invitedBy).
				name: 'Aviso al invitador (nuevo caminante)',
				audience: 'walker',
				isActive: notifyInviter,
				steps: [
					{ stepOrder: 0, offsetDays: 0, sendHour: 9, templateType: 'GENERAL', channel: 'whatsapp', recipientTarget: 'inviter' },
				],
			},
			{
				// Aviso a los PALANQUEROS (responsabilidad "Palanquero 1/2/3"): un paso
				// por palanquero; el que no tenga titular se omite al procesar.
				name: 'Aviso al palanquero (nuevo caminante)',
				audience: 'walker',
				isActive: palanqueroActive,
				steps: [1, 2, 3].map((n, i) => ({
					stepOrder: i,
					offsetDays: 0,
					sendHour: 9,
					templateType: 'PALANQUERO_NEW_WALKER',
					channel: 'whatsapp' as const,
					recipientTarget: 'responsibility' as const,
					recipientResponsibility: `Palanquero ${n}`,
				})),
			},
		];

		const existing = await AppDataSource.getRepository(MessageSequence).find({
			where: { retreatId: retreat.id },
			select: ['name'],
		});
		const have = new Set(existing.map((e) => e.name));
		// M6: seeded steps are born pinned to the type's default template (the
		// retreat's templates are copied before this runs), so adding another
		// template of the same type later never changes what they send.
		const templateIdByType = new Map<string, string | null>();
		const pinnedTemplateId = async (type: string) => {
			if (!templateIdByType.has(type)) {
				templateIdByType.set(type, (await findDefaultTemplateForType(retreat.id, type))?.id ?? null);
			}
			return templateIdByType.get(type) ?? null;
		};
		for (const d of defs) {
			if (have.has(d.name)) continue;
			const steps: StepSyncInput[] = [];
			for (const s of d.steps) steps.push({ ...s, templateId: await pinnedTemplateId(s.templateType) });
			await this.createSequence({
				name: d.name,
				retreatId: retreat.id,
				trigger: 'participant_created',
				audience: d.audience,
				isActive: d.isActive,
				steps,
			});
		}
	}
}

export const messageSequenceService = MessageSequenceService.getInstance();
