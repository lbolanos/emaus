/**
 * Round 5 (2026-12-14): accepting a retreat invitation requires the token
 * that was mailed to the invitee. A user id alone — it leaks through any
 * listing that serializes users — must not set a password or activate roles.
 *
 * Real service on the test database; only the mailer is fake.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { InvitationService } from '@/services/invitationService';
import { User } from '@/entities/user.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { v4 as uuidv4 } from 'uuid';
import * as bcrypt from 'bcrypt';

jest.mock('@/services/userManagementMailer', () => ({
	UserManagementMailer: jest.fn().mockImplementation(() => ({
		sendUserInvitation: jest.fn().mockResolvedValue(true),
	})),
}));

const DAY = 24 * 60 * 60 * 1000;
// The factory creates every user with this password.
const ORIGINAL_PASSWORD = 'password123';
const ATTACKER_PASSWORD = 'chosen-by-whoever-learned-the-user-id';

describe('invitation acceptance requires the mailed token (round 5)', () => {
	let service: InvitationService;
	let retreatId: string;
	let otherRetreatId: string;
	let roleId: number;

	beforeAll(async () => {
		await setupTestDatabase();
		service = new InvitationService();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		retreatId = (await TestDataFactory.createTestRetreat()).id;
		otherRetreatId = (await TestDataFactory.createTestRetreat()).id;
		roleId = (await TestDataFactory.createTestRole()).id;
	});

	const userRepo = () => TestDataFactory.getDataSource().getRepository(User);
	const rowsRepo = () => TestDataFactory.getDataSource().getRepository(UserRetreat);

	const storedPasswordIs = async (userId: string, candidate: string) => {
		const user = await userRepo().findOne({ where: { id: userId } });
		return bcrypt.compare(candidate, user!.password!);
	};

	const rowStatuses = async (userId: string) => {
		const rows = await rowsRepo().find({ where: { userId }, order: { retreatId: 'ASC' } });
		return rows.map((row) => `${row.retreatId === retreatId ? 'this' : 'other'}:${row.status}`);
	};

	it('rejects an acceptance that only names the user and leaves the account untouched', async () => {
		const pending = await TestDataFactory.createPendingUserWithInvitation(retreatId, roleId);

		for (const token of [undefined, '', '   ', 12345, null, uuidv4()]) {
			const result = await service.acceptInvitation(
				pending.id,
				'Renamed by a stranger',
				ATTACKER_PASSWORD,
				token as any,
			);
			expect(result.success).toBe(false);
			expect(result.message).toBe('Invalid or expired invitation');
		}

		const user = await userRepo().findOne({ where: { id: pending.id } });
		expect(user?.isPending).toBe(true);
		expect(user?.displayName).toBe('Test User');
		expect(await storedPasswordIs(pending.id, ORIGINAL_PASSWORD)).toBe(true);
		expect(await storedPasswordIs(pending.id, ATTACKER_PASSWORD)).toBe(false);
		expect(await rowStatuses(pending.id)).toEqual(['this:pending']);
	});

	it('rejects the token of another invitee', async () => {
		const victim = await TestDataFactory.createPendingUserWithInvitation(retreatId, roleId);
		const other = await TestDataFactory.createPendingUserWithInvitation(otherRetreatId, roleId);

		const result = await service.acceptInvitation(
			victim.id,
			'Renamed by a stranger',
			ATTACKER_PASSWORD,
			other.invitationToken!,
		);

		expect(result.success).toBe(false);
		expect(await storedPasswordIs(victim.id, ATTACKER_PASSWORD)).toBe(false);
		expect(await rowStatuses(victim.id)).toEqual(['this:pending']);
	});

	it('rejects an expired invitation even when its token is presented', async () => {
		const yesterday = new Date(Date.now() - DAY);
		const pending = await TestDataFactory.createTestUser({
			isPending: true,
			invitationToken: 'an-expired-legacy-token',
			invitationExpiresAt: yesterday,
		});
		await rowsRepo().save({
			userId: pending.id,
			retreatId,
			roleId,
			status: 'pending',
			invitationToken: 'an-expired-row-token',
			expiresAt: yesterday,
		});

		for (const token of ['an-expired-legacy-token', 'an-expired-row-token']) {
			const result = await service.acceptInvitation(
				pending.id,
				'Renamed by a stranger',
				ATTACKER_PASSWORD,
				token,
			);
			expect(result.success).toBe(false);
		}

		expect((await userRepo().findOne({ where: { id: pending.id } }))?.isPending).toBe(true);
		expect(await storedPasswordIs(pending.id, ATTACKER_PASSWORD)).toBe(false);
		expect(await rowStatuses(pending.id)).toEqual(['this:pending']);
	});

	it('activates a pending user only with the token that was mailed', async () => {
		const pending = await TestDataFactory.createPendingUserWithInvitation(retreatId, roleId);

		const result = await service.acceptInvitation(
			pending.id,
			'Real Invitee',
			'a-password-set-by-the-invitee',
			pending.invitationToken!,
		);

		expect(result.success).toBe(true);
		const user = await userRepo().findOne({ where: { id: pending.id } });
		expect(user?.isPending).toBe(false);
		expect(user?.displayName).toBe('Real Invitee');
		expect(await storedPasswordIs(pending.id, 'a-password-set-by-the-invitee')).toBe(true);
		expect(await rowStatuses(pending.id)).toEqual(['this:active']);
	});

	it('accepts the legacy token stamped on the user row (invitations that predate per-row tokens)', async () => {
		const pending = await TestDataFactory.createTestUser({
			isPending: true,
			invitationToken: 'a-live-legacy-token',
			invitationExpiresAt: new Date(Date.now() + DAY),
		});

		const result = await service.acceptInvitation(
			pending.id,
			'Real Invitee',
			'a-password-set-by-the-invitee',
			'a-live-legacy-token',
		);

		expect(result.success).toBe(true);
		expect((await userRepo().findOne({ where: { id: pending.id } }))?.isPending).toBe(false);
	});

	it('does not revive an expired invitation when a live one is accepted', async () => {
		const active = await TestDataFactory.createTestUser();
		await rowsRepo().save([
			{
				userId: active.id,
				retreatId,
				roleId,
				status: 'pending',
				invitationToken: 'expired-row-token',
				expiresAt: new Date(Date.now() - DAY),
			},
			{
				userId: active.id,
				retreatId: otherRetreatId,
				roleId,
				status: 'pending',
				invitationToken: 'live-row-token',
				expiresAt: new Date(Date.now() + DAY),
			},
		]);

		const result = await service.acceptInvitation(
			active.id,
			'Real Invitee',
			'a-password-set-by-the-invitee',
			'live-row-token',
		);

		expect(result.success).toBe(true);
		expect(await storedPasswordIs(active.id, ORIGINAL_PASSWORD)).toBe(true);
		const rows = await rowsRepo().find({ where: { userId: active.id } });
		const statusByRetreat = new Map(rows.map((row) => [row.retreatId, row.status]));
		expect(statusByRetreat.get(otherRetreatId)).toBe('active');
		expect(statusByRetreat.get(retreatId)).toBe('pending');
	});

	it('never serializes the invitation token of a pending membership', async () => {
		const pending = await TestDataFactory.createPendingUserWithInvitation(retreatId, roleId);
		const row = await rowsRepo().findOne({ where: { userId: pending.id } });
		expect(row?.invitationToken).toBeTruthy();

		const direct = JSON.parse(JSON.stringify(row));
		const nested = JSON.parse(JSON.stringify({ memberships: [row], other: 1 }));

		expect(direct).not.toHaveProperty('invitationToken');
		expect(nested.memberships[0]).not.toHaveProperty('invitationToken');
		expect(JSON.stringify(nested)).not.toContain(row!.invitationToken!);
		// The rest of the row still travels.
		expect(direct).toMatchObject({ userId: pending.id, retreatId, status: 'pending' });
	});
});
