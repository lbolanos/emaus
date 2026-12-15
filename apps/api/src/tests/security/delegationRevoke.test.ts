/**
 * Round 5 (low): `DELETE /permission-inheritance/delegation/:id` revoked any
 * delegation to anyone with a session — the id was all it took. The module is
 * inert today (no guard reads delegations), so this closes a door nobody has
 * walked through. Now only who granted the delegation, who received it, or a
 * system administrator may revoke it, and the answer does not tell a stranger
 * whether the delegation exists.
 *
 * Real router, controller, authorization service and database; the session is
 * placed by hand.
 */
import express from 'express';
import http from 'http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { House } from '@/entities/house.entity';
import { Retreat } from '@/entities/retreat.entity';
import { Role } from '@/entities/role.entity';
import { Permission } from '@/entities/permission.entity';
import { RolePermission } from '@/entities/rolePermission.entity';
import { UserRole } from '@/entities/userRole.entity';
import { User } from '@/entities/user.entity';
import { setupTestDatabase, teardownTestDatabase } from '../test-setup';
import { listenForTests } from '../test-utils/testServer';
import { TestDataFactory } from '../test-utils/testDataFactory';

let currentUserId: string | null = null;

const sessionGate = (req: any, res: any, next: any) => {
	if (!currentUserId) return res.status(401).json({ message: 'Unauthorized' });
	req.user = { id: currentUserId };
	next();
};
jest.mock('../../middleware/authentication', () => ({
	...jest.requireActual('../../middleware/authentication'),
	isAuthenticated: sessionGate,
}));

import permissionInheritanceRoutes from '../../routes/permissionInheritanceRoutes';

const getDS = () => (TestDataFactory as any)['testDataSource'];

describe('revoking a permission delegation takes a say in it (round 5)', () => {
	const stamp = Date.now();
	const ids = {
		stranger: `r5b-stranger-${stamp}`,
		grantor: `r5b-grantor-${stamp}`,
		grantee: `r5b-grantee-${stamp}`,
		admin: `r5b-sysadmin-${stamp}`,
	};
	let app: express.Application;
	let server: http.Server;
	let retreatId = '';

	const as = (userId: string) => {
		currentUserId = userId;
		return request(server);
	};

	const addDelegation = async (from: string, to: string) => {
		const id = randomUUID();
		await getDS().query(
			`INSERT INTO permission_delegations
				(id, from_user_id, to_user_id, retreat_id, permissions, expires_at, status)
			 VALUES (?, ?, ?, ?, ?, datetime('now', '+1 day'), 'active')`,
			[id, from, to, retreatId, JSON.stringify(['participant:list'])],
		);
		return id;
	};

	const statusOf = async (id: string) => {
		const rows = await getDS().query(
			`SELECT status, revoked_by AS revokedBy FROM permission_delegations WHERE id = ?`,
			[id],
		);
		return rows[0] ?? null;
	};

	beforeAll(async () => {
		await setupTestDatabase();
		const ds = getDS();

		// The table is a migration's raw SQL, not an entity: the test database
		// is synchronized from entities and does not have it. Same DDL as the
		// migration that created it.
		await ds.query(`
			CREATE TABLE IF NOT EXISTS "permission_delegations" (
				"id" VARCHAR(36) PRIMARY KEY NOT NULL,
				"from_user_id" VARCHAR(36) NOT NULL,
				"to_user_id" VARCHAR(36) NOT NULL,
				"retreat_id" VARCHAR(36) NOT NULL,
				"permissions" TEXT NOT NULL,
				"expires_at" DATETIME NOT NULL,
				"created_at" DATETIME NOT NULL DEFAULT (datetime('now')),
				"revoked_at" DATETIME,
				"revoked_by" VARCHAR(36),
				"status" VARCHAR(50) NOT NULL DEFAULT 'active',
				FOREIGN KEY ("from_user_id") REFERENCES "users"("id") ON DELETE CASCADE,
				FOREIGN KEY ("to_user_id") REFERENCES "users"("id") ON DELETE CASCADE,
				FOREIGN KEY ("retreat_id") REFERENCES "retreat"("id") ON DELETE CASCADE,
				FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE SET NULL
			)
		`);

		const house = await ds.getRepository(House).save(
			ds.getRepository(House).create({
				id: randomUUID(),
				name: 'Round 5 B House',
				address1: '1 Test Street',
				city: 'Test City',
				state: 'Test State',
				zipCode: '00000',
				country: 'Test Country',
				capacity: 10,
			}),
		);
		retreatId = (
			await ds.getRepository(Retreat).save(
				ds.getRepository(Retreat).create({
					id: randomUUID(),
					parish: 'Round 5 B',
					startDate: new Date('2027-01-01'),
					endDate: new Date('2027-01-03'),
					houseId: house.id,
				}),
			)
		).id;

		const permission = await ds
			.getRepository(Permission)
			.save(ds.getRepository(Permission).create({ resource: 'system', operation: 'admin' }));
		const mkRole = async (name: string, granted: number[]) => {
			const role = await ds.getRepository(Role).save(ds.getRepository(Role).create({ name, description: 'r5b' }));
			for (const permissionId of granted) {
				await ds
					.getRepository(RolePermission)
					.save(ds.getRepository(RolePermission).create({ roleId: role.id, permissionId }));
			}
			return role.id;
		};
		// What a self-registered account gets: no permissions at all.
		const regularRoleId = await mkRole(`r5b-regular-${stamp}`, []);
		const systemAdminRoleId = await mkRole(`r5b-sysadmin-${stamp}`, [permission.id]);

		for (const [name, id] of Object.entries(ids)) {
			await ds.getRepository(User).save(
				ds.getRepository(User).create({
					id,
					email: `${id}@example.com`,
					displayName: name,
					password: 'x',
				}),
			);
			const roleId = name === 'admin' ? systemAdminRoleId : regularRoleId;
			await ds.getRepository(UserRole).save(ds.getRepository(UserRole).create({ userId: id, roleId }));
		}

		app = express();
		app.use(express.json());
		app.use('/permission-inheritance', permissionInheritanceRoutes);
		server = await listenForTests(app);
	});

	afterAll(async () => {
		await new Promise((resolve) => server.close(resolve));
		await teardownTestDatabase();
	});

	it('who has nothing to do with the delegation cannot revoke it', async () => {
		const id = await addDelegation(ids.grantor, ids.grantee);

		const res = await as(ids.stranger).delete(`/permission-inheritance/delegation/${id}`);

		expect(res.status).toBe(404);
		expect(await statusOf(id)).toMatchObject({ status: 'active', revokedBy: null });
	});

	it('and does not learn whether it exists', async () => {
		const missing = await as(ids.stranger).delete(`/permission-inheritance/delegation/${randomUUID()}`);
		const theirs = await as(ids.stranger).delete(
			`/permission-inheritance/delegation/${await addDelegation(ids.grantor, ids.grantee)}`,
		);

		expect(missing.status).toBe(theirs.status);
		expect(missing.body).toEqual(theirs.body);
	});

	it.each([
		['who granted it', 'grantor'],
		['who received it', 'grantee'],
		['a system administrator', 'admin'],
	])('%s can revoke it', async (_name, who) => {
		const id = await addDelegation(ids.grantor, ids.grantee);

		const res = await as(ids[who]).delete(`/permission-inheritance/delegation/${id}`);

		expect(res.status).toBe(200);
		expect(res.body.message).toBe('Delegation revoked successfully');
		expect(await statusOf(id)).toMatchObject({ status: 'revoked', revokedBy: ids[who] });
	});

	it('without a session, nothing', async () => {
		currentUserId = null;

		const res = await request(server).delete(`/permission-inheritance/delegation/${randomUUID()}`);

		expect(res.status).toBe(401);
	});
});
