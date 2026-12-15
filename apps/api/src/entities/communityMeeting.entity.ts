import {
	Entity,
	PrimaryGeneratedColumn,
	Column,
	ManyToOne,
	JoinColumn,
	CreateDateColumn,
	OneToMany,
} from 'typeorm';
import { Community } from './community.entity';
import { CommunityAttendance } from './communityAttendance.entity';
import { DateTimeTransformer } from '../utils/date.transformer';

@Entity()
export class CommunityMeeting {
	@PrimaryGeneratedColumn('uuid')
	id!: string;

	@Column({ type: 'uuid' })
	communityId!: string;

	@ManyToOne(() => Community, (community) => community.meetings, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'communityId' })
	community!: Community;

	@Column('varchar')
	title!: string;

	@Column({ type: 'text', nullable: true })
	description?: string;

	@Column({ type: 'text', nullable: true, name: 'flyer_template' })
	flyerTemplate?: string;

	// Foto única (banner/portada) de la reunión. `photoUrl` = URL pública de S3
	// o data-URI en modo base64; `photoS3Key` = object key para borrar el objeto.
	@Column({ type: 'varchar', nullable: true })
	photoUrl?: string | null;

	@Column({ type: 'varchar', nullable: true })
	photoS3Key?: string | null;

	// Public album (unlisted link). NULL token = not published. Never exposed by the
	// admin meeting endpoints' consumers beyond what the album routes return.
	@Column({ type: 'varchar', length: 32, nullable: true })
	albumToken?: string | null;

	@Column({ type: 'datetime', nullable: true, transformer: new DateTimeTransformer() })
	albumPublishedAt?: Date | null;

	// Credential of the public attendance sheet (round 5, B2): its URL carries
	// it. NULL until someone with access first asks for the link. Never part of
	// an unauthenticated answer.
	@Column({ type: 'varchar', length: 32, nullable: true })
	attendanceToken?: string | null;

	@Column({ type: 'datetime', transformer: new DateTimeTransformer() })
	startDate!: Date;

	@Column({ type: 'datetime', nullable: true, transformer: new DateTimeTransformer() })
	endDate?: Date;

	@Column({ type: 'int', nullable: true })
	durationMinutes?: number;

	@Column({ type: 'boolean', default: false })
	isAnnouncement!: boolean;

	// Tipo de reunión, para medir asistencia por tipo (p. ej. sólo las
	// preparaciones del equipo servidor). Catálogo cerrado validado en Zod:
	// la columna NO lleva CHECK porque añadirlo exigiría recreate-table sobre
	// una tabla con FK entrante desde community_attendance — ver skill
	// `sqlite-migrations`.
	@Column('varchar', { default: 'general' })
	meetingType!: 'general' | 'preparation' | 'formation' | 'service' | 'fellowship' | 'other';

	// Recurrence configuration
	@Column({ type: 'varchar', nullable: true })
	recurrenceFrequency?: 'daily' | 'weekly' | 'monthly' | null;

	@Column({ type: 'int', nullable: true })
	recurrenceInterval?: number | null;

	@Column({ type: 'varchar', nullable: true })
	recurrenceDayOfWeek?: string | null;

	@Column({ type: 'int', nullable: true })
	recurrenceDayOfMonth?: number | null;

	// Fecha tope hasta la cual el cron sigue generando instancias. NULL = sin
	// fecha límite (aplica el safety net de 52 instancias del servicio).
	@Column({ type: 'date', nullable: true })
	recurrenceEndDate?: Date | null;

	// Instance management
	@Column({ type: 'uuid', nullable: true })
	parentMeetingId?: string | null;

	@Column({ type: 'boolean', default: false })
	isRecurrenceTemplate?: boolean;

	@Column({ type: 'date', nullable: true })
	instanceDate?: Date | null;

	@Column({ type: 'varchar', nullable: true })
	exceptionType?: 'modified' | 'cancelled' | null;

	// Relationships
	@OneToMany(() => CommunityAttendance, (attendance) => attendance.meeting)
	attendances!: CommunityAttendance[];

	// Self-referential relationship for recurrence instances
	@ManyToOne(() => CommunityMeeting, { onDelete: 'CASCADE', nullable: true })
	@JoinColumn({ name: 'parentMeetingId' })
	parentMeeting?: CommunityMeeting;

	@OneToMany(() => CommunityMeeting, (meeting) => meeting.parentMeeting)
	instances?: CommunityMeeting[];

	@CreateDateColumn()
	createdAt!: Date;
}
