import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Proof that the person registering owns the email of an existing participant
 * record (round 5, B1). The public registration identifies a person by email
 * and reuses —overwrites— the record that already carries it, so anyone who
 * knew an address could rewrite someone else's personal and health data.
 *
 * Rows are the one-time codes mailed to that address and the short-lived
 * tickets a verified code is exchanged for; only hashes are stored.
 *
 * Additive and reversible: `down()` drops only this table (no incoming FKs).
 */
export class CreateParticipantEmailProofs20261214141000 implements MigrationInterface {
	name = 'CreateParticipantEmailProofs20261214141000';
	timestamp = '20261214141000';
	transaction = false as const;

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`
			CREATE TABLE IF NOT EXISTS "participant_email_proof" (
				"id" VARCHAR(36) PRIMARY KEY NOT NULL,
				"email" VARCHAR(320) NOT NULL,
				"kind" VARCHAR(10) NOT NULL,
				"tokenHash" VARCHAR(64) NOT NULL,
				"attempts" integer NOT NULL DEFAULT (0),
				"expiresAt" DATETIME NOT NULL,
				"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
			)
		`);
		await queryRunner.query(
			`CREATE INDEX IF NOT EXISTS "IDX_participant_email_proof_email_kind" ON "participant_email_proof" ("email", "kind")`,
		);
		await queryRunner.query(
			`CREATE INDEX IF NOT EXISTS "IDX_participant_email_proof_expiresAt" ON "participant_email_proof" ("expiresAt")`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`DROP INDEX IF EXISTS "IDX_participant_email_proof_expiresAt"`);
		await queryRunner.query(`DROP INDEX IF EXISTS "IDX_participant_email_proof_email_kind"`);
		await queryRunner.query(`DROP TABLE IF EXISTS "participant_email_proof"`);
	}
}
