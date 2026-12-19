import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * An email invitation stores its 7-day deadline to accept in
 * `user_retreats.expiresAt`. Accepting it turned the row active but kept that
 * value, and the hourly role cleanup then marked the access `expired`: every
 * person who joined a retreat through the emailed link lost it a week after
 * the invite was sent (San Judas Tadeo, 2026-12-11; Veracruz XXIV would have
 * on 2026-12-26). The code now clears it on acceptance; this fixes the rows.
 *
 * Only rows whose expiresAt is exactly invitedAt + 7 days (the invitation
 * deadline, never a date an admin picked in "Expira"):
 *  1. active rows: the deadline is cleared, so they don't expire.
 *  2. rows already expired by it, of a retreat that has not ended yet: access
 *     comes back. Ended retreats are left as they are.
 *
 * Data-only, idempotent. Plain SQL, no @repo/types (it runs in prod).
 */
export class ClearInvitationDeadlineOnAcceptedRetreatAccess20261218230000
	implements MigrationInterface
{
	name = 'ClearInvitationDeadlineOnAcceptedRetreatAccess20261218230000';
	timestamp = '20261218230000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const isInviteDeadline = `ur.expiresAt IS NOT NULL AND ur.invitedAt IS NOT NULL
			AND abs(julianday(ur.expiresAt) - julianday(ur.invitedAt) - 7) < 0.001`;

		const active = await queryRunner.query(
			`SELECT ur.id FROM user_retreats ur WHERE ur.status = 'active' AND ${isInviteDeadline}`,
		);
		const expired = await queryRunner.query(
			`SELECT ur.id FROM user_retreats ur JOIN retreat r ON r.id = ur.retreatId
			 WHERE ur.status = 'expired' AND ${isInviteDeadline}
			   AND substr(r.endDate, 1, 10) >= date('now')`,
		);

		const ids = [...active, ...expired].map((row: { id: number }) => row.id);
		if (ids.length === 0) {
			console.log('ClearInvitationDeadlineOnAcceptedRetreatAccess: nothing to fix.');
			return;
		}
		await queryRunner.query(
			`UPDATE user_retreats SET status = 'active', expiresAt = NULL
			 WHERE id IN (${ids.map(() => '?').join(',')})`,
			ids,
		);
		console.log(
			`ClearInvitationDeadlineOnAcceptedRetreatAccess: ${active.length} active kept, ${expired.length} restored.`,
		);
	}

	public async down(): Promise<void> {
		// Data fix: the cleared deadlines were wrong, nothing to put back.
	}
}
