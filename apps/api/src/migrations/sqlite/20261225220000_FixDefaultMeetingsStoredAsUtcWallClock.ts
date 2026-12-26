import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Until 2026-09-07 the default meeting of a newly approved community was built
 * with the clock of the server (UTC): a community that meets on Tuesdays at
 * 19:45 got `19:45Z`, which is 13:45 in Mexico City. The code was fixed that
 * day, but the series created before it kept the wrong instant and every
 * occurrence generated since copied it. The public home page hid the problem by
 * printing the UTC digits as they are; the app shows those meetings hours early.
 *
 * Only rows that carry the whole signature of that bug:
 *  - the series was created before the fix,
 *  - its UTC time is exactly the community's default meeting time, and
 *  - its UTC weekday is the community's default meeting weekday.
 * The same date and time are then read in the community's own timezone.
 *
 * Data-only and convergent: a fixed row no longer matches. Plain SQL and Intl,
 * no workspace imports (it runs in prod). `instanceDate` already holds the local
 * calendar day, so it stays.
 */
const FIX_DATE = '2026-09-08';
const DEFAULT_TIMEZONE = 'America/Mexico_City';

interface AffectedRow {
	id: string;
	startDate: string;
	endDate: string | null;
	timezone: string | null;
}

const parseUtc = (value: string): Date => new Date(`${value.replace(' ', 'T').replace(/Z$/, '')}Z`);

const formatUtc = (date: Date): string => date.toISOString().replace('T', ' ').replace('Z', '');

/** Milliseconds between the wall clock of `timeZone` and UTC at that instant. */
const offsetAt = (instant: Date, timeZone: string): number => {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	}).formatToParts(instant);
	const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
	const wallClock = Date.UTC(
		get('year'),
		get('month') - 1,
		get('day'),
		get('hour'),
		get('minute'),
		get('second'),
	);
	return wallClock - Math.floor(instant.getTime() / 1000) * 1000;
};

export class FixDefaultMeetingsStoredAsUtcWallClock20261225220000 implements MigrationInterface {
	name = 'FixDefaultMeetingsStoredAsUtcWallClock20261225220000';
	timestamp = '20261225220000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const rows: AffectedRow[] = await queryRunner.query(
			`SELECT m.id, m.startDate, m.endDate, c.timezone
			 FROM community_meeting m
			 JOIN community c ON c.id = m.communityId
			 JOIN community_meeting root ON root.id = COALESCE(m.parentMeetingId, m.id)
			 WHERE root.createdAt < ?
			   AND strftime('%H:%M', m.startDate) = c.defaultMeetingTime
			   AND CASE strftime('%w', m.startDate)
			         WHEN '0' THEN 'sunday' WHEN '1' THEN 'monday' WHEN '2' THEN 'tuesday'
			         WHEN '3' THEN 'wednesday' WHEN '4' THEN 'thursday' WHEN '5' THEN 'friday'
			         ELSE 'saturday' END = c.defaultMeetingDayOfWeek`,
			[FIX_DATE],
		);

		let fixed = 0;
		for (const row of rows) {
			const stored = parseUtc(row.startDate);
			const shift = offsetAt(stored, row.timezone || DEFAULT_TIMEZONE);
			if (shift === 0) continue;
			await queryRunner.query(
				`UPDATE community_meeting SET startDate = ?, endDate = ? WHERE id = ?`,
				[
					formatUtc(new Date(stored.getTime() - shift)),
					row.endDate ? formatUtc(new Date(parseUtc(row.endDate).getTime() - shift)) : null,
					row.id,
				],
			);
			fixed++;
		}
		console.log(`FixDefaultMeetingsStoredAsUtcWallClock: ${fixed} meetings moved to their local time.`);
	}

	public async down(): Promise<void> {
		// Data fix: the previous instants were wrong, nothing to put back.
	}
}
