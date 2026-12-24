/**
 * Round 6 (2026-12-24): tags and the copies of message templates are crossed
 * against the retreat they touch.
 *
 * Both modules had been left out of the retreat-scope audits as "global". Tags
 * belong to one retreat, and copying a global template WRITES in a retreat: it
 * replaces the text of the template the retreat already has for that type. The
 * route only asked for `globalMessageTemplate:read`, which the default role of
 * every account holds.
 *
 * Real routers, real authorization service, test database; the session gate is
 * the only fake.
 */
import 'express-async-errors';
import express from 'express';
import { readFileSync } from 'fs';
import path from 'path';
import http from 'http';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Tag } from '@/entities/tag.entity';
import { ParticipantTag } from '@/entities/participantTag.entity';
import { MessageTemplate } from '@/entities/messageTemplate.entity';
import { GlobalMessageTemplate } from '@/entities/globalMessageTemplate.entity';
import { Community } from '@/entities/community.entity';
import { CommunityAdmin } from '@/entities/communityAdmin.entity';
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

import tagRoutes from '../../routes/tagRoutes';
import globalMessageTemplateRoutes from '../../routes/globalMessageTemplateRoutes';
import messageTemplateRoutes from '../../routes/messageTemplateRoutes';
import { withoutRowIdentity } from '../../services/messageTemplateService';

describe('round 6: tags and template copies are scoped to the retreat', () => {
	let fx: RetreatScopeFixture;
	let server: http.Server;
	let walkerOfB = '';
	let walkerOfA = '';
	let globalTemplateId = '';
	let templateOfB = '';

	const as = (userId: string) => {
		currentUserId = userId;
		return request(server);
	};
	const repo = (entity: any) => fx.ds.getRepository(entity);
	const mkTag = async (retreatId: string, name: string) =>
		(await repo(Tag).save(repo(Tag).create({ id: randomUUID(), name, retreatId }))).id as string;
	const tagRow = (id: string) => repo(Tag).findOneBy({ id });

	beforeAll(async () => {
		await setupTestDatabase();
		await clearTestData();
		fx = await buildRetreatScopeFixture();
		walkerOfB = await fx.mkParticipant('Berta', fx.retreats.B);
		walkerOfA = await fx.mkParticipant('Abel', fx.retreats.A);

		globalTemplateId = (
			await repo(GlobalMessageTemplate).save(
				repo(GlobalMessageTemplate).create({
					id: randomUUID(),
					name: `Global welcome ${fx.stamp}`,
					type: 'WALKER_WELCOME',
					message: 'GLOBAL TEXT',
					isActive: true,
				}),
			)
		).id;
		templateOfB = (
			await repo(MessageTemplate).save(
				repo(MessageTemplate).create({
					id: randomUUID(),
					name: 'Welcome of B',
					type: 'WALKER_WELCOME',
					scope: 'retreat',
					message: 'TEXT WRITTEN BY RETREAT B',
					retreatId: fx.retreats.B,
				}),
			)
		).id;

		const app = express();
		app.use(express.json());
		app.use('/api/tags', tagRoutes);
		app.use('/api/global-message-templates', globalMessageTemplateRoutes);
		app.use('/api/message-templates', messageTemplateRoutes);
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

	describe('copying a global template into a retreat', () => {
		const copy = (userId: string, retreatId: string) =>
			as(userId).post(`/api/global-message-templates/${globalTemplateId}/copy-to-retreat`).send({ retreatId });
		const textOfB = async () => (await repo(MessageTemplate).findOneByOrFail({ id: templateOfB })).message;

		it('an account with only the default role cannot overwrite the template of a retreat', async () => {
			const res = await copy(fx.users.regular, fx.retreats.B);
			expect(res.status).toBe(403);
			expect(await textOfB()).toBe('TEXT WRITTEN BY RETREAT B');
		});

		it('the admin of ANOTHER retreat cannot either', async () => {
			const res = await copy(fx.users.adminA, fx.retreats.B);
			expect(res.status).toBe(403);
			expect(await textOfB()).toBe('TEXT WRITTEN BY RETREAT B');
		});

		it('a plain server of the retreat (inside it, without template permissions) cannot either', async () => {
			const res = await copy(fx.users.serverB, fx.retreats.B);
			expect(res.status).toBe(403);
			expect(await textOfB()).toBe('TEXT WRITTEN BY RETREAT B');
		});

		it('without a retreatId the request is rejected', async () => {
			const res = await as(fx.users.adminB)
				.post(`/api/global-message-templates/${globalTemplateId}/copy-to-retreat`)
				.send({});
			expect(res.status).toBe(400);
		});

		it('the admin of the retreat still imports it (positive control)', async () => {
			const res = await copy(fx.users.adminB, fx.retreats.B);
			expect(res.status).toBe(200);
			expect(await textOfB()).toBe('GLOBAL TEXT');
		});
	});

	describe('copying a template of a retreat into a community', () => {
		let communityId = '';
		const copyToCommunity = (userId: string) =>
			as(userId)
				.post(`/api/global-message-templates/retreat-templates/${templateOfB}/copy-to-community`)
				.send({ communityId });
		const copies = () => repo(MessageTemplate).countBy({ communityId, scope: 'community' });

		beforeAll(async () => {
			communityId = (
				await repo(Community).save(
					repo(Community).create({
						id: randomUUID(),
						name: `Community ${fx.stamp}`,
						address1: 'Calle 1',
						city: 'Ciudad',
						state: 'Estado',
						zipCode: '00000',
						country: 'México',
					}),
				)
			).id;
			// adminA administers the community; it has no place in retreat B.
			for (const userId of [fx.users.adminA, fx.users.adminB]) {
				await repo(CommunityAdmin).save(
					repo(CommunityAdmin).create({
						id: randomUUID(),
						communityId,
						userId,
						role: 'admin',
						status: 'active',
						invitedAt: new Date(),
					}),
				);
			}
		});

		it('administering the target community does not open the template of a retreat', async () => {
			const res = await copyToCommunity(fx.users.adminA);
			expect(res.status).toBe(403);
			expect(await copies()).toBe(0);
		});

		it('whoever can read templates in the source retreat still copies it (positive control)', async () => {
			const res = await copyToCommunity(fx.users.adminB);
			expect(res.status).toBe(200);
			expect(await copies()).toBe(1);
		});
	});

	describe('creating and editing a retreat template', () => {
		// The insert itself cannot run under jest (the repository of this service is
		// bound before the test database exists), so the rule is pinned where it
		// lives: what reaches the repository never carries the row's identity.
		it('the body loses id and timestamps before it reaches the repository', () => {
			const body = {
				id: templateOfB,
				createdAt: 'x',
				updatedAt: 'y',
				name: 'Injected by A',
				type: 'WALKER_WELCOME',
				scope: 'retreat',
				message: 'TEXT FROM A',
				retreatId: fx.retreats.A,
			};
			expect(withoutRowIdentity(body)).toEqual({
				name: 'Injected by A',
				type: 'WALKER_WELCOME',
				scope: 'retreat',
				message: 'TEXT FROM A',
				retreatId: fx.retreats.A,
			});
			expect(withoutRowIdentity(undefined as any)).toEqual({});
		});

		it('create and update of the service go through it', () => {
			const source = readFileSync(
				path.join(__dirname, '..', '..', 'services', 'messageTemplateService.ts'),
				'utf8',
			);
			expect(source).toContain('this.messageTemplateRepository.create(withoutRowIdentity(data))');
			expect(source).toContain('this.messageTemplateRepository.update(id, withoutRowIdentity(data))');
		});
	});

	describe('tags', () => {
		let tagOfB = '';
		beforeAll(async () => {
			tagOfB = await mkTag(fx.retreats.B, 'tag-of-B');
			await repo(ParticipantTag).save(
				repo(ParticipantTag).create({ id: randomUUID(), participantId: walkerOfB, tagId: tagOfB }),
			);
		});

		it('an account with no retreat sees no tags, with or without naming the retreat', async () => {
			const all = await as(fx.users.regular).get('/api/tags');
			expect(all.status).toBe(200);
			expect(all.body).toEqual([]);
			expect((await as(fx.users.regular).get(`/api/tags?retreatId=${fx.retreats.B}`)).status).toBe(403);
			expect((await as(fx.users.regular).get(`/api/tags/${tagOfB}`)).status).toBe(403);
			const ofPerson = await as(fx.users.regular).get(`/api/tags/participant/${walkerOfB}`);
			expect(ofPerson.status).toBe(200);
			expect(ofPerson.body).toEqual([]);
		});

		it('the admin of another retreat cannot list, create, rename, assign or delete in this one', async () => {
			expect((await as(fx.users.adminA).get(`/api/tags?retreatId=${fx.retreats.B}`)).status).toBe(403);
			expect((await as(fx.users.adminA).get('/api/tags')).body.map((t: any) => t.id)).not.toContain(tagOfB);

			const created = await as(fx.users.adminA).post('/api/tags').send({ retreatId: fx.retreats.B, name: 'injected' });
			expect(created.status).toBe(403);
			expect(await repo(Tag).countBy({ retreatId: fx.retreats.B, name: 'injected' })).toBe(0);

			const renamed = await as(fx.users.adminA)
				.put(`/api/tags/${tagOfB}`)
				.send({ retreatId: fx.retreats.B, name: 'renamed-by-A' });
			expect(renamed.status).toBe(403);
			expect((await tagRow(tagOfB))?.name).toBe('tag-of-B');

			const tagOfA = await mkTag(fx.retreats.A, 'tag-of-A');
			// Own tag, somebody else's person: a tag of A does not go on a walker of B.
			expect((await as(fx.users.adminA).post(`/api/tags/participant/${walkerOfB}/${tagOfA}`)).status).toBe(403);
			// Somebody else's tag.
			expect((await as(fx.users.adminA).post(`/api/tags/participant/${walkerOfA}/${tagOfB}`)).status).toBe(403);
			expect((await as(fx.users.adminA).delete(`/api/tags/participant/${walkerOfB}/${tagOfB}`)).status).toBe(403);

			expect((await as(fx.users.adminA).delete(`/api/tags/${tagOfB}?retreatId=${fx.retreats.B}`)).status).toBe(403);
			expect(await tagRow(tagOfB)).not.toBeNull();
			expect(await repo(ParticipantTag).countBy({ tagId: tagOfB })).toBe(1);
		});

		it('a plain server of the retreat reads its tags but does not write them', async () => {
			const list = await as(fx.users.serverB).get(`/api/tags?retreatId=${fx.retreats.B}`);
			expect(list.status).toBe(200);
			expect(list.body.map((t: any) => t.id)).toContain(tagOfB);
			const res = await as(fx.users.serverB).post('/api/tags').send({ retreatId: fx.retreats.B, name: 'by-server' });
			expect(res.status).toBe(403);
		});

		it('the body cannot move a tag to another retreat nor rewrite another tag by id', async () => {
			const victim = await mkTag(fx.retreats.A, 'victim-of-A');
			const res = await as(fx.users.adminB)
				.put(`/api/tags/${tagOfB}`)
				.send({ id: victim, retreatId: fx.retreats.A, name: 'still-of-B' });
			expect(res.status).toBe(200);
			const own = await tagRow(tagOfB);
			expect(own?.name).toBe('still-of-B');
			expect(own?.retreatId).toBe(fx.retreats.B);
			const other = await tagRow(victim);
			expect(other?.name).toBe('victim-of-A');
			expect(other?.retreatId).toBe(fx.retreats.A);
		});

		it('the admin of the retreat does everything a tag form does (positive control)', async () => {
			const created = await as(fx.users.adminB).post('/api/tags').send({ retreatId: fx.retreats.B, name: 'fresh' });
			expect(created.status).toBe(201);
			const fresh = created.body.id as string;
			expect((await as(fx.users.adminB).post(`/api/tags/participant/${walkerOfB}/${fresh}`)).status).toBe(201);
			const ofPerson = await as(fx.users.adminB).get(`/api/tags/participant/${walkerOfB}`);
			expect(ofPerson.body.map((t: any) => t.id)).toEqual(expect.arrayContaining([fresh, tagOfB]));
			expect((await as(fx.users.adminB).delete(`/api/tags/participant/${walkerOfB}/${fresh}`)).status).toBe(204);
			expect((await as(fx.users.adminB).delete(`/api/tags/${fresh}?retreatId=${fx.retreats.B}`)).status).toBe(204);
			expect(await tagRow(fresh)).toBeNull();
		});
	});
});
