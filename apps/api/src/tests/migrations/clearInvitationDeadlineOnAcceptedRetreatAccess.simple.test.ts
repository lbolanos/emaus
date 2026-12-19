/**
 * Migration 20261218230000: the 7-day deadline to accept an emailed invitation
 * stayed on the active row and the hourly cleanup expired the access with it.
 * The migration clears that deadline and gives back access lost to it, only on
 * retreats that have not ended.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { Retreat } from '@/entities/retreat.entity';
import { ClearInvitationDeadlineOnAcceptedRetreatAccess20261218230000 } from '@/migrations/sqlite/20261218230000_ClearInvitationDeadlineOnAcceptedRetreatAccess';

const DAY = 86_400_000;
const ds = () => TestDataFactory.getDataSource();

describe('ClearInvitationDeadlineOnAcceptedRetreatAccess20261218230000', () => {
	beforeAll(async () => {
		await setupTestDatabase();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
	});

	const row = async (opts: {
		retreat: Retreat;
		status: string;
		invitedAt: Date;
		expiresAt: Date | null;
	}) => {
		const user = await TestDataFactory.createTestUser({ email: `m-${Math.random()}@example.com` });
		const role = await TestDataFactory.createTestRole();
		const saved = await ds().getRepository(UserRetreat).save({
			userId: user.id,
			retreatId: opts.retreat.id,
			roleId: role.id,
			status: opts.status as any,
			invitedAt: opts.invitedAt,
			expiresAt: opts.expiresAt ?? undefined,
		});
		return saved.id;
	};

	const read = (id: number) => ds().getRepository(UserRetreat).findOneOrFail({ where: { id } });

	it('keeps accepted access, gives back what the deadline took on live retreats, leaves the rest', async () => {
		const upcoming = await TestDataFactory.createTestRetreat({
			startDate: new Date(Date.now() + 60 * DAY),
			endDate: new Date(Date.now() + 62 * DAY),
		} as any);
		const ended = await TestDataFactory.createTestRetreat({
			startDate: new Date(Date.now() - 62 * DAY),
			endDate: new Date(Date.now() - 60 * DAY),
		} as any);
		const invitedAt = new Date(Date.now() - 2 * DAY);
		const deadline = new Date(invitedAt.getTime() + 7 * DAY);

		const activeWithDeadline = await row({ retreat: upcoming, status: 'active', invitedAt, expiresAt: deadline });
		const lostOnUpcoming = await row({
			retreat: upcoming,
			status: 'expired',
			invitedAt: new Date(Date.now() - 10 * DAY),
			expiresAt: new Date(Date.now() - 3 * DAY),
		});
		const lostOnEnded = await row({
			retreat: ended,
			status: 'expired',
			invitedAt: new Date(Date.now() - 70 * DAY),
			expiresAt: new Date(Date.now() - 63 * DAY),
		});
		// An end date an admin chose in "Expira" is not the invitation deadline
		const adminChosen = await row({
			retreat: upcoming,
			status: 'active',
			invitedAt,
			expiresAt: new Date(invitedAt.getTime() + 30 * DAY),
		});

		const runner = ds().createQueryRunner();
		await new ClearInvitationDeadlineOnAcceptedRetreatAccess20261218230000().up(runner);
		// Converges when it runs again
		await new ClearInvitationDeadlineOnAcceptedRetreatAccess20261218230000().up(runner);
		await runner.release();

		expect(await read(activeWithDeadline)).toMatchObject({ status: 'active', expiresAt: null });
		expect(await read(lostOnUpcoming)).toMatchObject({ status: 'active', expiresAt: null });
		expect((await read(lostOnEnded)).status).toBe('expired');
		const kept = await read(adminChosen);
		expect(kept.status).toBe('active');
		expect(kept.expiresAt).not.toBeNull();
	});
});
