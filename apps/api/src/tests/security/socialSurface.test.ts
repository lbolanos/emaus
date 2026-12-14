/**
 * Round 5 (2026-12-14): the social surface only asks for a session, so it is
 * reachable by any self-registered account. It used to hand out the whole user
 * directory (emails, "isPending", the complete participant record) and to link
 * any record to the caller by id.
 *
 * Real service and controller on the test database. Both are imported after
 * the database is ready: their repositories bind at import time.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { createMockRequest, createMockResponse } from '../test-utils/authTestUtils';
import { AppDataSource } from '@/data-source';
import { UserProfile } from '@/entities/userProfile.entity';
import { Participant } from '@/entities/participant.entity';
import { User } from '@/entities/user.entity';

let service: typeof import('@/services/userProfileService');
let controller: typeof import('@/controllers/userProfileController');

const stamp = Date.now();
const uid = (n: number) => `r5-social-${stamp}-${n}`;
const emailOf = (n: number) => `r5-social-${stamp}-${n}@example.com`;

// Every secret or private value planted in the fixtures; none may appear in an answer.
const CANARIES = [
	'invite-canary-token',
	'verify-canary-token',
	'google-canary-id',
	'private-medication-note',
	'private-emergency-contact',
	'5500000999',
	'$2b$',
] as const;

let retreatId: string;
let otherRetreatId: string;
let seq = 0;

const nextId = () => {
	seq += 1;
	return { id: uid(seq), email: emailOf(seq) };
}

const mkUser = async (overrides: Partial<User> & { id: string; email: string }) =>
	TestDataFactory.createTestUser({ ...overrides });

const setShowEmail = async (userId: string, showEmail: boolean) => {
	// The profile row is created lazily on first read.
	await service.getUserProfile(userId);
	await AppDataSource.getRepository(UserProfile).update({ userId }, { showEmail });
};

const participantRepo = () => AppDataSource.getRepository(Participant);
const userRepo = () => AppDataSource.getRepository(User);

const mkRecord = (owner: Partial<Participant>) =>
	TestDataFactory.createTestParticipant(retreatId, {
		cellPhone: '5500000999',
		medicationDetails: 'private-medication-note',
		emergencyContact1Name: 'private-emergency-contact',
		...owner,
	});

const expectNoCanaries = (payload: unknown) => {
	const text = JSON.stringify(payload);
	for (const canary of CANARIES) {
		expect(text).not.toContain(canary);
	}
};

describe('social surface (round 5)', () => {
	beforeAll(async () => {
		await setupTestDatabase();
		service = await import('@/services/userProfileService');
		controller = await import('@/controllers/userProfileController');
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	// clearTestData() lists "user_profile" and "participant", but the tables are
	// user_profiles and participants: rows there survive between tests, and a
	// surviving row blocks its DELETE on users. This suite removes its own rows
	// first so every test starts from nothing.
	const removeOwnRows = async () => {
		// users.participantId points at participants and participants.userId at
		// users, and a profile row blocks its user: clear the link first, then
		// records, then accounts.
		await AppDataSource.query(`DELETE FROM user_profiles WHERE userId LIKE 'r5-social-${stamp}-%'`);
		await AppDataSource.query(`UPDATE users SET participantId = NULL WHERE id LIKE 'r5-social-${stamp}-%'`);
		const ownRecords = `(SELECT id FROM participants WHERE LOWER(TRIM(email)) LIKE 'r5-social-${stamp}-%')`;
		await AppDataSource.query(`DELETE FROM retreat_participants WHERE participantId IN ${ownRecords}`);
		await AppDataSource.query(`DELETE FROM participants WHERE id IN ${ownRecords}`);
		await AppDataSource.query(
			`DELETE FROM users WHERE id LIKE 'r5-social-${stamp}-%' OR id LIKE 'r5-crowd-${stamp}-%'`,
		);
	};

	beforeEach(async () => {
		await removeOwnRows();
		await clearTestData();
		seq = 0;
		retreatId = (await TestDataFactory.createTestRetreat()).id;
		otherRetreatId = (await TestDataFactory.createTestRetreat()).id;
	});

	describe('user search', () => {
		it('returns public fields only: no email, no account state, no record', async () => {
			const who = nextId();
			const user = await mkUser({
				...who,
				displayName: 'Round Five Hidden',
				googleId: 'google-canary-id',
				invitationToken: 'invite-canary-token',
				emailVerificationToken: 'verify-canary-token',
			});
			await service.getUserProfile(user.id); // default profile: email hidden
			const record = await mkRecord({ email: who.email });
			await participantRepo().update({ id: record.id }, { userId: user.id });

			const results = await service.searchUsers('Round Five Hidden');

			expect(results).toHaveLength(1);
			const [result] = results;
			expect(Object.keys(result).sort()).toEqual(['participant', 'profile', 'user']);
			expect(Object.keys(result.user).sort()).toEqual(['createdAt', 'displayName', 'id', 'photo']);
			expect(result.user).toMatchObject({ id: user.id, displayName: 'Round Five Hidden' });
			// Presence only: not the id, not the type, nothing inside the record.
			expect(result.participant).toEqual({ present: true });
			expect(result.profile).not.toHaveProperty('favoriteMenuItems');
			expect(result.profile).not.toHaveProperty('user');
			expectNoCanaries(results);
			expect(JSON.stringify(results)).not.toContain(who.email);
		});

		it('gives the email only to someone who chose to show it', async () => {
			const hidden = nextId();
			const shown = nextId();
			const hiddenUser = await mkUser({ ...hidden, displayName: 'Round Five Mail' });
			const shownUser = await mkUser({ ...shown, displayName: 'Round Five Mail' });
			await setShowEmail(hiddenUser.id, false);
			await setShowEmail(shownUser.id, true);

			const results = await service.searchUsers('Round Five Mail');
			const emailByUser = new Map(results.map((r) => [r.user.id, r.user.email]));

			expect(emailByUser.get(hiddenUser.id)).toBeUndefined();
			expect(emailByUser.get(shownUser.id)).toBe(shown.email);
		});

		it('does not list an invited account that was never activated', async () => {
			const live = nextId();
			await mkUser({ ...live, displayName: 'Round Five Invite' });
			await TestDataFactory.createTestUser({
				id: uid(99),
				email: emailOf(99),
				displayName: 'Round Five Invite',
				isPending: true,
				invitationToken: 'invite-canary-token',
			});

			const results = await service.searchUsers('Round Five Invite');

			expect(results.map((r) => r.user.id)).toEqual([live.id]);
			expectNoCanaries(results);
		});

		it('finds nobody by an email its owner did not choose to show', async () => {
			const hidden = nextId();
			const shown = nextId();
			const hiddenUser = await mkUser({ ...hidden, displayName: 'Round Five Mailbox' });
			const shownUser = await mkUser({ ...shown, displayName: 'Round Five Mailbox' });
			await setShowEmail(hiddenUser.id, false);
			await setShowEmail(shownUser.id, true);

			// Searching by the address is a "is this email registered?" oracle.
			expect(await service.searchUsers(`${hidden.email}`)).toEqual([]);
			const bySharedEmail = await service.searchUsers(shown.email);
			expect(bySharedEmail.map((r) => r.user.id)).toEqual([shownUser.id]);
		});

		it('stops at a bounded number of results', async () => {
			for (let i = 0; i < service.USER_SEARCH_LIMIT + 5; i += 1) {
				await AppDataSource.query(
					`INSERT INTO users (id, email, displayName, password, createdAt, updatedAt)
					 VALUES (?, ?, 'Round Five Crowd', 'x', datetime('now'), datetime('now'))`,
					[uid(1000 + i), `r5-crowd-${stamp}-${i}@example.com`],
				);
			}

			const results = await service.searchUsers('Round Five Crowd');

			expect(results).toHaveLength(service.USER_SEARCH_LIMIT);
		});

		it('with a retreat filter, finds people registered in the retreat however they sort', async () => {
			const here = nextId();
			const hereUser = await mkUser({ ...here, displayName: 'Round Five Zeta Retreat' });
			const hereRecord = await mkRecord({ email: here.email });
			await participantRepo().update({ id: hereRecord.id }, { userId: hereUser.id });
			// Fifty people not registered in the retreat, all sorting before her.
			for (let i = 0; i < service.USER_SEARCH_LIMIT; i += 1) {
				await AppDataSource.query(
					`INSERT INTO users (id, email, displayName, password, createdAt, updatedAt)
					 VALUES (?, ?, 'Round Five Alpha Retreat', 'x', datetime('now'), datetime('now'))`,
					[uid(2000 + i), `r5-crowd-${stamp}-r${i}@example.com`],
				);
			}

			const results = await service.searchUsers('Round Five', { retreatId });

			expect(results.map((r) => r.user.id)).toEqual([hereUser.id]);
		});

		it('with a retreat filter, only counts people registered in that retreat', async () => {
			const here = nextId();
			const there = nextId();
			const hereUser = await mkUser({ ...here, displayName: 'Round Five Retreat' });
			const thereUser = await mkUser({ ...there, displayName: 'Round Five Retreat' });
			const hereRecord = await mkRecord({ email: here.email });
			const thereRecord = await TestDataFactory.createTestParticipant(otherRetreatId, { email: there.email });
			await participantRepo().update({ id: hereRecord.id }, { userId: hereUser.id });
			await participantRepo().update({ id: thereRecord.id }, { userId: thereUser.id });

			const results = await service.searchUsers('Round Five Retreat', { retreatId });

			expect(results.map((r) => r.user.id)).toEqual([hereUser.id]);
		});
	});

	describe('public profile', () => {
		it('carries no credential, Google id, account state or record', async () => {
			const who = nextId();
			const viewer = nextId();
			const user = await mkUser({
				...who,
				displayName: 'Round Five Profile',
				googleId: 'google-canary-id',
				invitationToken: 'invite-canary-token',
				emailVerificationToken: 'verify-canary-token',
				isPending: false,
				emailVerified: false,
			});
			const viewerUser = await mkUser(viewer);
			await service.getUserProfile(user.id);
			const record = await mkRecord({ email: who.email });
			await participantRepo().update({ id: record.id }, { userId: user.id });
			await userRepo().update({ id: user.id }, { participantId: record.id });

			const profile = await service.getPublicProfile(user.id, viewerUser.id);

			expect(profile).not.toBeNull();
			expect(Object.keys(profile!.user).sort()).toEqual(['createdAt', 'displayName', 'id', 'photo']);
			expect(profile!.participant).toEqual({ present: true });
			expect(profile!.profile).not.toHaveProperty('favoriteMenuItems');
			expect(profile!.profile).not.toHaveProperty('user');
			expectNoCanaries(profile);
			expect(JSON.stringify(profile)).not.toContain(who.email);
			expect(JSON.stringify(profile)).not.toContain(record.id);
		});

		it('shows the email when the owner allows it', async () => {
			const who = nextId();
			const user = await mkUser(who);
			await service.getUserProfile(user.id);
			await setShowEmail(user.id, true);

			const profile = await service.getPublicProfile(user.id);

			expect(profile!.user.email).toBe(who.email);
		});
	});

	describe('linking a participant record', () => {
		it('refuses an account whose email was never verified', async () => {
			const who = nextId();
			const user = await mkUser({ ...who, emailVerified: false });
			const record = await mkRecord({ email: who.email });

			await expect(service.linkUserToParticipant(user.id, record.id)).rejects.toMatchObject({
				code: 'EMAIL_NOT_VERIFIED',
			});
			expect((await participantRepo().findOneBy({ id: record.id }))?.userId).toBeNull();
		});

		it("refuses a record that carries someone else's email", async () => {
			const me = nextId();
			const theirs = nextId();
			const user = await mkUser({ ...me, emailVerified: true });
			const record = await mkRecord({ email: theirs.email });

			await expect(service.linkUserToParticipant(user.id, record.id)).rejects.toMatchObject({
				code: 'EMAIL_MISMATCH',
			});
			expect((await participantRepo().findOneBy({ id: record.id }))?.userId).toBeNull();
			expect((await userRepo().findOneBy({ id: user.id }))?.participantId).toBeNull();
		});

		it('refuses a record another account already owns', async () => {
			const who = nextId();
			const other = nextId();
			const user = await mkUser({ ...who, emailVerified: true });
			const owner = await mkUser(other);
			const record = await mkRecord({ email: who.email });
			await participantRepo().update({ id: record.id }, { userId: owner.id });

			await expect(service.linkUserToParticipant(user.id, record.id)).rejects.toMatchObject({
				code: 'PARTICIPANT_ALREADY_LINKED',
			});
			expect((await participantRepo().findOneBy({ id: record.id }))?.userId).toBe(owner.id);
		});

		it('refuses to move an account that is already linked elsewhere', async () => {
			const who = nextId();
			const user = await mkUser({ ...who, emailVerified: true });
			const current = await mkRecord({ email: who.email });
			const another = await mkRecord({ email: who.email });
			await userRepo().update({ id: user.id }, { participantId: current.id });

			await expect(service.linkUserToParticipant(user.id, another.id)).rejects.toMatchObject({
				code: 'USER_ALREADY_LINKED',
			});
			expect((await participantRepo().findOneBy({ id: another.id }))?.userId).toBeNull();
		});

		it('links the record that carries the verified email, and answers without the record', async () => {
			const who = nextId();
			const user = await mkUser({ ...who, displayName: 'Round Five Owner', emailVerified: true });
			const record = await mkRecord({ email: `  ${who.email.toUpperCase()} ` });

			const result = await service.linkUserToParticipant(user.id, record.id);

			expect((await participantRepo().findOneBy({ id: record.id }))?.userId).toBe(user.id);
			expect((await userRepo().findOneBy({ id: user.id }))?.participantId).toBe(record.id);
			expect(result.user).toEqual({ id: user.id, displayName: 'Round Five Owner', participantId: record.id });
			expect(Object.keys(result.participant).sort()).toEqual(['firstName', 'lastName']);
			expectNoCanaries(result);
		});
	});

	describe('controller answers', () => {
		it('maps a refused link to 403/409/404 and never echoes an internal error', async () => {
			const who = nextId();
			const unverified = await mkUser({ ...who, emailVerified: false });
			const verified = await mkUser({ ...nextId(), emailVerified: true });
			const theirs = await mkRecord({ email: nextId().email });
			const owner = await mkUser(nextId());
			const owned = await mkRecord({ email: (await userRepo().findOneBy({ id: verified.id }))!.email });
			await participantRepo().update({ id: owned.id }, { userId: owner.id });

			const call = async (user: User, participantId: string) => {
				const res = createMockResponse();
				await controller.linkUserToParticipantController(
					createMockRequest(user, {}, { participantId }),
					res,
				);
				return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
			};

			expect(await call(unverified, theirs.id)).toMatchObject({ status: 403, body: { error: 'EMAIL_NOT_VERIFIED' } });
			expect(await call(verified, theirs.id)).toMatchObject({ status: 403, body: { error: 'EMAIL_MISMATCH' } });
			expect(await call(verified, owned.id)).toMatchObject({ status: 409, body: { error: 'PARTICIPANT_ALREADY_LINKED' } });
			expect(await call(verified, '00000000-0000-4000-8000-000000000000')).toEqual({
				status: 404,
				body: { message: 'Participante no encontrado' },
			});
		});

		it('rejects an oversized search before touching the database', async () => {
			const res = createMockResponse();
			await controller.searchUsersController(
				{ query: { q: 'x'.repeat(101) } } as any,
				res,
			);

			expect(res.status.mock.calls[0][0]).toBe(400);
		});
	});
});
