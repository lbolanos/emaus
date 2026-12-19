/**
 * A retreat invitation becomes access as soon as the invited person proves the
 * inbox it was mailed to — by Google, by a verified email + password, or by the
 * verification link — not only by clicking the invitation link.
 *
 * Veracruz XXIV, 2026-12-18: an admin invited two coordinators by email; both
 * signed in by the normal door, landed on "no retreats" and the invitations sat
 * pending until they were activated by hand.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { User } from '@/entities/user.entity';
import { Role } from '@/entities/role.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { Retreat } from '@/entities/retreat.entity';
import {
	activatePendingRetreatInvitations,
	configurePassportStrategies,
	passport,
} from '@/services/authService';

const ds = () => TestDataFactory.getDataSource();
const PASSWORD = 'longenough1';

describe('activatePendingRetreatInvitations', () => {
	let retreat: Retreat;
	let role: Role;

	beforeAll(async () => {
		await setupTestDatabase();
		configurePassportStrategies(passport, ds());
	});

	afterAll(async () => {
		try {
			const { performanceOptimizationService } = await import(
				'@/services/performanceOptimizationService'
			);
			performanceOptimizationService.cleanup();
		} catch {
			// not loaded
		}
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		retreat = await TestDataFactory.createTestRetreat();
		role = await TestDataFactory.createTestRole();
	});

	const invite = (user: User, expiresAt: Date | null = new Date(Date.now() + 86_400_000)) =>
		ds().getRepository(UserRetreat).save({
			userId: user.id,
			retreatId: retreat.id,
			roleId: role.id,
			status: 'pending',
			invitationToken: `token-${Math.random()}`,
			expiresAt: expiresAt ?? undefined,
		});

	const statusOf = async (user: User) =>
		(await ds().getRepository(UserRetreat).findOne({ where: { userId: user.id } }))?.status;

	it('activates the invitation of an account that already existed (password + verified email)', async () => {
		const user = await TestDataFactory.createTestUser({ emailVerified: true });
		await invite(user);

		expect(await activatePendingRetreatInvitations(user, ds())).toBe(1);
		expect(await statusOf(user)).toBe('active');
		// The deadline to accept is not an end date for the access
		const row = await ds().getRepository(UserRetreat).findOne({ where: { userId: user.id } });
		expect(row?.expiresAt ?? null).toBeNull();
	});

	it('activates an invited account that was never activated, once its inbox is proven', async () => {
		const user = await TestDataFactory.createTestUser({
			isPending: true,
			emailVerified: true,
			invitationToken: 'user-level-token',
		});
		await invite(user);

		await activatePendingRetreatInvitations(user, ds());

		const after = await ds().getRepository(User).findOne({ where: { id: user.id } });
		expect(after?.isPending).toBe(false);
		expect(after?.invitationToken ?? null).toBeNull();
		expect(await statusOf(user)).toBe('active');
	});

	it('does nothing while the email is not verified', async () => {
		const user = await TestDataFactory.createTestUser({ emailVerified: false });
		await invite(user);

		expect(await activatePendingRetreatInvitations(user, ds())).toBe(0);
		expect(await statusOf(user)).toBe('pending');
	});

	it('leaves an expired invitation alone', async () => {
		const user = await TestDataFactory.createTestUser({ emailVerified: true });
		await invite(user, new Date(Date.now() - 60_000));

		expect(await activatePendingRetreatInvitations(user, ds())).toBe(0);
		expect(await statusOf(user)).toBe('pending');
	});

	it('runs on a password sign-in, so the retreat is there on the first screen', async () => {
		const user = await TestDataFactory.createTestUser({
			email: `signin-${Date.now()}@example.com`,
			emailVerified: true,
			password: PASSWORD,
		});
		await invite(user);

		await new Promise<void>((resolve, reject) => {
			passport.authenticate('local', { session: false }, (err: any, signedIn: any) => {
				if (err) return reject(err);
				expect(signedIn).toBeTruthy();
				resolve();
			})({ body: { email: user.email, password: PASSWORD } });
		});

		expect(await statusOf(user)).toBe('active');
	});
});
