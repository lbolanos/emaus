import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MCP (specs/mcp-server, D3-a): personal access tokens.
 *
 * One row per token the user created from their profile. Only the SHA-256
 * hash is stored; the raw value is shown once at creation. New table with no
 * inbound FKs — plain idempotent CREATE (no recreate-table, no PRAGMA dance):
 * the only FK is the outgoing one to users with ON DELETE CASCADE, so tokens
 * die with their user.
 */
export class CreateApiToken20261208220000 implements MigrationInterface {
	name = 'CreateApiToken20261208220000';
	timestamp = '20261208220000';

	// `down()` drops a table: the repo's migration guard (and the SQLite
	// rule behind it) requires DROP TABLE to run outside the transaction the
	// runner would open. `up()` is idempotent, so it can be re-run if it dies.
	transaction = false as const;

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`
			CREATE TABLE IF NOT EXISTS "api_token" (
				"id" varchar PRIMARY KEY,
				"userId" varchar(36) NOT NULL,
				"name" varchar(100) NOT NULL,
				"tokenHash" varchar(64) NOT NULL,
				"tokenPrefix" varchar(16) NOT NULL,
				"scopes" varchar(100) NOT NULL,
				"kind" varchar(20) NOT NULL DEFAULT ('pat'),
				"expiresAt" datetime NOT NULL,
				"revokedAt" datetime,
				"lastUsedAt" datetime,
				"createdAt" datetime NOT NULL DEFAULT (datetime('now')),
				CONSTRAINT "FK_api_token_user" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE
			)
		`);
		await queryRunner.query(
			`CREATE UNIQUE INDEX IF NOT EXISTS "UX_api_token_hash" ON "api_token" ("tokenHash")`,
		);
		await queryRunner.query(
			`CREATE INDEX IF NOT EXISTS "idx_api_token_user" ON "api_token" ("userId")`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`DROP TABLE IF EXISTS "api_token"`);
	}
}
