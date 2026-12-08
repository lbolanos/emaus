/**
 * A retreat role grants its permissions in that retreat only (fix 2026-12-08).
 *
 * Phase S1 contract:
 *  - `hasPermissionInRetreat(userId, retreatId, permission)` answers "can this
 *    user do X in THIS retreat": superadmin passes; otherwise the user needs
 *    access to the retreat AND the permission from their global roles or from
 *    their active role(s) in that retreat.
 *  - A pending (never accepted) retreat role grants NOTHING anywhere.
 *  - Several active roles in the same retreat count as their union.
 *  - Revoking a retreat role takes effect immediately (per-retreat permission
 *    cache must be invalidated together with the global one).
 *
 * The global `hasPermission` union intentionally remains for retreat-less
 * routes; crossing it with the retreat happens in the guards (phase S2).
 */
import { AppDataSource } from '@/data-source';
import { User } from '@/entities/user.entity';
import { Retreat } from '@/entities/retreat.entity';
import { House } from '@/entities/house.entity';
import { Role } from '@/entities/role.entity';
import { Permission } from '@/entities/permission.entity';
import { RolePermission } from '@/entities/rolePermission.entity';
import { UserRole } from '@/entities/userRole.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { authorizationService } from '@/middleware/authorization';
import { setupTestDatabase, teardownTestDatabase } from '../test-setup';

describe('retreat-scoped permissions (S1)', () => {
	let ds: typeof AppDataSource;
	const stamp = Date.now();
	const userId = `user-${stamp}-scoped`;
	const pendingUserId = `user-${stamp}-pending`;
	const superadminId = `user-${stamp}-super`;
	const globalUserId = `user-${stamp}-global`;
	const dualId = `user-${stamp}-dual`;
	const retreatA = `retreat-${stamp}-a`;
	const retreatB = `retreat-${stamp}-b`;
	let adminRoleId = 0;
	let serverRoleId = 0;

	const mkUser = (id: string) =>
		ds.getRepository(User).save(
			ds.getRepository(User).create({
				id,
				email: `${id}@example.com`,
				displayName: 'Scoped Fixture',
				password: 'not-a-real-hash',
				isPending: false,
			}),
		);

	const mkRetreat = (id: string) =>
		ds.getRepository(Retreat).save(
			ds.getRepository(Retreat).create({
				id,
				parish: `Parish ${id}`,
				startDate: new Date(),
				endDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
				houseId: `house-${stamp}`,
				createdBy: superadminId,
			}),
		);

	beforeAll(async () => {
		ds = await setupTestDatabase();

		await ds.getRepository(House).save(
			ds.getRepository(House).create({
				id: `house-${stamp}`,
				name: 'Scoped House',
				address1: '1 Test Street',
				city: 'Test City',
				state: 'Test State',
				zipCode: '00000',
				country: 'Test Country',
				capacity: 10,
			}),
		);

		for (const id of [userId, pendingUserId, superadminId, globalUserId, dualId]) {
			await mkUser(id);
		}
		for (const id of [retreatA, retreatB]) {
			await mkRetreat(id);
		}

		const roleRepo = ds.getRepository(Role);
		const admin = await roleRepo.save(roleRepo.create({ name: `admin-${stamp}`, description: 'a' }));
		const server = await roleRepo.save(
			roleRepo.create({ name: `regular_server-${stamp}`, description: 's' }),
		);
		const superadmin = await roleRepo.save(
			roleRepo.create({ name: 'superadmin', description: 'sa' }),
		);
		const globalHolder = await roleRepo.save(
			roleRepo.create({ name: `region_admin-${stamp}`, description: 'g' }),
		);
		adminRoleId = admin.id;
		serverRoleId = server.id;

		const permRepo = ds.getRepository(Permission);
		const tableUpdate = await permRepo.save(
			permRepo.create({ resource: 'table', operation: 'update' }),
		);
		const tableRead = await permRepo.save(permRepo.create({ resource: 'table', operation: 'read' }));

		const rpRepo = ds.getRepository(RolePermission);
		await rpRepo.save(rpRepo.create({ roleId: admin.id, permissionId: tableUpdate.id }));
		await rpRepo.save(rpRepo.create({ roleId: admin.id, permissionId: tableRead.id }));
		await rpRepo.save(rpRepo.create({ roleId: server.id, permissionId: tableRead.id }));
		await rpRepo.save(rpRepo.create({ roleId: globalHolder.id, permissionId: tableUpdate.id }));

		const urRepo = ds.getRepository(UserRetreat);
		// Main subject: admin (active) in A, regular_server (active) in B.
		await urRepo.save(urRepo.create({ userId, retreatId: retreatA, roleId: admin.id, status: 'active' }));
		await urRepo.save(urRepo.create({ userId, retreatId: retreatB, roleId: server.id, status: 'active' }));
		// An admin invitation to A that was never accepted.
		await urRepo.save(
			urRepo.create({ userId: pendingUserId, retreatId: retreatA, roleId: admin.id, status: 'pending' }),
		);
		await urRepo.save(
			urRepo.create({ userId: pendingUserId, retreatId: retreatB, roleId: server.id, status: 'active' }),
		);
		// Superadmin: global role only, no retreat memberships.
		await ds.getRepository(UserRole).save(
			ds.getRepository(UserRole).create({ userId: superadminId, roleId: superadmin.id }),
		);
		// Global role holding table:update, plus an active (read-only) retreat role in B.
		await ds.getRepository(UserRole).save(
			ds.getRepository(UserRole).create({ userId: globalUserId, roleId: globalHolder.id }),
		);
		await urRepo.save(
			urRepo.create({ userId: globalUserId, retreatId: retreatB, roleId: server.id, status: 'active' }),
		);
		// Two ACTIVE roles in the same retreat: union counts.
		await urRepo.save(urRepo.create({ userId: dualId, retreatId: retreatA, roleId: admin.id, status: 'active' }));
		await urRepo.save(urRepo.create({ userId: dualId, retreatId: retreatA, roleId: server.id, status: 'active' }));
	});

	afterAll(async () => {
		const { performanceOptimizationService } = await import(
			'@/services/performanceOptimizationService'
		);
		performanceOptimizationService.cleanup();
		await teardownTestDatabase();
	});

	it('the main user has access to both retreats', async () => {
		expect(await authorizationService.hasRetreatAccess(userId, retreatA, ds)).toBe(true);
		expect(await authorizationService.hasRetreatAccess(userId, retreatB, ds)).toBe(true);
	});

	it('hasPermissionInRetreat: table:update in A (admin), not in B (server)', async () => {
		expect(await authorizationService.hasPermissionInRetreat(userId, retreatA, 'table:update')).toBe(true);
		expect(await authorizationService.hasPermissionInRetreat(userId, retreatB, 'table:update')).toBe(false);
		expect(await authorizationService.hasPermissionInRetreat(userId, retreatB, 'table:read')).toBe(true);
	});

	it('a pending invitation grants nothing anywhere', async () => {
		expect(await authorizationService.hasPermission(pendingUserId, 'table:update')).toBe(false);
		expect(await authorizationService.hasPermissionInRetreat(pendingUserId, retreatA, 'table:update')).toBe(false);
	});

	it('superadmin passes in any retreat without memberships', async () => {
		expect(await authorizationService.hasPermissionInRetreat(superadminId, retreatA, 'table:update')).toBe(true);
		expect(await authorizationService.hasPermissionInRetreat(superadminId, retreatB, 'table:update')).toBe(true);
	});

	it('a global role with the permission counts inside a retreat the user can access', async () => {
		expect(await authorizationService.hasPermissionInRetreat(globalUserId, retreatB, 'table:update')).toBe(true);
	});

	it('two active roles in the same retreat count as their union', async () => {
		expect(await authorizationService.hasPermissionInRetreat(dualId, retreatA, 'table:update')).toBe(true);
		expect(await authorizationService.hasPermissionInRetreat(dualId, retreatA, 'table:read')).toBe(true);
	});

	it('revoking the retreat role takes effect immediately (per-retreat cache)', async () => {
		expect(await authorizationService.hasPermissionInRetreat(userId, retreatA, 'table:update')).toBe(true);
		await authorizationService.revokeRetreatRole(userId, retreatA, adminRoleId, ds);
		expect(await authorizationService.hasPermissionInRetreat(userId, retreatA, 'table:update')).toBe(false);
		expect(await authorizationService.hasPermissionInRetreat(userId, retreatB, 'table:read')).toBe(true);
	});
});
