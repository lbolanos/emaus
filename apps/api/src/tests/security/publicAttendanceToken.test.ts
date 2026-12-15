/**
 * Round 5, B2 (2026-12-14): the public attendance sheet answered to anyone at
 * `/public/attendance/:communityId/:meetingId`. Both ids are public —they are
 * printed on every meeting flyer— so the whole roster with its phones could be
 * read and attendance marked from the internet.
 *
 * The URL now carries a per-meeting token that only someone with access to the
 * meeting obtains. Real router, controller, service and authorization on the
 * test database; the session gate is the only fake.
 */
import express from 'express';
import http from 'http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { User } from '@/entities/user.entity';
import { Retreat } from '@/entities/retreat.entity';
import { Community } from '@/entities/community.entity';
import { CommunityMeeting } from '@/entities/communityMeeting.entity';
import { CommunityAttendance } from '@/entities/communityAttendance.entity';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { listenForTests } from '../test-utils/testServer';
import { TestDataFactory } from '../test-utils/testDataFactory';

let currentUserId: string | null = null;

const sessionGate = (req: any, res: any, next: any) => {
	if (!currentUserId) return res.status(401).json({ message: 'Unauthorized' });
	req.user = { id: currentUserId };
	next();
};
jest.mock('../../middleware/isAuthenticated', () => ({ isAuthenticated: sessionGate }));
jest.mock('../../middleware/authentication', () => ({
	...jest.requireActual('../../middleware/authentication'),
	isAuthenticated: sessionGate,
}));

// The router is loaded once the test database exists (see beforeAll): the
// service singleton binds its repositories when its module is first imported.
const getDS = () => (TestDataFactory as any)['testDataSource'];

describe('the public attendance sheet answers only to its link (round 5, B2)', () => {
	const stamp = Date.now();
	const ids = { owner: `r5b-owner-${stamp}`, outsider: `r5b-outsider-${stamp}` };
	let app: express.Application;
	let server: http.Server;
	let communityId = '';
	let meetingId = '';
	let otherMeetingId = '';
	let memberId = '';

	const as = (userId: string | null) => {
		currentUserId = userId;
		return request(server);
	};
	const anonymous = () => {
		currentUserId = null;
		return request(server);
	};
	// Read at request time: the ids exist only after the fixtures.
	const sheet = () => `/api/communities/public/attendance/${communityId}/${meetingId}`;
	const linkRoute = (meeting: string) => () => `/api/communities/${communityId}/meetings/${meeting}/attendance-link`;
	const attendanceRows = () => getDS().getRepository(CommunityAttendance).find({ where: { meetingId } });

	const mkUser = (id: string) =>
		getDS()
			.getRepository(User)
			.save(
				getDS()
					.getRepository(User)
					.create({ id, email: `${id}@example.com`, displayName: 'Round 5 B', password: 'x' }),
			);

	beforeAll(async () => {
		await setupTestDatabase();
		await clearTestData();
		const ds = getDS();
		for (const id of Object.values(ids)) await mkUser(id);

		// The factory makes the owner an active admin of the community.
		const community = (await TestDataFactory.createTestCommunity(ids.owner, {
			name: `Round 5 B Community ${stamp}`,
		})) as Community;
		communityId = community.id;
		const retreat = await TestDataFactory.createTestRetreat();
		const participant = await TestDataFactory.createTestParticipant(retreat.id, {
			firstName: 'Roster',
			lastName: 'Person',
		});
		const member = await TestDataFactory.createTestCommunityMember(communityId, participant.id);
		memberId = member.id;
		meetingId = (
			await TestDataFactory.createTestCommunityMeeting(communityId, {
				title: 'Round 5 B Meeting',
				startDate: new Date(Date.now() + 86_400_000),
			})
		).id;
		// A meeting of another community: a token for one meeting opens nothing else.
		const otherCommunity = (await TestDataFactory.createTestCommunity(ids.owner)) as Community;
		otherMeetingId = (
			await TestDataFactory.createTestCommunityMeeting(otherCommunity.id, { title: 'Elsewhere' })
		).id;

		// A plain require, in the shared registry: an isolated one would get a
		// fresh AppDataSource without the test schema.
		const communityRoutes: { default: express.Router } = require('../../routes/communityRoutes');

		app = express();
		app.use(express.json());
		app.use('/api/communities', communityRoutes!.default);
		app.use((err: any, req: any, res: any, _next: any) => {
			console.log(`APP ERROR ${req?.method} ${req?.originalUrl}: ${err?.message ?? err}`);
			res.status(500).json({ message: 'harness handler error' });
		});
		server = await listenForTests(app);
	});

	afterAll(async () => {
		await new Promise((resolve) => server.close(resolve));
		await teardownTestDatabase();
	});
	afterEach(() => {
		currentUserId = null;
	});

	it('is closed without the token, and closed to a made-up one', async () => {
		expect((await anonymous().get(sheet())).status).toBe(404);
		expect((await anonymous().get(sheet()).query({ t: '0'.repeat(32) })).status).toBe(404);
		expect((await anonymous().get(sheet()).query({ t: 'not-a-token' })).status).toBe(404);
		// Same answer for a meeting that does not exist: nothing to tell apart.
		expect((await anonymous().get(`/api/communities/public/attendance/${communityId}/${randomUUID()}`)).status).toBe(404);
	});

	it('marks nothing without the token', async () => {
		const res = await anonymous().post(sheet()).send({ memberId, attended: true, recaptchaToken: 'x' });

		expect(res.status).toBe(404);
		expect(await attendanceRows()).toEqual([]);
	});

	it('gives the link to whoever can open the meeting', async () => {
		const res = await as(ids.owner).get(linkRoute(meetingId)());

		expect(res.status).toBe(200);
		expect(res.body.attendanceToken).toMatch(/^[a-f0-9]{32}$/);
		expect(res.body.url).toMatch(new RegExp(`/public/attendance/${communityId}/${meetingId}\\?t=${res.body.attendanceToken}$`));
	});

	it('gives no link to someone outside the community', async () => {
		const res = await as(ids.outsider).get(linkRoute(meetingId)());

		expect(res.status).toBe(403);
		expect(JSON.stringify(res.body)).not.toMatch(/[a-f0-9]{32}/);
	});

	it('refuses to issue a link for a meeting of another community under this one', async () => {
		expect((await as(ids.owner).get(linkRoute(otherMeetingId)())).status).toBe(404);
	});

	it('the link opens the sheet, and only its own meeting', async () => {
		const { body } = await as(ids.owner).get(linkRoute(meetingId)());
		const token = body.attendanceToken as string;

		const open = await anonymous().get(sheet()).query({ t: token });
		expect(open.status).toBe(200);
		expect(open.body).toMatchObject({ communityName: expect.stringContaining('Round 5 B Community'), meetingTitle: 'Round 5 B Meeting' });
		expect(open.body.members.map((m: any) => m.id)).toEqual([memberId]);
		// The token travels in the URL, never in the sheet's answer.
		expect(JSON.stringify(open.body)).not.toContain(token);

		const elsewhere = `/api/communities/public/attendance/${communityId}/${otherMeetingId}`;
		expect((await anonymous().get(elsewhere).query({ t: token })).status).toBe(404);
	});

	it('whoever holds the link can mark attendance; anyone else still cannot', async () => {
		const { body } = await as(ids.owner).get(linkRoute(meetingId)());
		const token = body.attendanceToken as string;

		const marked = await anonymous().post(sheet()).query({ t: token }).send({ memberId, attended: true, recaptchaToken: 'x' });
		expect(marked.status).toBe(200);
		expect(marked.body).toEqual({ success: true, memberId, attended: true });
		expect((await attendanceRows()).map((row) => [row.memberId, row.attended])).toEqual([[memberId, true]]);

		const forged = await anonymous().post(sheet()).query({ t: 'f'.repeat(32) }).send({ memberId, attended: false, recaptchaToken: 'x' });
		expect(forged.status).toBe(404);
		expect((await attendanceRows()).map((row) => row.attended)).toEqual([true]);
	});

	it('asks for the same link again and gets the same one, so links already shared keep working', async () => {
		const first = await as(ids.owner).get(linkRoute(meetingId)());
		const second = await as(ids.owner).get(linkRoute(meetingId)());

		expect(second.body.attendanceToken).toBe(first.body.attendanceToken);
	});

	it('the token is minted once, not on every list', async () => {
		const before = await getDS().getRepository(CommunityMeeting).findOneByOrFail({ id: otherMeetingId });
		expect(before.attendanceToken).toBeNull();
	});
});
