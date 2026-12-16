import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * AI assistants and privacy (specs/mcp-server, A8-A9).
 *
 *   participants.aiAssistantOptOut   the person asked that AI assistants not
 *                                    be used with their data
 *   api_token.usageRuleAcceptedAt    when the administrator accepted the
 *                                    usage rule shown at token creation
 *
 * Both are plain ADD COLUMN with a guard, so a re-run after a partial failure
 * does not die on "duplicate column". No table is recreated and nothing has
 * to run outside a transaction.
 *
 * The privacy notice email also starts linking to the notice itself: only
 * the seed sentence is replaced, and only where it appears verbatim, so a
 * template an organizer rewrote is left alone.
 */
const OLD_SENTENCE =
	'Si tienes preguntas sobre el tratamiento de tus datos, consulta nuestro aviso de privacidad.';
const NEW_SENTENCE =
	'Si tienes preguntas sobre el tratamiento de tus datos, consulta nuestro aviso de privacidad en {participant.privacyNoticeUrl}.';

const PRIVACY_EMAIL = `type = 'PRIVACY_DATA_DELETE'`;

export class AiAssistantPrivacyRule20261216120000 implements MigrationInterface {
	name = 'AiAssistantPrivacyRule20261216120000';
	timestamp = '20261216120000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const participantColumns: { name: string }[] = await queryRunner.query(`PRAGMA table_info("participants")`);
		if (!participantColumns.some((column) => column.name === 'aiAssistantOptOut')) {
			await queryRunner.query(`ALTER TABLE "participants" ADD COLUMN "aiAssistantOptOut" boolean NOT NULL DEFAULT 0`);
		}

		const tokenColumns: { name: string }[] = await queryRunner.query(`PRAGMA table_info("api_token")`);
		if (!tokenColumns.some((column) => column.name === 'usageRuleAcceptedAt')) {
			await queryRunner.query(`ALTER TABLE "api_token" ADD COLUMN "usageRuleAcceptedAt" datetime`);
		}

		for (const table of ['message_templates', 'global_message_templates']) {
			await queryRunner.query(
				`UPDATE "${table}" SET message = REPLACE(message, ?, ?) WHERE ${PRIVACY_EMAIL} AND instr(message, ?) > 0`,
				[OLD_SENTENCE, NEW_SENTENCE, OLD_SENTENCE],
			);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		for (const table of ['message_templates', 'global_message_templates']) {
			await queryRunner.query(
				`UPDATE "${table}" SET message = REPLACE(message, ?, ?) WHERE ${PRIVACY_EMAIL} AND instr(message, ?) > 0`,
				[NEW_SENTENCE, OLD_SENTENCE, NEW_SENTENCE],
			);
		}
		await queryRunner.query(`ALTER TABLE "api_token" DROP COLUMN "usageRuleAcceptedAt"`);
		await queryRunner.query(`ALTER TABLE "participants" DROP COLUMN "aiAssistantOptOut"`);
	}
}
