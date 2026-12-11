/**
 * `retreat.communityId` es opcional, pero ponerlo no es inocuo: ese vínculo es
 * lo que autoriza a leer la asistencia a reuniones del equipo servidor desde el
 * retiro (`GET /communities/:id/server-attendance/:retreatId`). De ahí el guard:
 * vincular exige administrar la comunidad; desvincular no exige nada, porque
 * soltar el vínculo no da acceso a nada.
 */
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { createMockResponse } from '../test-utils/authTestUtils';
import { AppDataSource } from '@/data-source';
import { Retreat } from '@/entities/retreat.entity';
import { createRetreat, updateRetreat } from '@/controllers/retreatController';
import { authorizationService } from '@/middleware/authorization';

const requestFor = (user: any, retreatId: string, body: any) =>
	({ user, body, params: { id: retreatId }, query: {} }) as any;

/** Active membership with the (permission-less) `admin` role of this suite. */
const grantRetreatAdmin = async (user: any, retreatId: string) => {
	const { UserRole } = await import('@/entities/userRole.entity');
	const adminRole = await AppDataSource.getRepository(
		(await import('@/entities/role.entity')).Role,
	).findOneByOrFail({ name: 'admin' });
	await AppDataSource.getRepository(UserRole).save({
		userId: user.id,
		roleId: adminRole.id,
	});
	const { UserRetreat } = await import('@/entities/userRetreat.entity');
	await AppDataSource.getRepository(UserRetreat).save({
		userId: user.id,
		retreatId,
		roleId: adminRole.id,
		status: 'active',
	});
};

describe('vínculo retiro ↔ comunidad', () => {
	let superadminRole: any;

	beforeAll(async () => {
		await setupTestDatabase();
		superadminRole = await TestDataFactory.createTestRole({ name: 'superadmin' });
		await TestDataFactory.createTestRole({ name: 'admin' });
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		jest.restoreAllMocks();
	});

	const communityIdOf = async (retreatId: string) => {
		const retreat = await AppDataSource.getRepository(Retreat).findOne({
			where: { id: retreatId },
		});
		return retreat?.communityId ?? null;
	};

	it('un admin activo de la comunidad puede vincular su retiro', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		await TestDataFactory.createTestCommunityAdmin(community.id, owner.id, {
			role: 'owner',
			status: 'active',
		});
		const retreat = await TestDataFactory.createTestRetreat();

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(owner, retreat.id, { communityId: community.id }), res, next);

		expect(next).not.toHaveBeenCalled();
		expect(await communityIdOf(retreat.id)).toBe(community.id);
	});

	it('rechaza con 403 a quien no administra esa comunidad', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		const outsider = await TestDataFactory.createTestUser();
		const retreat = await TestDataFactory.createTestRetreat();

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(
			requestFor(outsider, retreat.id, { communityId: community.id }),
			res,
			next,
		);

		expect(res.status).toHaveBeenCalledWith(403);
		expect(await communityIdOf(retreat.id)).toBeNull();
	});

	// Regresión: el guard tiraba el 403 pero el catch de `createRetreat` solo
	// traducía el 409, y el errorHandler global solo trata el 413 — así que el
	// intento de colgar un retiro NUEVO de una comunidad ajena respondía 500.
	// El vínculo nunca se creaba (el guard corre antes del insert), pero el
	// coordinador recibía "Internal Server Error" en vez del motivo.
	it('al CREAR, rechaza con 403 y no con 500 a quien no administra esa comunidad', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		const outsider = await TestDataFactory.createTestUser();

		const res = createMockResponse();
		const next = jest.fn();
		await createRetreat(
			{ user: outsider, body: { communityId: community.id }, params: {}, query: {} } as any,
			res,
			next,
		);

		expect(res.status).toHaveBeenCalledWith(403);
		expect(next).not.toHaveBeenCalled();
		const created = await AppDataSource.getRepository(Retreat).count({
			where: { communityId: community.id },
		});
		expect(created).toBe(0);
	});

	it('un superadmin puede vincular sin fila en community_admin', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		const superadmin = await TestDataFactory.createTestUser();
		const { UserRole } = await import('@/entities/userRole.entity');
		await AppDataSource.getRepository(UserRole).save({
			userId: superadmin.id,
			roleId: superadminRole.id,
		});
		const retreat = await TestDataFactory.createTestRetreat();

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(
			requestFor(superadmin, retreat.id, { communityId: community.id }),
			res,
			next,
		);

		expect(res.status).not.toHaveBeenCalledWith(403);
		expect(await communityIdOf(retreat.id)).toBe(community.id);
	});

	it('desvincular (null) no exige permisos de comunidad', async () => {
		// Who unlinks here ADMINISTERS the retreat but not the community: the
		// community permission is what must not be required. A user with no
		// relation to either is refused — see the round-3 cases below.
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		const retreat = await TestDataFactory.createTestRetreat();
		await AppDataSource.getRepository(Retreat).update(retreat.id, {
			communityId: community.id,
		});
		const retreatAdmin = await TestDataFactory.createTestUser();
		await grantRetreatAdmin(retreatAdmin, retreat.id);

		jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(true);
		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(retreatAdmin, retreat.id, { communityId: null }), res, next);

		expect(res.status).not.toHaveBeenCalledWith(403);
		expect(await communityIdOf(retreat.id)).toBeNull();
	});

	it('una actualización que no menciona communityId no dispara el guard', async () => {
		const outsider = await TestDataFactory.createTestUser();
		const retreat = await TestDataFactory.createTestRetreat();
		// Updating retreat fields demands retreat:update IN the retreat (fix
		// 2026-12-08, round 2): the role is granted for realism; the permission
		// itself is granted through the singleton spy because the RBAC matrix
		// is covered by the supertest harness. What this test exercises is
		// that the COMMUNITY guard does not fire.
		await grantRetreatAdmin(outsider, retreat.id);
		jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(true);

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(outsider, retreat.id, { parish: 'Otra parroquia' }), res, next);

		expect(res.status).not.toHaveBeenCalledWith(403);
		expect(next).not.toHaveBeenCalled();
	});

	// ---- Round 3 (2026-12-10): the community link is a narrow door ----
	// Round 2 skipped the retreat:update crossing whenever the body carried
	// communityId, and an unlink skipped the community guard too.

	const parishOf = async (retreatId: string) =>
		(await AppDataSource.getRepository(Retreat).findOneByOrFail({ id: retreatId })).parish;

	it('a community admin cannot smuggle other fields along with the link', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		await TestDataFactory.createTestCommunityAdmin(community.id, owner.id, {
			role: 'owner',
			status: 'active',
		});
		const retreat = await TestDataFactory.createTestRetreat();

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(
			requestFor(owner, retreat.id, { communityId: community.id, parish: 'Defaced' }),
			res,
			next,
		);

		expect(res.status).toHaveBeenCalledWith(403);
		expect(next).not.toHaveBeenCalled();
		expect(await parishOf(retreat.id)).not.toBe('Defaced');
		expect(await communityIdOf(retreat.id)).toBeNull();
	});

	it('a pure link moves only the link', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		await TestDataFactory.createTestCommunityAdmin(community.id, owner.id, {
			role: 'owner',
			status: 'active',
		});
		const retreat = await TestDataFactory.createTestRetreat();
		const parishBefore = await parishOf(retreat.id);

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(owner, retreat.id, { communityId: community.id }), res, next);

		expect(res.status).not.toHaveBeenCalledWith(403);
		expect(await communityIdOf(retreat.id)).toBe(community.id);
		expect(await parishOf(retreat.id)).toBe(parishBefore);
	});

	it('a community admin that does not administer the retreat may unlink its own community', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		await TestDataFactory.createTestCommunityAdmin(community.id, owner.id, {
			role: 'owner',
			status: 'active',
		});
		const retreat = await TestDataFactory.createTestRetreat();
		await AppDataSource.getRepository(Retreat).update(retreat.id, {
			communityId: community.id,
		});

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(owner, retreat.id, { communityId: null }), res, next);

		expect(res.status).not.toHaveBeenCalledWith(403);
		expect(await communityIdOf(retreat.id)).toBeNull();
	});

	it('a user with no relation to the retreat or its community cannot unlink it', async () => {
		const owner = await TestDataFactory.createTestUser();
		const community = await TestDataFactory.createTestCommunity(owner.id);
		const stranger = await TestDataFactory.createTestUser();
		const retreat = await TestDataFactory.createTestRetreat();
		await AppDataSource.getRepository(Retreat).update(retreat.id, {
			communityId: community.id,
		});

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(stranger, retreat.id, { communityId: null }), res, next);

		expect(res.status).toHaveBeenCalledWith(403);
		expect(await communityIdOf(retreat.id)).toBe(community.id);
	});

	it('unlinking a retreat that has no community is refused for a non-member', async () => {
		const stranger = await TestDataFactory.createTestUser();
		const retreat = await TestDataFactory.createTestRetreat();

		const res = createMockResponse();
		const next = jest.fn();
		await updateRetreat(requestFor(stranger, retreat.id, { communityId: null }), res, next);

		expect(res.status).toHaveBeenCalledWith(403);
		expect(next).not.toHaveBeenCalled();
	});

	it('retreat:update held in ANOTHER retreat does not open this one, with or without communityId', async () => {
		const stranger = await TestDataFactory.createTestUser();
		const retreat = await TestDataFactory.createTestRetreat();
		const elsewhere = await TestDataFactory.createTestRetreat();
		// The union permission: admin of `elsewhere`, nothing in `retreat`.
		jest
			.spyOn(authorizationService, 'hasPermissionInRetreat')
			.mockImplementation(async (_uid: string, retreatId: string) => retreatId === elsewhere.id);

		for (const body of [
			{ parish: 'Defaced' },
			{ communityId: null, parish: 'Defaced' },
			{ communityId: null },
		]) {
			const res = createMockResponse();
			const next = jest.fn();
			await updateRetreat(requestFor(stranger, retreat.id, body), res, next);
			expect(res.status).toHaveBeenCalledWith(403);
			expect(next).not.toHaveBeenCalled();
		}
		expect(await parishOf(retreat.id)).not.toBe('Defaced');
	});
});
