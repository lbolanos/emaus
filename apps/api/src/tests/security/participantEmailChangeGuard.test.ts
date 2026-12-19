/**
 * Round 5 D (2026-12-19): correcting a participant's email is crossed against
 * the retreats the person attends.
 *
 * `participant:identity:update` used to be checked as a union: holding it in
 * one retreat was enough to change the email of ANY ficha by id. The email is
 * global identity — the change can link the ficha to the account that owns
 * the new address — so the permission now has to hold in a retreat the person
 * attends.
 *
 * Real router, real authorization service and the real email-change service on
 * the test database; the session gate is the only fake.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { House } from '@/entities/house.entity';
import { Retreat } from '@/entities/retreat.entity';
import { Role } from '@/entities/role.entity';
import { Permission } from '@/entities/permission.entity';
import { RolePermission } from '@/entities/rolePermission.entity';
import { UserRole } from '@/entities/userRole.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { Participant } from '@/entities/participant.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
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

import participantRoutes from '../../routes/participantRoutes';

const getDS = () => (TestDataFactory as any)['testDataSource'];

describe('participant email correction is crossed against the retreat (round 5 D)', () => {
	const stamp = Date.now();
	const ids = {
		adminB: `user-${stamp}-b`,
		adminC: `user-${stamp}-c`,
		// Admin of A and plain server of B: the union said "holds the permission".
		adminAServerB: `user-${stamp}-ab`,
		superadmin: `user-${stamp}-super`,
	};
	const retreats: Record<'A' | 'B' | 'C', string> = { A: '', B: '', C: '' };
	let wanda = '';
	let erasmo = '';
	let orphan = '';
	let server: http.Server;

	const as = (userId: string) => {
		currentUserId = userId;
		return request(server);
	};

	const emailOf = async (participantId: string) =>
		(await getDS().getRepository(Participant).findOneByOrFail({ id: participantId })).email;

	const mkUser = (id: string) =>
		getDS()
			.getRepository(Role)
			.query(
				`INSERT INTO users (id, email, displayName, password, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
				[id, `${id}@example.com`, 'Round 5 D Fixture', 'not-a-real-hash'],
			);

	const mkParticipant = async (firstName: string, retreatId: string | null) => {
		const participant = await getDS()
			.getRepository(Participant)
			.save(
				getDS().getRepository(Participant).create({
					id: randomUUID(),
					firstName,
					lastName: 'Round5D',
					birthDate: new Date('1990-05-10'),
					maritalStatus: 'single',
					street: 'Calle 1',
					houseNumber: '1',
					postalCode: '00000',
					neighborhood: 'Colonia',
					city: 'Ciudad',
					state: 'Estado',
					country: 'México',
					cellPhone: '5512345678',
					email: `${firstName.toLowerCase()}-${stamp}@example.com`,
					occupation: 'Oficio',
					snores: false,
					hasMedication: false,
					hasDietaryRestrictions: false,
					sacraments: [],
					emergencyContact1Name: 'Contacto',
					emergencyContact1Relation: 'Familia',
					emergencyContact1CellPhone: '5587654321',
					type: 'walker',
					retreatId: retreatId as any,
				}),
			);
		return participant.id as string;
	};

	const memberOf = async (participantId: string, retreatId: string) =>
		getDS()
			.getRepository(RetreatParticipant)
			.save(
				getDS().getRepository(RetreatParticipant).create({
					id: randomUUID(),
					participantId,
					retreatId,
					roleInRetreat: 'walker',
					type: 'walker',
				}),
			);

	beforeAll(async () => {
		await setupTestDatabase();
		await clearTestData();
		const ds = getDS();

		const house = await ds.getRepository(House).save(
			ds.getRepository(House).create({
				id: `house-${stamp}`,
				name: 'Round 5 D House',
				address1: '1 Test Street',
				city: 'Test City',
				state: 'Test State',
				zipCode: '00000',
				country: 'Test Country',
				capacity: 10,
			}),
		);
		for (const key of ['A', 'B', 'C'] as const) {
			const created = await ds.getRepository(Retreat).save(
				ds.getRepository(Retreat).create({
					id: randomUUID(),
					parish: `Parish ${key}`,
					startDate: new Date(),
					endDate: new Date(Date.now() + 3 * 86_400_000),
					houseId: house.id,
				}),
			);
			retreats[key] = created.id;
		}

		const mkPermission = async (resource: string, operation: string) =>
			(await ds.getRepository(Permission).save(ds.getRepository(Permission).create({ resource, operation })))
				.id as number;
		const readId = await mkPermission('participant', 'read');
		const identityId = await mkPermission('participant', 'identity:update');

		const mkRole = async (name: string, permissionIds: number[]) => {
			const role = await ds.getRepository(Role).save(ds.getRepository(Role).create({ name, description: 'r5d' }));
			for (const permissionId of permissionIds) {
				await ds
					.getRepository(RolePermission)
					.save(ds.getRepository(RolePermission).create({ roleId: role.id, permissionId }));
			}
			return role.id as number;
		};
		// The retreat admin corrects emails; the regular server only reads.
		const adminRoleId = await mkRole(`admin-${stamp}`, [readId, identityId]);
		const serverRoleId = await mkRole(`regular_server-${stamp}`, [readId]);
		const superadminRoleId = await mkRole('superadmin', [readId, identityId]);

		for (const id of Object.values(ids)) await mkUser(id);
		const retreatRole = (userId: string, retreatId: string, roleId: number) =>
			ds.getRepository(UserRetreat).save(
				ds.getRepository(UserRetreat).create({ userId, retreatId, roleId, status: 'active' }),
			);
		await retreatRole(ids.adminB, retreats.B, adminRoleId);
		await retreatRole(ids.adminC, retreats.C, adminRoleId);
		await retreatRole(ids.adminAServerB, retreats.A, adminRoleId);
		await retreatRole(ids.adminAServerB, retreats.B, serverRoleId);
		await ds
			.getRepository(UserRole)
			.save(ds.getRepository(UserRole).create({ userId: ids.superadmin, roleId: superadminRoleId }));

		// Wanda's ficha is primary in B and she also attends A. Erasmo is only in B.
		wanda = await mkParticipant('Wanda', retreats.B);
		await memberOf(wanda, retreats.B);
		await memberOf(wanda, retreats.A);
		erasmo = await mkParticipant('Erasmo', retreats.B);
		await memberOf(erasmo, retreats.B);
		// A ficha of no retreat at all.
		orphan = await mkParticipant('Orfeo', null);

		const app = express();
		app.use(express.json());
		app.use('/api/participants', participantRoutes);
		app.use((err: any, req: any, res: any, _next: any) => {
			console.log(`APP ERROR ${req?.method} ${req?.originalUrl}: ${err?.message ?? err}`);
			res.status(err?.status ?? 500).json({ message: 'harness handler error' });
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

	const patchEmail = (userId: string, participantId: string, body: Record<string, unknown>) =>
		as(userId).patch(`/api/participants/${participantId}/email`).send(body);

	it('an admin of another retreat cannot change the email, and the ficha keeps its address', async () => {
		const before = await emailOf(erasmo);
		const res = await patchEmail(ids.adminC, erasmo, { email: `taken-${stamp}@example.com` });
		expect(res.status).toBe(403);
		expect(await emailOf(erasmo)).toBe(before);
	});

	it('holding the permission in ANOTHER retreat is not enough where the caller is a plain server', async () => {
		const before = await emailOf(erasmo);
		const res = await patchEmail(ids.adminAServerB, erasmo, { email: `union-${stamp}@example.com` });
		expect(res.status).toBe(403);
		expect(await emailOf(erasmo)).toBe(before);
	});

	it('naming a context retreat the caller cannot open does not open the ficha', async () => {
		// The admin of B may correct Wanda; not while claiming to do it from C.
		const before = await emailOf(wanda);
		const res = await patchEmail(ids.adminB, wanda, {
			email: `context-${stamp}@example.com`,
			contextRetreatId: retreats.C,
		});
		expect(res.status).toBe(403);
		expect(await emailOf(wanda)).toBe(before);
	});

	it('a ficha of no retreat is refused to a retreat admin', async () => {
		const before = await emailOf(orphan);
		const res = await patchEmail(ids.adminB, orphan, { email: `orphan-${stamp}@example.com` });
		expect(res.status).toBe(403);
		expect(await emailOf(orphan)).toBe(before);
	});

	it('an unknown ficha answers 404', async () => {
		const res = await patchEmail(ids.adminB, randomUUID(), { email: `nobody-${stamp}@example.com` });
		expect(res.status).toBe(404);
	});

	it('the admin of the retreat the person attends corrects the email', async () => {
		const next = `erasmo-fixed-${stamp}@example.com`;
		const res = await patchEmail(ids.adminB, erasmo, { email: next, contextRetreatId: retreats.B });
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ changed: true, participant: { id: erasmo, email: next } });
		expect(await emailOf(erasmo)).toBe(next);
	});

	it('the permission may hold in any retreat the person attends, not only the first one checked', async () => {
		// Wanda is primary in B (where this caller only reads) and attends A
		// (where the caller is admin).
		const next = `wanda-fixed-${stamp}@example.com`;
		const res = await patchEmail(ids.adminAServerB, wanda, { email: next });
		expect(res.status).toBe(200);
		expect(await emailOf(wanda)).toBe(next);
	});

	it('a superadmin corrects any ficha, also one of no retreat', async () => {
		const next = `orphan-fixed-${stamp}@example.com`;
		const res = await patchEmail(ids.superadmin, orphan, { email: next });
		expect(res.status).toBe(200);
		expect(await emailOf(orphan)).toBe(next);
	});
});
