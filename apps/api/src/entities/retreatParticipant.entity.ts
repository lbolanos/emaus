import {
	Entity,
	PrimaryGeneratedColumn,
	Column,
	ManyToOne,
	JoinColumn,
	CreateDateColumn,
	OneToMany,
} from 'typeorm';
import { User } from './user.entity';
import { Participant } from './participant.entity';
import { Retreat } from './retreat.entity';
import { TableMesa } from './tableMesa.entity';
import { Letter } from './letter.entity';

@Entity('retreat_participants')
export class RetreatParticipant {
	@PrimaryGeneratedColumn('uuid')
	id!: string;

	@Column({ type: 'uuid', nullable: true })
	userId?: string | null;

	@ManyToOne(() => User, { onDelete: 'CASCADE', nullable: true })
	@JoinColumn({ name: 'userId' })
	user?: User | null;

	@Column({ type: 'uuid', nullable: true })
	participantId?: string | null;

	@ManyToOne(() => Participant, { onDelete: 'SET NULL', nullable: true })
	@JoinColumn({ name: 'participantId' })
	participant?: Participant | null;

	@Column({ type: 'uuid' })
	retreatId!: string;

	@ManyToOne(() => Retreat, (retreat) => retreat.retreatParticipants, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'retreatId' })
	retreat!: Retreat;

	@Column({ type: 'varchar' })
	roleInRetreat!: string;

	@Column({ type: 'boolean', default: false })
	isPrimaryRetreat!: boolean; // Marks if this is their "main" retreat

	@Column({ type: 'text', nullable: true })
	notes?: string;

	@Column({ type: 'json', nullable: true })
	metadata?: Record<string, any>; // Flexible storage for additional data

	@CreateDateColumn()
	createdAt!: Date;

	// When the row last stopped being 'waiting'. Set only by syncRetreatFields.
	@Column({ type: 'datetime', nullable: true })
	leftWaitingListAt?: Date | null;

	// ---- Retreat-specific snapshot fields ----

	@Column({ type: 'varchar', nullable: true })
	type?: string | null;

	@Column({ type: 'boolean', default: false })
	isCancelled!: boolean;

	@Column({ type: 'uuid', nullable: true })
	tableId?: string | null;

	@ManyToOne(() => TableMesa, (table) => table.walkers, { onDelete: 'SET NULL', nullable: true })
	@JoinColumn({ name: 'tableId' })
	tableMesa?: TableMesa | null;

	@Column({ type: 'integer', nullable: true })
	idOnRetreat?: number | null;

	@Column({ type: 'varchar', length: 20, nullable: true })
	familyFriendColor?: string | null;

	// Vínculo de pareja (retiros de matrimonios): Participant.id del otro cónyuge en este
	// retiro. Simétrico por diseño — ambos lados se escriben en la misma transacción y se
	// nulifican juntos. Sin FK física; la integridad vive en participantService.
	@Column({ type: 'varchar', nullable: true })
	spouseParticipantId?: string | null;

	@Column({ type: 'boolean', default: false })
	checkedIn!: boolean;

	@Column({ type: 'datetime', nullable: true })
	checkedInAt?: Date | null;

	// Confirmación de asistencia (el líder/coordinador llama al caminante antes
	// del retiro): pending = por contactar, confirmed = confirmó, declined = no asiste.
	// Distinto de checkedIn (registro de llegada en recepción).
	@Column({ type: 'varchar', default: 'pending' })
	attendanceConfirmation!: 'pending' | 'confirmed' | 'declined';

	@Column({ type: 'boolean', default: false })
	bagMade!: boolean;

	// Resultado manual del flujo SERVER_SHIRT_CONFIRMATION (secuencia de WhatsApp
	// "Confirmación de camisetas (servidores)"): timestamp cuando el coordinador
	// marcó que el servidor confirmó su pedido de prendas (tallas + cargo).
	// NULL = sin confirmar.
	@Column({ type: 'datetime', nullable: true })
	shirtOrderConfirmedAt?: Date | null;

	// Becado = exento de todo (paz y salvo v2): si isScholarship, el monto esperado es 0
	// independientemente de cobro/comidas/deudas.
	@Column({ type: 'boolean', default: false })
	isScholarship!: boolean;

	// The participant promised to pay on arrival at the retreat house.
	// It does NOT waive the charge: it only switches the derived status to
	// 'pays_at_house' while there is a pending balance (scholarship wins if both).
	@Column({ type: 'boolean', default: false })
	paysAtHouse!: boolean;

	// Caso especial: el palanquero marca un caminante que el coordinador debe revisar
	// antes del retiro (habitación aparte, salud, otra). Régimen de salud: los tres
	// campos están en SENSITIVE_HEALTH_FIELDS, así que solo quien tiene
	// `participant:health` los lee o escribe. Al desmarcar se limpian categoría y nota
	// del caso (nunca `notes`); la traza queda en el domain-audit del update.
	@Column({ type: 'boolean', default: false })
	specialCase!: boolean;

	// 'room' | 'health' | 'other' (validado por el zod de participantSchema).
	@Column({ type: 'varchar', nullable: true })
	specialCaseCategory?: string | null;

	@Column({ type: 'text', nullable: true })
	specialCaseNotes?: string | null;

	// Informativo/auditoría: el monto de beca otorgado. NO afecta el cálculo de paz y
	// salvo (isScholarship ya exime de todo); solo se usa como referencia y para validar
	// que no supere el cobro del retiro.
	@Column({ type: 'decimal', precision: 10, scale: 2, nullable: true })
	scholarshipAmount?: number | null;

	// ---- Comidas (per-retreat, para el cálculo de paz y salvo) ----

	// Angelitos (type='partial_server'): nº de comidas que toma → se cobra mealCount × mealCost.
	@Column({ type: 'integer', nullable: true })
	mealCount?: number | null;

	// Servidores (type='server'): si toma la comida del viernes → se cobra 1 × mealCost.
	@Column({ type: 'boolean', nullable: true })
	takesFridayMeal?: boolean | null;

	// ---- Palancas (per-retreat) ----

	@Column({ type: 'varchar', nullable: true })
	palancasCoordinator?: string | null;

	@Column({ type: 'boolean', nullable: true })
	palancasRequested?: boolean | null;

	/**
	 * Texto heredado: unas fichas traen "3" y el formulario permite prosa.
	 * Para cualquier decisión (hito, contadores) usar `palancasReceivedCount`.
	 */
	@Column({ type: 'text', nullable: true })
	palancasReceived?: string | null;

	/**
	 * Conteo numérico de cartas recibidas. Null = sin capturar (distinto de 0,
	 * que significa "no ha recibido ninguna").
	 */
	@Column({ type: 'integer', nullable: true })
	palancasReceivedCount?: number | null;

	@Column({ type: 'text', nullable: true })
	palancasNotes?: string | null;

	// ---- Inviter (per-retreat) ----

	@Column({ type: 'varchar', nullable: true })
	invitedBy?: string | null;

	@Column({ type: 'boolean', nullable: true })
	isInvitedByEmausMember?: boolean | null;

	@Column({ type: 'varchar', nullable: true })
	inviterHomePhone?: string | null;

	@Column({ type: 'varchar', nullable: true })
	inviterWorkPhone?: string | null;

	@Column({ type: 'varchar', nullable: true })
	inviterCellPhone?: string | null;

	@Column({ type: 'varchar', nullable: true })
	inviterEmail?: string | null;

	// ---- Logistics (per-retreat) ----

	@Column({ type: 'varchar', nullable: true })
	pickupLocation?: string | null;

	@Column({ type: 'boolean', nullable: true })
	arrivesOnOwn?: boolean | null;

	@Column({ type: 'boolean', nullable: true })
	requestsSingleRoom?: boolean | null;

	// ---- Buzón de cartas de familias (specs/letters-email) ----

	/**
	 * Código del buzón carta.{CODE}@emaus.cc. Null = sin buzón (se genera bajo
	 * demanda al activar cartas del retiro). Único entre NO-nulls (índice parcial
	 * de la migration 20261105100000).
	 */
	@Column({ type: 'varchar', length: 12, nullable: true })
	mailboxCode?: string | null;

	// Off switch individual (abuso o petición del participante): el email rebota.
	@Column({ type: 'boolean', default: false })
	mailboxEnabled!: boolean;

	@Column({ type: 'datetime', nullable: true })
	mailboxIssuedAt?: Date | null;

	/**
	 * Cuándo se mandó a la familia la dirección del buzón (WhatsApp/copia) —
	 * marca de difusión del dialog de share (mejora 9). Optimista: el envío
	 * real lo hace el humano en wa.me.
	 */
	@Column({ type: 'datetime', nullable: true })
	mailboxSharedAt?: Date | null;

	/** Igual, para el link público de comprobante de pago. */
	@Column({ type: 'datetime', nullable: true })
	receiptLinkSharedAt?: Date | null;

	@OneToMany(() => Letter, (letter) => letter.retreatParticipant)
	letters?: Letter[];
}
