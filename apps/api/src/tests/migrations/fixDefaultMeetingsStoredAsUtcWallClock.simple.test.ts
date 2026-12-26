/**
 * Migration 20261225220000: default meetings created before 2026-09-07 kept the
 * community's wall clock as if it were UTC. Only the series with that exact
 * signature move, and they move once.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { CommunityMeeting } from '@/entities/communityMeeting.entity';
import { calculateNextOccurrence } from '@/utils/recurrenceUtils';
import { FixDefaultMeetingsStoredAsUtcWallClock20261225220000 } from '@/migrations/sqlite/20261225220000_FixDefaultMeetingsStoredAsUtcWallClock';

const ds = () => TestDataFactory.getDataSource();
const BEFORE_FIX = '2026-05-08 16:00:00';
const AFTER_FIX = '2026-12-19 16:00:00';

describe('FixDefaultMeetingsStoredAsUtcWallClock20261225220000', () => {
	let userId: string;

	beforeAll(async () => {
		await setupTestDatabase();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		userId = (await TestDataFactory.createTestUser({ email: `m-${Math.random()}@example.com` })).id;
	});

	const community = (overrides: Record<string, unknown> = {}) =>
		TestDataFactory.createTestCommunity(userId, {
			timezone: 'America/Mexico_City',
			defaultMeetingDayOfWeek: 'tuesday',
			defaultMeetingTime: '19:45',
			...overrides,
		} as any);

	const meeting = async (
		communityId: string,
		startDate: string,
		createdAt: string,
		overrides: Record<string, unknown> = {},
	): Promise<string> => {
		const saved = await TestDataFactory.createTestCommunityMeeting(communityId, {
			startDate: new Date(startDate),
			recurrenceFrequency: 'weekly',
			recurrenceInterval: 1,
			recurrenceDayOfWeek: 'tuesday',
			isRecurrenceTemplate: true,
			...overrides,
		});
		await ds().query(`UPDATE community_meeting SET createdAt = ? WHERE id = ?`, [createdAt, saved.id]);
		return saved.id;
	};

	const read = (id: string) => ds().getRepository(CommunityMeeting).findOneOrFail({ where: { id } });
	const startOf = async (id: string) => (await read(id)).startDate.toISOString();

	const run = async () => {
		const runner = ds().createQueryRunner();
		await new FixDefaultMeetingsStoredAsUtcWallClock20261225220000().up(runner);
		await runner.release();
	};

	it('moves the whole series, occurrences created later included, and only once', async () => {
		const { id } = await community();
		const root = await meeting(id, '2026-05-12T19:45:00Z', BEFORE_FIX, {
			endDate: new Date('2026-05-12T21:15:00Z'),
		});
		const occurrence = await meeting(id, '2027-01-05T19:45:00Z', AFTER_FIX, { parentMeetingId: root });

		await run();
		await run();

		expect(await startOf(root)).toBe('2026-05-13T01:45:00.000Z');
		expect((await read(root)).endDate?.toISOString()).toBe('2026-05-13T03:15:00.000Z');
		expect(await startOf(occurrence)).toBe('2027-01-06T01:45:00.000Z');
		expect((await read(occurrence)).endDate).toBeNull();
	});

	it('keeps the series on its weekday when the next occurrence is generated', async () => {
		const { id } = await community();
		const root = await meeting(id, '2027-01-05T19:45:00Z', BEFORE_FIX);

		await run();

		const next = calculateNextOccurrence(
			(await read(root)).startDate,
			'weekly',
			1,
			'tuesday',
			null,
			'America/Mexico_City',
		);
		expect(next?.toISOString()).toBe('2027-01-13T01:45:00.000Z');
	});

	it("uses the community's timezone, and Mexico City when it has none", async () => {
		const tokyo = await community({ timezone: 'Asia/Tokyo' });
		const none = await community({ timezone: null });
		const inTokyo = await meeting(tokyo.id, '2027-01-05T19:45:00Z', BEFORE_FIX);
		const withoutZone = await meeting(none.id, '2027-01-05T19:45:00Z', BEFORE_FIX);

		await run();

		expect(await startOf(inTokyo)).toBe('2027-01-05T10:45:00.000Z');
		expect(await startOf(withoutZone)).toBe('2027-01-06T01:45:00.000Z');
	});

	it('leaves alone what does not carry the whole signature', async () => {
		const { id } = await community();
		const noDefault = await community({ defaultMeetingDayOfWeek: null, defaultMeetingTime: null });
		const untouched: [string, string][] = [];
		const keep = async (...args: Parameters<typeof meeting>) => {
			untouched.push([await meeting(...args), new Date(args[1]).toISOString()]);
		};
		// Created after the fix: 13:45 in Mexico City is what somebody chose.
		await keep(id, '2027-01-05T19:45:00Z', AFTER_FIX);
		// Already right: Tuesday 19:45 in Mexico City.
		await keep(id, '2027-01-06T01:45:00Z', BEFORE_FIX);
		// Another weekday, another time, and a community with no default schedule.
		await keep(id, '2027-01-07T19:45:00Z', BEFORE_FIX);
		await keep(id, '2027-01-05T18:00:00Z', BEFORE_FIX);
		await keep(noDefault.id, '2027-01-05T19:45:00Z', BEFORE_FIX);

		await run();

		for (const [meetingId, startDate] of untouched) {
			expect(await startOf(meetingId)).toBe(startDate);
		}
	});
});
