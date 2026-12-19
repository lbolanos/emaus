/**
 * Quick assign picks people from the user search, which leaves out the email of
 * anyone who keeps it private — most users. It used to post `email: undefined`
 * and the assignment never landed (Veracruz XXIV, 2026-12-18). It now sends the
 * user id, and the controller resolves the email itself.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { createMockRequest, createMockResponse } from '../test-utils/authTestUtils';
import { inviteUserToRetreat } from '@/controllers/retreatRoleController';
import { Role } from '@/entities/role.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { User } from '@/entities/user.entity';
import { Retreat } from '@/entities/retreat.entity';

describe('POST /retreat-roles/:retreatId/invite — quick assign by user id', () => {
	let creator: User;
	let target: User;
	let retreat: Retreat;
	let adminRole: Role;

	beforeAll(async () => {
		await setupTestDatabase();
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
		creator = await TestDataFactory.createTestUser({ email: `creator-${Date.now()}@example.com` });
		target = await TestDataFactory.createTestUser({ email: `private-${Date.now()}@example.com` });
		retreat = await TestDataFactory.createTestRetreat({ createdBy: creator.id } as Partial<Retreat>);
		const roles = TestDataFactory.getDataSource().getRepository(Role);
		adminRole =
			(await roles.findOne({ where: { name: 'admin' } })) ??
			(await TestDataFactory.createTestRole({ name: 'admin' }));
	});

	const assign = async (body: Record<string, unknown>) => {
		const req = {
			...createMockRequest({ id: creator.id }, body, { retreatId: retreat.id }),
			// The audit log reads them
			headers: { 'user-agent': 'jest' },
			ip: '127.0.0.1',
		} as any;
		const res = createMockResponse();
		await inviteUserToRetreat(req, res);
		return res;
	};

	it('assigns the role to the user picked by id, active right away', async () => {
		const res = await assign({ userId: target.id, roleName: 'admin' });

		expect(res.status).toHaveBeenCalledWith(201);
		const row = await TestDataFactory.getDataSource()
			.getRepository(UserRetreat)
			.findOne({ where: { userId: target.id, retreatId: retreat.id } });
		expect(row?.status).toBe('active');
		expect(row?.roleId).toBe(adminRole.id);
	});

	it('activates an invitation that was left pending', async () => {
		await TestDataFactory.getDataSource().getRepository(UserRetreat).save({
			userId: target.id,
			retreatId: retreat.id,
			roleId: adminRole.id,
			status: 'pending',
			invitationToken: `token-${Date.now()}`,
		});

		const res = await assign({ userId: target.id, roleName: 'admin' });

		expect(res.status).toHaveBeenCalledWith(201);
		const row = await TestDataFactory.getDataSource()
			.getRepository(UserRetreat)
			.findOne({ where: { userId: target.id, retreatId: retreat.id } });
		expect(row?.status).toBe('active');
	});

	it('answers 404 for a user id that does not exist', async () => {
		const res = await assign({ userId: 'no-such-user', roleName: 'admin' });

		expect(res.status).toHaveBeenCalledWith(404);
	});

	it('still works by email, as the invite form sends it', async () => {
		const res = await assign({ email: target.email, roleName: 'admin' });

		expect(res.status).toHaveBeenCalledWith(201);
	});

	it('asks for an email or a user id', async () => {
		const res = await assign({ roleName: 'admin' });

		expect(res.status).toHaveBeenCalledWith(400);
	});
});
