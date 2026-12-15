/**
 * Round 5, B3 (2026-12-14): `POST /retreats` only asked for a session. Any
 * self-registered account could create a retreat, mark it public and have it
 * listed on the landing — with its own link or payment details.
 *
 * The route now asks for `retreat:create`, which is what the "new retreat"
 * button asks for in the UI. It has to be that permission and not a neighbour:
 * the first version of this guard also accepted `house:create` and
 * `inventoryItem:create`, and the default `regular` role —the one every
 * self-registered account gets— carries `house:create` since 2026-04-08
 * (GrantHouseCreateToRegular). So every account still went through, and this
 * suite was green: its `regular` fixture had been invented with no permissions
 * instead of being taken from the real schema. A browser run against the dev
 * stack caught it. The fixture below now mirrors what that migration leaves.
 *
 * Real router and authorization service on the test database; the session gate
 * is the only fake.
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
import { UserRetreat } from '@/entities/userRetreat.entity';
import { User } from '@/entities/user.entity';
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

import retreatRoutes from '../../routes/retreatRoutes';

const getDS = () => (TestDataFactory as any)['testDataSource'];

describe('creating a retreat takes retreat:create (round 5, B3)', () => {
	const stamp = Date.now();
	const ids = {
		selfRegistered: `r5b-self-${stamp}`,
		houseOnly: `r5b-house-${stamp}`,
		retreatAdmin: `r5b-admin-${stamp}`,
		logistics: `r5b-logistics-${stamp}`,
		superadmin: `r5b-super-${stamp}`,
	};
	let app: express.Application;
	let server: http.Server;
	let houseId = '';
	let seedRetreatId = '';
	let retreatCountBefore = 0;

	const as = (userId: string | null) => {
		currentUserId = userId;
		return request(server);
	};

	const validBody = () => ({
		parish: `Ronda 5 B ${randomUUID()}`,
		startDate: '2027-03-05',
		endDate: '2027-03-07',
		houseId,
		isPublic: true,
	});

	const mkUser = (id: string) =>
		getDS()
			.getRepository(User)
			.save(
				getDS()
					.getRepository(User)
					.create({ id, email: `${id}@example.com`, displayName: 'Round 5 B', password: 'x' }),
			);

	const retreatCount = async () => getDS().getRepository(Retreat).count();

	beforeAll(async () => {
		await setupTestDatabase();
		await clearTestData();
		const ds = getDS();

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
		houseId = house.id;
		// A retreat that already exists, to give someone a retreat role.
		seedRetreatId = (
			await ds.getRepository(Retreat).save(
				ds.getRepository(Retreat).create({
					id: randomUUID(),
					parish: 'Seed',
					startDate: new Date('2027-01-01'),
					endDate: new Date('2027-01-03'),
					houseId,
				}),
			)
		).id;

		const permissionIds: Record<string, number> = {};
		for (const [resource, operation] of [
			['retreat', 'create'],
			['house', 'create'],
			['inventoryItem', 'create'],
		]) {
			const permission = await ds
				.getRepository(Permission)
				.save(ds.getRepository(Permission).create({ resource, operation }));
			permissionIds[`${resource}:${operation}`] = permission.id;
		}
		const mkRole = async (name: string, granted: string[]) => {
			const role = await ds.getRepository(Role).save(ds.getRepository(Role).create({ name, description: 'r5b' }));
			for (const key of granted) {
				await ds
					.getRepository(RolePermission)
					.save(ds.getRepository(RolePermission).create({ roleId: role.id, permissionId: permissionIds[key] }));
			}
			return role.id;
		};
		// What a self-registered account really gets: `regular`, with the
		// `house:create` that GrantHouseCreateToRegular (2026-04-08) left in it.
		const regularRoleId = await mkRole(`regular-${stamp}`, ['house:create']);
		const inventoryOnlyRoleId = await mkRole(`inventory-only-${stamp}`, ['inventoryItem:create']);
		const retreatCreatorRoleId = await mkRole(`retreat-creator-${stamp}`, ['retreat:create']);
		// A global role that carries it, the way logistics and treasurer do.
		const logisticsRoleId = await mkRole(`logistics-${stamp}`, ['retreat:create']);
		const superadminRoleId = await mkRole(`superadmin-${stamp}`, ['retreat:create', 'house:create']);

		for (const id of Object.values(ids)) await mkUser(id);
		const globalRole = (userId: string, roleId: number) =>
			ds.getRepository(UserRole).save(ds.getRepository(UserRole).create({ userId, roleId }));
		await globalRole(ids.selfRegistered, regularRoleId);
		await globalRole(ids.houseOnly, regularRoleId);
		await globalRole(ids.houseOnly, inventoryOnlyRoleId);
		await globalRole(ids.logistics, logisticsRoleId);
		await globalRole(ids.superadmin, superadminRoleId);
		// Holds retreat:create through a role in a retreat, which is how real
		// coordinators get it.
		await ds.getRepository(UserRetreat).save(
			ds.getRepository(UserRetreat).create({
				userId: ids.retreatAdmin,
				retreatId: seedRetreatId,
				roleId: retreatCreatorRoleId,
				status: 'active',
			}),
		);

		app = express();
		app.use(express.json());
		app.use('/api/retreats', retreatRoutes);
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

	it('refuses a self-registered account, whose regular role carries house:create', async () => {
		retreatCountBefore = await retreatCount();
		const res = await as(ids.selfRegistered).post('/api/retreats').send(validBody());

		expect(res.status).toBe(403);
		expect(res.body).toEqual({ message: expect.any(String) });
		expect(await retreatCount()).toBe(retreatCountBefore);
	});

	it('refuses an account that only creates houses or inventory', async () => {
		const res = await as(ids.houseOnly).post('/api/retreats').send(validBody());

		expect(res.status).toBe(403);
		expect(await retreatCount()).toBe(retreatCountBefore);
	});

	it('refuses a signed-out caller before looking at permissions', async () => {
		const res = await as(null).post('/api/retreats').send(validBody());

		expect(res.status).toBe(401);
	});

	it('lets a coordinator create one: retreat:create held through a retreat role', async () => {
		const res = await as(ids.retreatAdmin).post('/api/retreats').send(validBody());

		expect(res.status).toBe(201);
		expect(res.body).toMatchObject({ houseId, isPublic: true, createdBy: ids.retreatAdmin });
		expect(await retreatCount()).toBe(retreatCountBefore + 1);
	});

	it('lets through a global role that carries retreat:create', async () => {
		const res = await as(ids.logistics).post('/api/retreats').send(validBody());

		expect(res.status).toBe(201);
		expect(await retreatCount()).toBe(retreatCountBefore + 2);
	});

	it('lets a superadmin through', async () => {
		const res = await as(ids.superadmin).post('/api/retreats').send(validBody());

		expect(res.status).toBe(201);
		expect(await retreatCount()).toBe(retreatCountBefore + 3);
	});

	it('still reports what was wrong with the body, so nobody had to relax the validation', async () => {
		const res = await as(ids.superadmin).post('/api/retreats').send({ parish: 'incomplete' });

		expect(res.status).toBe(400);
	});
});
