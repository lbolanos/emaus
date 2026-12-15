import {
	Entity,
	PrimaryColumn,
	Column,
	CreateDateColumn,
	Index,
} from 'typeorm';

export type EmailProofKind = 'code' | 'ticket';

/**
 * Proof that the person registering owns the email of an existing participant
 * record (round 5, B1).
 *
 * `code`: a one-time code mailed to the address (attempts are counted, and
 * asking again replaces it). `ticket`: what a verified code is exchanged for;
 * the public registration endpoints accept it, for this email only, while it
 * lives. Only hashes are stored.
 */
@Entity('participant_email_proof')
@Index('IDX_participant_email_proof_email_kind', ['email', 'kind'])
@Index('IDX_participant_email_proof_expiresAt', ['expiresAt'])
export class ParticipantEmailProof {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	id!: string;

	// The address, lower-cased and trimmed: the same normalization the
	// registration uses to find the record it would overwrite.
	@Column({ type: 'varchar', length: 320 })
	email!: string;

	@Column({ type: 'varchar', length: 10 })
	kind!: EmailProofKind;

	@Column({ type: 'varchar', length: 64 })
	tokenHash!: string;

	@Column({ type: 'integer', default: 0 })
	attempts!: number;

	@Column({ type: 'datetime' })
	expiresAt!: Date;

	@CreateDateColumn()
	createdAt!: Date;
}
