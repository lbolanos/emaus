/**
 * Migration 20261216120000 (specs/mcp-server, A8-A9): two plain columns and
 * one sentence in the privacy notice email. Run on the real test database from
 * the state before it: `down()` first, so the columns this suite's schema
 * already carries are gone when `up()` runs.
 */
import { randomUUID } from 'crypto';
import { AppDataSource } from '@/data-source';
import { AiAssistantPrivacyRule20261216120000 } from '@/migrations/sqlite/20261216120000_AiAssistantPrivacyRule';
import { setupTestDatabase, teardownTestDatabase } from '../test-setup';

const SEEDED =
	'Si tienes preguntas sobre el tratamiento de tus datos, consulta nuestro aviso de privacidad.';
const LINKED = '{participant.privacyNoticeUrl}';
const REWRITTEN = 'Escríbenos si quieres que borremos tu información. El equipo de Emaús.';

const columnsOf = async (table: string) =>
	((await AppDataSource.query(`PRAGMA table_info("${table}")`)) as Array<{ name: string }>).map((column) => column.name);

const messageOf = async (table: string, id: string) =>
	(await AppDataSource.query(`SELECT message FROM "${table}" WHERE id = ?`, [id]))[0].message as string;

describe('AiAssistantPrivacyRule20261216120000', () => {
	const migration = new AiAssistantPrivacyRule20261216120000();
	const templates = ['message_templates', 'global_message_templates'];
	const seeded = randomUUID();
	const rewritten = randomUUID();

	beforeAll(async () => {
		await setupTestDatabase();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	it('adds both columns with a guard, and links only the seed sentence of the privacy email', async () => {
		const runner = AppDataSource.createQueryRunner();
		await migration.down(runner);
		expect(await columnsOf('participants')).not.toContain('aiAssistantOptOut');
		expect(await columnsOf('api_token')).not.toContain('usageRuleAcceptedAt');

		for (const table of templates) {
			await AppDataSource.query(`INSERT INTO "${table}" (id, name, type, message) VALUES (?, ?, ?, ?)`, [
				seeded,
				'Aviso sembrado',
				'PRIVACY_DATA_DELETE',
				`Hola {participant.firstName}.\n\n${SEEDED}\n\nSaludos.`,
			]);
			await AppDataSource.query(`INSERT INTO "${table}" (id, name, type, message) VALUES (?, ?, ?, ?)`, [
				rewritten,
				'Aviso reescrito',
				'PRIVACY_DATA_DELETE',
				REWRITTEN,
			]);
		}
		// A template of another type that happens to carry the sentence is not the privacy email.
		await AppDataSource.query(`INSERT INTO message_templates (id, name, type, message) VALUES (?, ?, ?, ?)`, [
			randomUUID(),
			'Otro correo',
			'GENERAL',
			SEEDED,
		]);

		await migration.up(runner);
		await migration.up(runner); // a re-run after a partial failure must not die

		expect(await columnsOf('participants')).toContain('aiAssistantOptOut');
		expect(await columnsOf('api_token')).toContain('usageRuleAcceptedAt');

		for (const table of templates) {
			const linked = await messageOf(table, seeded);
			expect(linked).toBe(`Hola {participant.firstName}.\n\n${SEEDED.replace('aviso de privacidad.', `aviso de privacidad en ${LINKED}.`)}\n\nSaludos.`);
			expect(linked.split(LINKED)).toHaveLength(2);
			expect(await messageOf(table, rewritten)).toBe(REWRITTEN);
		}
		const other = (await AppDataSource.query(`SELECT message FROM message_templates WHERE type = 'GENERAL' AND name = ?`, ['Otro correo'])) as Array<{ message: string }>;
		expect(other[0].message).toBe(SEEDED);
		runner.release();
	});
});
