/**
 * Round 5 (2026-12-14): the public directory of communities answers with a
 * whitelist, but the public meetings feed embedded the whole community row —
 * contact person, who created and approved it — and the whole meeting row,
 * including the album credential and the storage key.
 *
 * Real service on the test database, imported once the database is ready.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { AppDataSource } from '@/data-source';
import { Community } from '@/entities/community.entity';
import { User } from '@/entities/user.entity';

let service: typeof import('@/services/communityService').CommunityService;

const stamp = Date.now();
const OWNER_ID = `r5-feed-owner-${stamp}`;
const APPROVER_ID = `r5-feed-approver-${stamp}`;

// Private values planted in the fixtures; none may appear in a public answer.
const PRIVATE = {
	contactName: 'Feed Canary Leader',
	contactEmail: `r5-feed-contact-${stamp}@example.com`,
	contactPhone: '5500001234',
	approvedBy: APPROVER_ID,
	createdBy: OWNER_ID,
	rejectionReason: 'feed canary rejection reason',
	albumToken: 'feed-canary-album-token',
	photoS3Key: 'private/feed-canary/photo.jpg',
	attendanceToken: 'c'.repeat(32),
} as const;

const DAY = 24 * 60 * 60 * 1000;

const mkCommunity = (status: 'active' | 'rejected') =>
	TestDataFactory.createTestCommunity(OWNER_ID, { status, ...PRIVATE });

const mkMeeting = (communityId: string, overrides: Record<string, unknown> = {}) =>
	TestDataFactory.createTestCommunityMeeting(communityId, {
		title: 'Round Five Preparation',
		startDate: new Date(Date.now() + 2 * DAY),
		exceptionType: null,
		...overrides,
	});

const publicText = async () => {
	const communities = await service.getPublicCommunities();
	const meetings = await service.getPublicMeetings();
	return { communities, meetings, text: JSON.stringify({ communities, meetings }) };
};

describe('public community feed (round 5)', () => {
	let community: Awaited<ReturnType<typeof mkCommunity>>;

	beforeAll(async () => {
		await setupTestDatabase();
		const { CommunityService } = await import('@/services/communityService');
		service = new CommunityService();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		const userRepo = AppDataSource.getRepository(User);
		await userRepo.save(
			userRepo.create([
				{
					id: OWNER_ID,
					email: `r5-feed-owner-${stamp}@example.com`,
					displayName: 'Feed Owner',
					password: 'x',
				},
				{
					id: APPROVER_ID,
					email: `r5-feed-approver-${stamp}@example.com`,
					displayName: 'Feed Approver',
					password: 'x',
				},
			]),
		);
		community = await mkCommunity('active');
	});

	it('the meetings feed says nothing private about the community or the meeting', async () => {
		await mkMeeting(community.id, {
			albumToken: PRIVATE.albumToken,
			photoS3Key: PRIVATE.photoS3Key,
			// Round 5, B2: the public sheet's credential.
			attendanceToken: PRIVATE.attendanceToken,
			recurrenceFrequency: 'weekly',
			createdAt: new Date('2026-01-01T00:00:00Z'),
		});

		const { meetings, text } = await publicText();

		expect(meetings).toHaveLength(1);
		const [meeting] = meetings;
		// What the landing reads is still there.
		expect(meeting).toMatchObject({
			id: expect.any(String),
			title: 'Round Five Preparation',
			meetingType: 'general',
			startDate: expect.any(Date),
		});
		expect(meeting.community).toMatchObject({ id: community.id, name: community.name });
		for (const value of Object.values(PRIVATE)) {
			expect(text).not.toContain(value);
		}
		// What the client receives is the JSON form: unloaded columns are not keys there.
		const wire = JSON.parse(JSON.stringify(meeting));
		expect(wire).not.toHaveProperty('albumToken');
		expect(wire).not.toHaveProperty('photoS3Key');
		expect(wire).not.toHaveProperty('parentMeetingId');
		expect(wire).not.toHaveProperty('createdAt');
		expect(wire).not.toHaveProperty('exceptionType');
		expect(Object.keys(wire).sort()).toEqual([
			'community',
			'communityId',
			'description',
			'durationMinutes',
			'endDate',
			'flyerTemplate',
			'id',
			'instanceDate',
			'meetingType',
			'photoUrl',
			'startDate',
			'title',
		]);
		// The embedded community may only carry keys of the public directory.
		const PUBLIC_COMMUNITY_KEYS = [
			'address1', 'address2', 'city', 'country', 'defaultMeetingDayOfWeek',
			'defaultMeetingDescription', 'defaultMeetingDurationMinutes', 'defaultMeetingTime',
			'description', 'diocese', 'facebookUrl', 'googleMapsUrl', 'id', 'instagramUrl',
			'latitude', 'longitude', 'name', 'parish', 'state', 'timezone', 'website', 'zipCode',
		];
		expect(Object.keys(wire.community).every((key) => PUBLIC_COMMUNITY_KEYS.includes(key))).toBe(true);
		expect(wire.community).toMatchObject({ id: community.id, name: community.name, city: 'Community City' });
	});

	it('serves the timezone the public page needs to print a meeting in local time', async () => {
		await AppDataSource.getRepository(Community).update(community.id, { timezone: 'America/Tijuana' });
		await mkMeeting(community.id);

		const { communities, meetings } = await publicText();

		expect(communities[0].timezone).toBe('America/Tijuana');
		expect(meetings[0].community.timezone).toBe('America/Tijuana');
	});

	it('the community directory keeps the same boundary (control)', async () => {
		const { communities, text } = await publicText();

		expect(communities).toHaveLength(1);
		expect(communities[0]).toMatchObject({ id: community.id, name: community.name, city: 'Community City' });
		for (const value of Object.values(PRIVATE)) {
			expect(text).not.toContain(value);
		}
	});

	it('does not publish the meetings of a community that is no longer active', async () => {
		const rejected = await mkCommunity('rejected');
		await mkMeeting(community.id);
		await mkMeeting(rejected.id, { title: 'Rejected Community Meeting' });

		const { meetings } = await publicText();

		expect(meetings.map((m) => m.communityId)).toEqual([community.id]);
	});

	it('still hides a cancelled occurrence', async () => {
		await mkMeeting(community.id, { title: 'Cancelled Occurrence', exceptionType: 'cancelled' });

		const { meetings } = await publicText();

		expect(meetings).toEqual([]);
	});
});
