/**
 * Round 4 (2026-12-11): reading a participant is crossed against the retreat,
 * and the participant's data-deletion credential never leaves the API in a
 * JSON answer.
 *
 * Real routers and the real authorization service on the test database; the
 * session gate is the only fake.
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
import { Payment } from '@/entities/payment.entity';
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
import paymentRoutes from '../../routes/paymentRoutes';

const getDS = () => (TestDataFactory as any)['testDataSource'];
// Shape of a data-deletion token; fake values, only their absence is asserted.
const WANDA_TOKEN = 'a'.repeat(48);
const ERASMO_TOKEN = 'b'.repeat(48);

describe('participant reads (round 4)', () => {
	const stamp = Date.now();
	const ids = {
		adminA: `user-${stamp}-a`,
		adminB: `user-${stamp}-b`,
		adminC: `user-${stamp}-c`,
		stranger: `user-${stamp}-stranger`,
		superadmin: `user-${stamp}-super`,
	};
	const retreats: Record<'A' | 'B' | 'C', string> = { A: '', B: '', C: '' };
	let wanda = '';
	let erasmo = '';
	let app: express.Application;
	let server: http.Server;

	const as = (userId: string) => {
		currentUserId = userId;
		return request(server);
	};

	const mkUser = (id: string) =>
		getDS()
			.getRepository(Role)
			.query(
				`INSERT INTO users (id, email, displayName, password, createdAt, updatedAt)
				 VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
				[id, `${id}@example.com`, 'Round 4 Fixture', 'not-a-real-hash'],
			);

	const mkParticipant = async (firstName: string, retreatId: string, token: string) => {
		const participant = await getDS()
			.getRepository(Participant)
			.save(
				getDS().getRepository(Participant).create({
					id: randomUUID(),
					firstName,
					lastName: 'Round4',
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
					retreatId,
					dataDeleteToken: token,
				}),
			);
		// The credential must really be stored: the assertion is about the
		// serializer, not about a row that never had it.
		expect(
			(await getDS().getRepository(Participant).findOneByOrFail({ id: participant.id })).dataDeleteToken,
		).toBe(token);
		return participant.id;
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
				name: 'Round 4 House',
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

		const perms: Record<string, number> = {};
		for (const [resource, operation] of [
			['participant', 'read'],
			['participant', 'list'],
			['payment', 'read'],
		]) {
			const permission = await ds
				.getRepository(Permission)
				.save(ds.getRepository(Permission).create({ resource, operation }));
			perms[`${resource}:${operation}`] = permission.id;
		}
		const mkRole = async (name: string) => {
			const role = await ds.getRepository(Role).save(ds.getRepository(Role).create({ name, description: 'r4' }));
			return role.id;
		};
		// The permissions, held as a retreat role or as a global one.
		const adminRoleId = await mkRole(`admin-${stamp}`);
		const readerRoleId = await mkRole(`reader-${stamp}`);
		const superadminRoleId = await mkRole('superadmin');
		for (const roleId of [adminRoleId, readerRoleId, superadminRoleId]) {
			for (const permissionId of Object.values(perms)) {
				await ds
					.getRepository(RolePermission)
					.save(ds.getRepository(RolePermission).create({ roleId, permissionId }));
			}
		}

		for (const id of Object.values(ids)) await mkUser(id);
		const globalRole = (userId: string, roleId: number) =>
			ds.getRepository(UserRole).save(ds.getRepository(UserRole).create({ userId, roleId }));
		const retreatRole = (userId: string, retreatId: string) =>
			ds.getRepository(UserRetreat).save(
				ds.getRepository(UserRetreat).create({ userId, retreatId, roleId: adminRoleId, status: 'active' }),
			);
		await retreatRole(ids.adminA, retreats.A);
		await retreatRole(ids.adminB, retreats.B);
		await retreatRole(ids.adminC, retreats.C);
		// Holds the permissions globally and belongs to no retreat at all.
		await globalRole(ids.stranger, readerRoleId);
		await globalRole(ids.superadmin, superadminRoleId);

		// Wanda's ficha is primary in B and she also attends A.
		wanda = await mkParticipant('Wanda', retreats.B, WANDA_TOKEN);
		await memberOf(wanda, retreats.B);
		await memberOf(wanda, retreats.A);
		// Erasmo is only in B.
		erasmo = await mkParticipant('Erasmo', retreats.B, ERASMO_TOKEN);
		await memberOf(erasmo, retreats.B);

		await ds.getRepository(Payment).save(
			ds.getRepository(Payment).create({
				id: randomUUID(),
				participantId: wanda,
				retreatId: retreats.B,
				amount: 500,
				paymentDate: new Date(),
				paymentMethod: 'cash',
				recordedBy: ids.adminB,
			}),
		);

		app = express();
		app.use(express.json());
		app.use('/api/participants', participantRoutes);
		app.use('/api/payments', paymentRoutes);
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

	describe('reading is crossed against the retreat', () => {
		it('the listing refuses a coordinator of another retreat and a global reader without a retreat', async () => {
			for (const userId of [ids.adminC, ids.stranger]) {
				const res = await as(userId).get('/api/participants').query({ retreatId: retreats.B });
				expect(res.status).toBe(403);
				expect(JSON.stringify(res.body)).not.toContain('Erasmo');
			}
		});

		it('the listing without a retreat answers 400 instead of falling through', async () => {
			expect((await as(ids.adminB).get('/api/participants')).status).toBe(400);
		});

		it('who administers the retreat lists its roster, and only its roster', async () => {
			const own = await as(ids.adminB).get('/api/participants').query({ retreatId: retreats.B });
			expect(own.status).toBe(200);
			expect(own.body.map((row: any) => row.id).sort()).toEqual([erasmo, wanda].sort());

			// A also lists Wanda: she attends it. Erasmo is not A's to see.
			const fromA = await as(ids.adminA).get('/api/participants').query({ retreatId: retreats.A });
			expect(fromA.status).toBe(200);
			expect(fromA.body.map((row: any) => row.id)).toEqual([wanda]);
		});

		it('the ficha is refused to everyone with no relation to the person', async () => {
			for (const userId of [ids.adminA, ids.adminC, ids.stranger]) {
				const res = await as(userId).get(`/api/participants/${erasmo}`);
				expect(res.status).toBe(403);
				// Nothing of the ficha travels with the refusal.
				expect(res.body).toEqual({ message: expect.any(String) });
			}
		});

		it('the global ficha is read from any retreat the person attends', async () => {
			for (const userId of [ids.adminA, ids.adminB]) {
				const res = await as(userId).get(`/api/participants/${wanda}`);
				expect(res.status).toBe(200);
				expect(res.body).toMatchObject({ id: wanda });
			}
		});

		it('naming a retreat the caller cannot open as the context does not open the ficha', async () => {
			const res = await as(ids.adminA).get(`/api/participants/${wanda}`).query({ retreatId: retreats.B });
			expect(res.status).toBe(403);
		});

		it('a superadmin reads any ficha', async () => {
			const res = await as(ids.superadmin).get(`/api/participants/${erasmo}`).query({ retreatId: retreats.B });
			expect(res.status).toBe(200);
		});
	});

	describe('the data-deletion credential never leaves the API', () => {
		const tokens = [WANDA_TOKEN, ERASMO_TOKEN];
		const expectNoCredential = (payload: unknown) => {
			const text = JSON.stringify(payload);
			expect(text).not.toContain('dataDeleteToken');
			for (const token of tokens) expect(text).not.toContain(token);
		};

		it('the stored value is really there, and the serializer drops it', async () => {
			const stored = await getDS().getRepository(Participant).findOneByOrFail({ id: wanda });
			expect(stored.dataDeleteToken).toBe(WANDA_TOKEN);
			const serialized = JSON.parse(JSON.stringify(stored));
			expect(serialized).not.toHaveProperty('dataDeleteToken');
			expect(serialized).toMatchObject({ id: wanda, firstName: 'Wanda' });
		});

		it('not in the listing', async () => {
			const res = await as(ids.adminB).get('/api/participants').query({ retreatId: retreats.B });
			expect(res.status).toBe(200);
			expect(res.body).toHaveLength(2);
			expectNoCredential(res.body);
		});

		it('not in the ficha, with or without payments loaded', async () => {
			for (const query of [{ retreatId: retreats.B }, { retreatId: retreats.B, includePayments: 'true' }]) {
				const res = await as(ids.adminB).get(`/api/participants/${wanda}`).query(query);
				expect(res.status).toBe(200);
				expectNoCredential(res.body);
			}
		});

		it('not in the payment summary, which embeds the whole ficha', async () => {
			const res = await as(ids.adminB).get(`/api/payments/retreat/${retreats.B}/summary`);
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ totalPaid: 500, participantsWithPayments: 1 });
			expectNoCredential(res.body);
		});
	});
});
