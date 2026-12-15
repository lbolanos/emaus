import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-meeting credential of the public attendance sheet (round 5, B2).
 *
 * The sheet lives at a public URL built from two ids that are public themselves
 * (the community's and the meeting's, both printed on every meeting flyer), so
 * anyone could read the whole roster with its phones and mark attendance.
 * The URL now carries a token that only someone with access to the meeting
 * obtains. NULL until the link is first asked for.
 *
 * Simple template: guarded ALTER TABLE ADD COLUMN (dev auto-run may re-run it
 * if a boot applied it halfway). `community_meeting` has incoming FKs
 * (community_attendance, community_meeting_photo_tag) but ADD COLUMN does not
 * touch them — no recreate.
 */
export class AddCommunityMeetingAttendanceToken20261214140000
	implements MigrationInterface
{
	name = 'AddCommunityMeetingAttendanceToken20261214140000';
	timestamp = '20261214140000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const columns: { name: string }[] = await queryRunner.query(
			`PRAGMA table_info("community_meeting")`,
		);
		if (!columns.some((c) => c.name === 'attendanceToken')) {
			await queryRunner.query(
				`ALTER TABLE "community_meeting" ADD COLUMN "attendanceToken" varchar(32)`,
			);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		// SQLite >= 3.35 supports native DROP COLUMN.
		const columns: { name: string }[] = await queryRunner.query(
			`PRAGMA table_info("community_meeting")`,
		);
		if (columns.some((c) => c.name === 'attendanceToken')) {
			await queryRunner.query(
				`ALTER TABLE "community_meeting" DROP COLUMN "attendanceToken"`,
			);
		}
	}
}
