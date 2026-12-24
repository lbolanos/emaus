/**
 * Round 6 (2026-12-24): service teams, responsibilities, the table assignment
 * by photo and the read of one retreat.
 *
 *  - a team read by id had no check at all and carried every member's whole
 *    ficha, health included;
 *  - team and responsibility writes applied the request body as it came:
 *    `retreatId` moved the row to another retreat and `id` + save() rewrote a
 *    row of another retreat;
 *  - the photo assignment took retreat, tables and walkers from the body with
 *    only the union permission in front;
 *  - `GET /retreats/:id` answered the full record to any account.
 *
 * Real routers and authorization on the test database; the session gate and
 * the AI SDK are the only fakes.
 */
import 'express-async-errors';
import express from 'express';
import http from 'http';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { SENSITIVE_HEALTH_FIELDS } from '@repo/types';
import { Retreat } from '@/entities/retreat.entity';
import { ServiceTeam } from '@/entities/serviceTeam.entity';
import { ServiceTeamMember } from '@/entities/serviceTeamMember.entity';
import { Responsability } from '@/entities/responsability.entity';
import { TableMesa } from '@/entities/tableMesa.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { listenForTests } from '../test-utils/testServer';
import { buildRetreatScopeFixture, RetreatScopeFixture } from '../test-utils/retreatScopeFixture';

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
// The photo routes are tested up to the model call, which they must not reach.
jest.mock('ai', () => ({ generateObject: jest.fn(), streamText: jest.fn(), jsonSchema: (x: any) => x, stepCountIs: jest.fn() }));

import serviceTeamRoutes from '../../routes/serviceTeamRoutes';
import responsabilityRoutes from '../../routes/responsabilityRoutes';
import visionAssignmentRoutes from '../../routes/visionAssignmentRoutes';
import retreatRoutes from '../../routes/retreatRoutes';
import userManagementRoutes from '../../routes/userManagementRoutes';

const OUTSIDER_KEYS = ['id', 'firstName', 'lastName', 'nickname', 'cellPhone', 'email'];

describe('round 6: teams, responsibilities, photo assignment and the retreat read', () => {
	let fx: RetreatScopeFixture;
	let server: http.Server;
	const people = { serverB: '', serverB2: '', walkerB: '', serverA: '' };
	const teams = { A: '', B: '' };
	const resps = { A: '', B: '' };
	const tables = { B1: '', B2: '', A1: '' };

	const as = (userId: string) => {
		currentUserId = userId;
		return request(server);
	};
	const repo = (entity: any) => fx.ds.getRepository(entity);
	const seatOf = async (participantId: string, retreatId: string) =>
		(await repo(RetreatParticipant).findOneByOrFail({ participantId, retreatId })).tableId ?? null;

	beforeAll(async () => {
		await setupTestDatabase();
		await clearTestData();
		fx = await buildRetreatScopeFixture();
		people.serverB = await fx.mkParticipant('Sergio', fx.retreats.B, { type: 'server' });
		people.serverB2 = await fx.mkParticipant('Silvia', fx.retreats.B, { type: 'server' });
		people.walkerB = await fx.mkParticipant('Walter', fx.retreats.B);
		people.serverA = await fx.mkParticipant('Sara', fx.retreats.A, { type: 'server' });

		for (const key of ['A', 'B'] as const) {
			teams[key] = (
				await repo(ServiceTeam).save(
					repo(ServiceTeam).create({
						id: randomUUID(),
						name: `Team ${key}`,
						teamType: 'cocina',
						retreatId: fx.retreats[key],
						priority: 0,
						isActive: true,
					}),
				)
			).id;
			resps[key] = (
				await repo(Responsability).save(
					repo(Responsability).create({ id: randomUUID(), name: `Resp ${key}`, retreatId: fx.retreats[key] }),
				)
			).id;
		}
		await repo(ServiceTeamMember).save(
			repo(ServiceTeamMember).create({ id: randomUUID(), serviceTeamId: teams.B, participantId: people.serverB }),
		);
		for (const [key, retreatId] of [
			['B1', fx.retreats.B],
			['B2', fx.retreats.B],
			['A1', fx.retreats.A],
		] as const) {
			tables[key] = (
				await repo(TableMesa).save(repo(TableMesa).create({ id: randomUUID(), name: `Mesa ${key}`, retreatId }))
			).id;
		}

		const app = express();
		app.use(express.json());
		app.use('/api/service-teams', serviceTeamRoutes);
		app.use('/api/responsibilities', responsabilityRoutes);
		app.use('/api/vision-assignment', visionAssignmentRoutes);
		app.use('/api/retreats', retreatRoutes);
		app.use('/api/user-management', userManagementRoutes);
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

	describe('service teams', () => {
		const memberFicha = (body: any) => body.members[0].participant;

		it('a team is not read by id from outside its retreat', async () => {
			expect((await as(fx.users.regular).get(`/api/service-teams/${teams.B}`)).status).toBe(403);
			expect((await as(fx.users.adminA).get(`/api/service-teams/${teams.B}`)).status).toBe(403);
		});

		it('inside the retreat, the members travel without the health regime unless the caller may see it', async () => {
			const asServer = await as(fx.users.serverB).get(`/api/service-teams/${teams.B}`);
			expect(asServer.status).toBe(200);
			expect(memberFicha(asServer.body).firstName).toBe('Sergio');
			for (const field of SENSITIVE_HEALTH_FIELDS) {
				expect(memberFicha(asServer.body)).not.toHaveProperty(field);
			}
			const list = await as(fx.users.serverB).get(`/api/service-teams/retreat/${fx.retreats.B}`);
			expect(JSON.stringify(list.body)).not.toContain('round6-medication-marker');
			expect(JSON.stringify(list.body)).not.toContain('round6-emergency-marker');

			const asAdmin = await as(fx.users.adminB).get(`/api/service-teams/${teams.B}`);
			expect(memberFicha(asAdmin.body).medicationDetails).toBe('round6-medication-marker');
		});

		it('the body cannot move a team, rewrite another team nor name a leader', async () => {
			const res = await as(fx.users.adminB)
				.put(`/api/service-teams/${teams.B}`)
				.send({ id: teams.A, retreatId: fx.retreats.A, leaderId: people.serverA, name: 'Renamed B' });
			expect(res.status).toBe(200);
			const own = await repo(ServiceTeam).findOneByOrFail({ id: teams.B });
			expect(own.name).toBe('Renamed B');
			expect(own.retreatId).toBe(fx.retreats.B);
			expect(own.leaderId ?? null).toBeNull();
			const other = await repo(ServiceTeam).findOneByOrFail({ id: teams.A });
			expect(other.name).toBe('Team A');
			expect(other.retreatId).toBe(fx.retreats.A);
		});

		it('creating with an id in the body makes a new team and leaves the named one alone', async () => {
			const res = await as(fx.users.adminB)
				.post('/api/service-teams')
				.send({ id: teams.A, retreatId: fx.retreats.B, name: 'Brand new', teamType: 'cocina' });
			expect(res.status).toBe(201);
			expect(res.body.id).not.toBe(teams.A);
			expect((await repo(ServiceTeam).findOneByOrFail({ id: teams.A })).retreatId).toBe(fx.retreats.A);
		});

		it('only people of the retreat join or lead its teams', async () => {
			const member = await as(fx.users.adminB)
				.post(`/api/service-teams/${teams.B}/members`)
				.send({ participantId: people.serverA });
			expect(member.status).toBe(403);
			const leader = await as(fx.users.adminB)
				.put(`/api/service-teams/${teams.B}/leader`)
				.send({ participantId: people.serverA });
			expect(leader.status).toBe(403);
			expect(await repo(ServiceTeamMember).countBy({ serviceTeamId: teams.B, participantId: people.serverA })).toBe(0);

			const ok = await as(fx.users.adminB)
				.post(`/api/service-teams/${teams.B}/members`)
				.send({ participantId: people.serverB2 });
			expect(ok.status).toBe(200);
			expect(await repo(ServiceTeamMember).countBy({ serviceTeamId: teams.B, participantId: people.serverB2 })).toBe(1);
		});
	});

	describe('responsibilities', () => {
		it('the body cannot move a responsibility, rewrite another one nor assign a person', async () => {
			const res = await as(fx.users.adminB)
				.put(`/api/responsibilities/${resps.B}`)
				.send({ id: resps.A, retreatId: fx.retreats.A, participantId: people.serverA, name: 'Renamed resp' });
			expect(res.status).toBe(200);
			const own = await repo(Responsability).findOneByOrFail({ id: resps.B });
			expect(own.name).toBe('Renamed resp');
			expect(own.retreatId).toBe(fx.retreats.B);
			expect(own.participantId ?? null).toBeNull();
			const other = await repo(Responsability).findOneByOrFail({ id: resps.A });
			expect(other.name).toBe('Resp A');
			expect(other.retreatId).toBe(fx.retreats.A);
		});

		it('creating with an id in the body makes a new row', async () => {
			const res = await as(fx.users.adminB)
				.post('/api/responsibilities')
				.send({ id: resps.A, retreatId: fx.retreats.B, name: 'New resp' });
			expect(res.status).toBe(201);
			expect(res.body.id).not.toBe(resps.A);
			expect((await repo(Responsability).findOneByOrFail({ id: resps.A })).retreatId).toBe(fx.retreats.A);
		});

		it('a speaker brought from another retreat travels as name and contact, never as the whole ficha', async () => {
			const assigned = await as(fx.users.adminB)
				.post(`/api/responsibilities/${resps.B}/assign`)
				.send({ participantId: people.serverA });
			expect(assigned.status).toBe(200);
			expect(assigned.body.participant.firstName).toBe('Sara');
			expect(Object.keys(assigned.body.participant).every((key) => OUTSIDER_KEYS.includes(key))).toBe(true);

			const list = await as(fx.users.adminB).get(`/api/responsibilities?retreatId=${fx.retreats.B}`);
			const row = list.body.find((r: any) => r.id === resps.B);
			expect(Object.keys(row.participant).every((key) => OUTSIDER_KEYS.includes(key))).toBe(true);
			expect(JSON.stringify(list.body)).not.toContain('round6-medication-marker');

			const byId = await as(fx.users.adminB).get(`/api/responsibilities/${resps.B}`);
			expect(Object.keys(byId.body.participant).every((key) => OUTSIDER_KEYS.includes(key))).toBe(true);
		});

		it('someone of the retreat still travels whole for whoever may see health there (positive control)', async () => {
			const assigned = await as(fx.users.adminB)
				.post(`/api/responsibilities/${resps.B}/assign`)
				.send({ participantId: people.serverB });
			expect(assigned.status).toBe(200);
			expect(assigned.body.participant.medicationDetails).toBe('round6-medication-marker');
			expect(assigned.body.participant.birthDate).toBeDefined();
		});
	});

	describe('table assignment by photo', () => {
		const assignment = (participantId: string, tableId: string) => ({
			participantId,
			tableId,
			idOnRetreat: 1,
			participantName: 'x',
			tableName: 'x',
		});

		it('holding table:update in another retreat does not reach this one', async () => {
			const execute = await as(fx.users.adminA)
				.post('/api/vision-assignment/execute')
				.send({ retreatId: fx.retreats.B, assignments: [assignment(people.walkerB, tables.B1)] });
			expect(execute.status).toBe(403);
			for (const route of ['analyze', 'analyze-table']) {
				const res = await as(fx.users.adminA)
					.post(`/api/vision-assignment/${route}`)
					.send({ retreatId: fx.retreats.B, tableId: tables.B1, imageBase64: 'AAAA', contentType: 'image/png' });
				expect(res.status).toBe(403);
			}
			expect(await seatOf(people.walkerB, fx.retreats.B)).toBeNull();
		});

		it('naming the own retreat does not let the request seat people of another one', async () => {
			const res = await as(fx.users.adminA)
				.post('/api/vision-assignment/execute')
				.send({ retreatId: fx.retreats.A, assignments: [assignment(people.walkerB, tables.B1)] });
			expect(res.status).toBe(200);
			expect(res.body.results[0].success).toBe(false);
			expect(await seatOf(people.walkerB, fx.retreats.B)).toBeNull();
		});

		it('the admin of the retreat still seats its walkers (positive control)', async () => {
			const res = await as(fx.users.adminB)
				.post('/api/vision-assignment/execute')
				.send({ retreatId: fx.retreats.B, assignments: [assignment(people.walkerB, tables.B2)] });
			expect(res.status).toBe(200);
			expect(res.body.results[0].success).toBe(true);
			expect(await seatOf(people.walkerB, fx.retreats.B)).toBe(tables.B2);
		});
	});

	describe('reading one retreat', () => {
		it('an account with no place in it gets name and dates, not the record', async () => {
			const res = await as(fx.users.regular).get(`/api/retreats/${fx.retreats.B}`);
			expect(res.status).toBe(200);
			expect(Object.keys(res.body).sort()).toEqual(['endDate', 'id', 'isPublic', 'parish', 'startDate']);
			const other = await as(fx.users.adminA).get(`/api/retreats/${fx.retreats.B}`);
			expect(Object.keys(other.body).sort()).toEqual(['endDate', 'id', 'isPublic', 'parish', 'startDate']);
		});

		it('when the retreat is public, the same account gets what the public page shows', async () => {
			await repo(Retreat).update(fx.retreats.A, { isPublic: true, paymentInfo: 'pay-here' });
			const res = await as(fx.users.regular).get(`/api/retreats/${fx.retreats.A}`);
			expect(res.status).toBe(200);
			expect(res.body.paymentInfo).toBe('pay-here');
			for (const internal of ['createdBy', 'memoryPhotos', 'aiAssistantRefusals', 'max_walkers', 'serverFeeAmount']) {
				expect(res.body).not.toHaveProperty(internal);
			}
		});

		it('whoever belongs to it still gets the full record (positive control)', async () => {
			const res = await as(fx.users.adminB).get(`/api/retreats/${fx.retreats.B}`);
			expect(res.status).toBe(200);
			expect(res.body).toHaveProperty('memoryPhotos');
			expect(res.body).toHaveProperty('aiAssistantRefusals');
			const superadmin = await as(fx.users.superadmin).get(`/api/retreats/${fx.retreats.B}`);
			expect(superadmin.body).toHaveProperty('memoryPhotos');
		});
	});

	describe('user management', () => {
		it('there is no route to mail a password reset to an arbitrary address', async () => {
			const res = await as(fx.users.regular)
				.post('/api/user-management/password-reset')
				.send({ email: 'victim@example.com', retreatId: fx.retreats.B, resetToken: 'x' });
			expect(res.status).toBe(404);
		});
	});
});
