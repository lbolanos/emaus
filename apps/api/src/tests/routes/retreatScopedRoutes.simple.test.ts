/**
 * Integration: retreat guards cross the required permission with the retreat
 * (fix 2026-12-08, phase S2).
 */
import supertest from 'supertest';
import express from 'express';
import http from 'http';
import { listenForTests } from '../test-utils/testServer';
import { randomUUID } from 'node:crypto';
import { User } from '@/entities/user.entity';
import { Retreat } from '@/entities/retreat.entity';
import { House } from '@/entities/house.entity';
import { Role } from '@/entities/role.entity';
import { Permission } from '@/entities/permission.entity';
import { RolePermission } from '@/entities/rolePermission.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
import { TableMesa } from '@/entities/tableMesa.entity';
import { RetreatBed, BedType, BedUsage } from '@/entities/retreatBed.entity';
import { Participant } from '@/entities/participant.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';

// The session gate is the only fake: the guards and the authorization service
// below it run REAL, against the test database.
let currentUserId: string | null = null;

jest.mock('../../middleware/isAuthenticated', () => ({
	isAuthenticated: (req: any, res: any, next: any) => {
		if (!currentUserId) return res.status(401).json({ message: 'Unauthorized' });
		req.user = { id: currentUserId };
		next();
	},
}));

jest.mock('../../middleware/authentication', () => {
	const actual = jest.requireActual('../../middleware/authentication');
	return {
		...actual,
		isAuthenticated: (req: any, res: any, next: any) => {
			if (!currentUserId) return res.status(401).json({ message: 'Unauthorized' });
			req.user = { id: currentUserId };
			next();
		},
	};
});

import tableMesaRoutes from '../../routes/tableMesaRoutes';
import retreatBedRoutes from '../../routes/retreatBedRoutes';
import serviceTeamRoutes from '../../routes/serviceTeamRoutes';
import shirtTypeRoutes from '../../routes/shirtTypeRoutes';
import retreatRoutes from '../../routes/retreatRoutes';
import participantRoutes from '../../routes/participantRoutes';
import responsabilityRoutes from '../../routes/responsabilityRoutes';
import { ServiceTeam } from '@/entities/serviceTeam.entity';
import { RetreatShirtType } from '@/entities/retreatShirtType.entity';
import { Responsability } from '@/entities/responsability.entity';

// The clone service is the only domain service replaced: these cases check
// WHO may clone from WHERE, not the copy itself.
jest.mock('../../services/retreatCloneService', () => ({
	...jest.requireActual('../../services/retreatCloneService'),
	cloneFromRetreat: jest.fn().mockResolvedValue({ mocked: true }),
}));
import { cloneFromRetreat } from '../../services/retreatCloneService';
import * as participantService from '../../services/participantService';

const getDS = () => (TestDataFactory as any)['testDataSource'];
const ADMIN_PERMS = ['table:list', 'table:read', 'table:update', 'house:read', 'house:update', 'payment:create', 'payment:read', 'participant:read', 'participant:list', 'participant:update', 'participant:delete', 'retreat:read', 'retreat:update', 'shirtType:manage', 'responsability:read', 'responsability:list'];

describe('retreat-scoped routes (S2 integration)', () => {
	const stamp = Date.now();
	const attackerId = `user-${stamp}-x`;
	const adminBId = `user-${stamp}-adminb`;
	const adminCId = `user-${stamp}-adminc`;
	let retreatA = `retreat-${stamp}-a`;
	let retreatB = `retreat-${stamp}-b`;
	let retreatC = `retreat-${stamp}-c`;
	let app: express.Application;
	let listener: http.Server | null = null;
	// One listener for the whole suite, outside the ephemeral port range
	// (test-utils/testServer.ts); the argument stays so the tests read as before.
	const request = (_app?: express.Application) => supertest(listener!);
	let tableB = '';
	let walkerB = '';
	let bedB = '';
	let teamB = '';
	let shirtB = '';

	const mkUser = (id: string) =>
		getDS().getRepository(User).save(
			getDS().getRepository(User).create({
				id,
				email: `${id}@example.com`,
				displayName: 'Scoped Fixture',
				password: 'not-a-real-hash',
				isPending: false,
			}),
		);
	beforeAll(async () => {
		await setupTestDatabase();
		await clearTestData();
		const ds = getDS();

		const house = await ds.getRepository(House).save(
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

		const roleRepo = ds.getRepository(Role);
		const admin = await roleRepo.save(roleRepo.create({ name: `admin-${stamp}`, description: 'a' }));
		const server = await roleRepo.save(roleRepo.create({ name: `regular_server-${stamp}`, description: 's' }));

		const permRepo = ds.getRepository(Permission);
		const perms: Record<string, number> = {};
		for (const [resource, operation] of [
			['table', 'list'], ['table', 'read'], ['table', 'update'],
			['house', 'read'], ['house', 'update'],
			['payment', 'create'], ['payment', 'read'],
			['participant', 'read'], ['participant', 'list'], ['participant', 'update'], ['participant', 'delete'],
			['retreat', 'read'], ['retreat', 'update'],
			['shirtType', 'manage'],
			['responsability', 'read'], ['responsability', 'list'],
		]) {
			const p = await permRepo.save(permRepo.create({ resource, operation }));
			perms[`${resource}:${operation}`] = p.id;
		}
		const rpRepo = ds.getRepository(RolePermission);
		for (const perm of ADMIN_PERMS) {
			await rpRepo.save(rpRepo.create({ roleId: admin.id, permissionId: perms[perm] }));
		}
		for (const perm of ['table:read', 'participant:read', 'participant:list', 'retreat:read']) {
			await rpRepo.save(rpRepo.create({ roleId: server.id, permissionId: perms[perm] }));
		}

		await mkUser(attackerId);
		await mkUser(adminBId);
		await mkUser(adminCId);

		for (const id of [retreatA, retreatB, retreatC]) {
			const created = await ds.getRepository(Retreat).save(
				ds.getRepository(Retreat).create({
					id: randomUUID(),
					parish: `Parish ${id}`,
					startDate: new Date(),
					endDate: new Date(Date.now() + 3 * 86400000),
					houseId: house.id,
					createdBy: adminBId,
				}),
			);
			if (id === retreatA) retreatA = created.id;
			else if (id === retreatB) retreatB = created.id;
			else retreatC = created.id;
		}

		const urRepo = ds.getRepository(UserRetreat);
		// admin (active) in A, regular_server (active) in B: the union is the bug.
		await urRepo.save(urRepo.create({ userId: attackerId, retreatId: retreatA, roleId: admin.id, status: 'active' }));
		await urRepo.save(urRepo.create({ userId: attackerId, retreatId: retreatB, roleId: server.id, status: 'active' }));
		// Control: a plain admin OF retreat B.
		await urRepo.save(urRepo.create({ userId: adminBId, retreatId: retreatB, roleId: admin.id, status: 'active' }));
		// A coordinator with no relation to A or B at all.
		await urRepo.save(urRepo.create({ userId: adminCId, retreatId: retreatC, roleId: admin.id, status: 'active' }));
			const table = await ds.getRepository(TableMesa).save(
			ds.getRepository(TableMesa).create({ id: randomUUID(), name: 'Mesa B1', retreatId: retreatB }),
		);
		tableB = table.id;

		const walker = await ds.getRepository(Participant).save(
			ds.getRepository(Participant).create({
				id: randomUUID(),
				firstName: 'Wanda',
				lastName: 'Walker',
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
				email: `wanda-${stamp}@example.com`,
				occupation: 'Oficio',
				snores: false,
				hasMedication: false,
				hasDietaryRestrictions: false,
				sacraments: [],
				emergencyContact1Name: 'Contacto',
				emergencyContact1Relation: 'Familia',
				emergencyContact1CellPhone: '5587654321',
				type: 'walker',
				retreatId: retreatB,
			}),
		);
		walkerB = walker.id;
		// The participant's retreat-facing type lives in retreat_participants.
		await ds.getRepository(RetreatParticipant).save(
			ds.getRepository(RetreatParticipant).create({
				id: randomUUID(),
				participantId: walker.id,
				retreatId: retreatB,
				roleInRetreat: 'walker',
				type: 'walker',
			}),
		);
		// Second membership (retreat A): one Participant attends several
		// retreats while the ficha keeps a single primary retreatId.
		await ds.getRepository(RetreatParticipant).save(
			ds.getRepository(RetreatParticipant).create({
				id: randomUUID(),
				participantId: walker.id,
				retreatId: retreatA,
				roleInRetreat: 'walker',
				type: 'walker',
			}),
		);

		const bed = await ds.getRepository(RetreatBed).save(
			ds.getRepository(RetreatBed).create({
				id: randomUUID(),
				roomNumber: '101',
				bedNumber: '1',
				type: BedType.NORMAL,
				defaultUsage: BedUsage.CAMINANTE,
				retreatId: retreatB,
			}),
		);
		bedB = bed.id;

		const team = await ds.getRepository(ServiceTeam).save(
			ds.getRepository(ServiceTeam).create({
				id: randomUUID(),
				name: 'Cocina',
				teamType: 'cocina',
				retreatId: retreatB,
			}),
		);
		teamB = team.id;

		const shirt = await ds.getRepository(RetreatShirtType).save(
			ds.getRepository(RetreatShirtType).create({
				id: randomUUID(),
				name: 'Polo',
				retreatId: retreatB,
			}),
		);
		shirtB = shirt.id;

		await ds.getRepository(Responsability).save(
			ds.getRepository(Responsability).create({
				id: randomUUID(),
				name: 'Charla principal',
				retreatId: retreatB,
			}),
		);
		// A responsibility of ANOTHER retreat: must never show up in B's listing.
		await ds.getRepository(Responsability).save(
			ds.getRepository(Responsability).create({
				id: randomUUID(),
				name: 'Charla ajena',
				retreatId: retreatA,
			}),
		);

		app = express();
		app.use(express.json());
		// Same prefixes as routes/index.ts.
		app.use('/api/tables', tableMesaRoutes);
		app.use('/api', retreatBedRoutes);
		app.use('/api/service-teams', serviceTeamRoutes);
		app.use('/api', shirtTypeRoutes);
		app.use('/api/retreats', retreatRoutes);
		app.use('/api/participants', participantRoutes);
		app.use('/api/responsibilities', responsabilityRoutes);
		// Surface handler errors that the real errorHandler would hide, and
		// answer 500 so a failing request fails fast instead of hanging.
		app.use((err: any, req: any, res: any, _next: any) => {
			const frames = String(err?.stack ?? err)
				.split('\n')
				.slice(1, 7)
				.map((f: string) => f.trim())
				.join(' | ');
			console.log(`APP ERROR ${req?.method} ${req?.originalUrl}: ${err?.message ?? err} | ${frames}`);
			res.status(500).json({ message: 'harness handler error' });
		});
		listener = await listenForTests(app);
	});

	afterAll(async () => {
		if (listener) {
			await new Promise((resolve) => listener!.close(resolve));
			listener = null;
		}
		await teardownTestDatabase();
	});
	afterEach(() => {
		currentUserId = null;
	});

	it('admin-in-A / server-in-B gets 403 assigning a walker to a table in B', async () => {
		currentUserId = attackerId;
		const res = await request(app).post(`/api/tables/${tableB}/walkers`).send({ participantId: walkerB });
		expect(res.status).toBe(403);
	});

	it('control: an admin OF B assigns the same walker (200)', async () => {
		currentUserId = adminBId;
		const res = await request(app).post(`/api/tables/${tableB}/walkers`).send({ participantId: walkerB });
		expect(res.status).toBe(200);
	});

	it('bed assign in B also refuses the admin-of-A (documents the S2b target)', async () => {
		currentUserId = attackerId;
		const res = await request(app).put(`/api/retreat-beds/${bedB}/assign`).send({ participantId: walkerB });
		expect(res.status).toBe(403);
	});

	it('bed assign control: an admin OF B assigns the bed (2xx)', async () => {
		currentUserId = adminBId;
		const res = await request(app).put(`/api/retreat-beds/${bedB}/assign`).send({ participantId: walkerB });
		expect([200, 201]).toContain(res.status);
	});

	it('service team update in B refuses the admin-of-A and accepts the admin-of-B (audit H1)', async () => {
		currentUserId = attackerId;
		const denied = await request(app).put(`/api/service-teams/${teamB}`).send({ name: 'X' });
		expect(denied.status).toBe(403);

		currentUserId = adminBId;
		const allowed = await request(app).put(`/api/service-teams/${teamB}`).send({ name: 'Cocina B' });
		expect(allowed.status).toBe(200);
	});

	it('shirt type create in B refuses the admin-of-A and accepts the admin-of-B (audit H4)', async () => {
		currentUserId = attackerId;
		const denied = await request(app).post(`/api/retreats/${retreatB}/shirt-types`).send({ name: 'Sudadera' });
		expect(denied.status).toBe(403);

		currentUserId = adminBId;
		const allowed = await request(app).post(`/api/retreats/${retreatB}/shirt-types`).send({ name: 'Sudadera' });
		expect(allowed.status).toBe(201);
	});

	const parishOf = async () => (await getDS().getRepository(Retreat).findOneByOrFail({ id: retreatB })).parish;
	const firstNameOf = async () =>
		(await getDS().getRepository(Participant).findOneByOrFail({ id: walkerB })).firstName;

	it('retreat update by id refuses the admin-of-A and accepts the admin-of-B (round 2)', async () => {
		currentUserId = attackerId;
		const denied = await request(app).put(`/api/retreats/${retreatB}`).send({ parish: 'Otra' });
		expect(denied.status).toBe(403);
		expect(await parishOf()).not.toBe('Otra');

		currentUserId = adminBId;
		// Flat body, exactly what a client sends: the allowed leg must write
		// a real field (round 2's version sent a {body,params} envelope that
		// zod stripped into a no-op).
		const allowed = await request(app).put(`/api/retreats/${retreatB}`).send({ parish: 'Buen Despacho B' });
		expect(allowed.status).toBe(200);
		expect(await parishOf()).toBe('Buen Despacho B');
	});

	it('communityId in the body is NOT a bypass of the retreat:update check (round 3)', async () => {
		// Round 2 skipped the crossing whenever the body carried communityId,
		// and an unlink (null) skipped the community guard too: any retreat
		// admin could rewrite every field of any other retreat.
		currentUserId = attackerId;
		const smuggled = await request(app)
			.put(`/api/retreats/${retreatB}`)
			.send({ communityId: null, parish: 'Defaced' });
		expect(smuggled.status).toBe(403);
		expect(await parishOf()).toBe('Buen Despacho B');

		const stranger = await request(app).put(`/api/retreats/${retreatB}`).send({ communityId: null });
		expect(stranger.status).toBe(403);
		expect(await parishOf()).toBe('Buen Despacho B');
	});

	it('deletion impact of B refuses a coordinator with no relation to B (audit H7)', async () => {
		// The attacker is NOT used here: as a regular_server of B he holds
		// retreat:read there, which is all this route demands.
		currentUserId = adminCId;
		const res = await request(app).get(`/api/retreats/${retreatB}/deletion-impact`);
		expect(res.status).toBe(403);
	});

	it('deletion impact answers 403, not 404, for an id the caller cannot see (round 3)', async () => {
		// 404-for-missing vs 403-for-existing would tell a caller which ids exist.
		currentUserId = adminCId;
		const res = await request(app).get(`/api/retreats/${randomUUID()}/deletion-impact`);
		expect(res.status).toBe(403);
	});

	it('clone: the source retreat is only read — a regular_server member may clone from it (round 3)', async () => {
		// The attacker is admin of A (target) and a plain regular_server in B
		// (source): the normal "clone from the previous retreat" flow.
		currentUserId = attackerId;
		const res = await request(app)
			.post(`/api/retreats/${retreatA}/clone-from`)
			.send({ sourceRetreatId: retreatB, sections: { tables: true } });
		expect(res.status).toBe(200);
		expect(cloneFromRetreat).toHaveBeenCalledWith(retreatA, retreatB, { tables: true }, attackerId);
	});

	it('clone: a source retreat the caller does not belong to is refused (round 3)', async () => {
		(cloneFromRetreat as jest.Mock).mockClear();
		currentUserId = adminBId;
		const res = await request(app)
			.post(`/api/retreats/${retreatB}/clone-from`)
			.send({ sourceRetreatId: retreatA, sections: { tables: true } });
		expect(res.status).toBe(403);
		expect(cloneFromRetreat).not.toHaveBeenCalled();
	});

	it('participant ficha update refuses the admin-of-A and accepts the admin-of-B (round 2)', async () => {
		currentUserId = attackerId;
		const denied = await request(app).put(`/api/participants/${walkerB}`).send({ firstName: 'Intrusa' });
		expect(denied.status).toBe(403);
		expect(await firstNameOf()).toBe('Wanda');

		currentUserId = adminBId;
		const allowed = await request(app).put(`/api/participants/${walkerB}`).send({ firstName: 'Wanda' });
		expect(allowed.status).toBe(200);
	});

	it('contextRetreatId naming a retreat the participant does NOT attend is dropped (round 3)', async () => {
		// Taken at face value the context let any coordinator edit an arbitrary
		// ficha by naming their own retreat. The walker never attends C.
		currentUserId = adminCId;
		const denied = await request(app)
			.put(`/api/participants/${walkerB}`)
			.send({ firstName: 'Intrusa', contextRetreatId: retreatC });
		expect(denied.status).toBe(403);
		expect(await firstNameOf()).toBe('Wanda');
	});

	it('a coordinator edits a participant of a NON-primary retreat through contextRetreatId (round 3)', async () => {
		// The walker's ficha is primary in B; she also attends A. Round 2
		// pinned the check to the primary retreat and refused A's own admin.
		currentUserId = attackerId;
		const allowed = await request(app)
			.put(`/api/participants/${walkerB}`)
			.send({ firstName: 'Wanda de A', contextRetreatId: retreatA });
		expect(allowed.status).toBe(200);
		expect(await firstNameOf()).toBe('Wanda de A');
	});

	it('soft-cancel is checked against the ficha\'s primary retreat, not every membership (round 3)', async () => {
		// deleteParticipant only cancels in the ficha's primary retreat (B).
		// adminC has no access to B → refused; adminB has participant:delete
		// in B → allowed although she has no role in A, where the walker also
		// has a membership (round 2 demanded the permission in every membership).
		// The service is spied: what this case decides is WHO may cancel, and
		// its module-level repository does not resolve under jest.
		const softCancel = jest
			.spyOn(participantService, 'deleteParticipant')
			.mockResolvedValue(undefined);
		try {
			currentUserId = adminCId;
			const refused = await request(app).delete(`/api/participants/${walkerB}`);
			expect(refused.status).toBe(403);
			expect(softCancel).not.toHaveBeenCalled();

			currentUserId = adminBId;
			const res = await request(app).delete(`/api/participants/${walkerB}`);
			expect(res.status).toBe(204);
			expect(softCancel).toHaveBeenCalledWith(walkerB);
		} finally {
			softCancel.mockRestore();
		}
	});

	it('responsibilities list without retreatId keeps only accessible rows (audit H8)', async () => {
		currentUserId = adminBId;
		const res = await request(app).get('/api/responsibilities');
		expect(res.status).toBe(200);
		const names = (res.body as Array<{ name: string }>).map((r) => r.name);
		expect(names).toContain('Charla principal');
		// Without this exclusion the test stays green even if the filter is
		// reverted: the row of retreat A must not leak into B's listing.
		expect(names).not.toContain('Charla ajena');
	});
});

