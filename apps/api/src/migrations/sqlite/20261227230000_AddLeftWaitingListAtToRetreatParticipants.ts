import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When someone on the waiting list got their place in the retreat.
 *
 * The registration messages (welcome, notice to the inviter…) are dated from
 * the sign-up, so a place that came more than 2 days later put them in the past
 * and the anti-retroactive guard dropped them. NULL for everyone already in:
 * nobody gets a late message because of this migration.
 *
 * Simple template: guarded ALTER TABLE ADD COLUMN (an auto-run may repeat it).
 */
export class AddLeftWaitingListAtToRetreatParticipants20261227230000 implements MigrationInterface {
	name = 'AddLeftWaitingListAtToRetreatParticipants20261227230000';
	timestamp = '20261227230000';

	private async hasColumn(queryRunner: QueryRunner): Promise<boolean> {
		const columns: { name: string }[] = await queryRunner.query(`PRAGMA table_info("retreat_participants")`);
		return columns.some((c) => c.name === 'leftWaitingListAt');
	}

	public async up(queryRunner: QueryRunner): Promise<void> {
		if (await this.hasColumn(queryRunner)) return;
		await queryRunner.query(`ALTER TABLE "retreat_participants" ADD COLUMN "leftWaitingListAt" datetime`);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		if (!(await this.hasColumn(queryRunner))) return;
		// SQLite >= 3.35 supports native DROP COLUMN.
		await queryRunner.query(`ALTER TABLE "retreat_participants" DROP COLUMN "leftWaitingListAt"`);
	}
}
