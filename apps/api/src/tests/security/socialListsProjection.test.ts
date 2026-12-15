/**
 * Round 5, §9.5b: the social lists (friends, requests, followers, blocked)
 * returned the whole account of every person on them —the email whatever the
 * owner had decided, plus pending and verification state. Same family as H2:
 * the account is reduced to name and photo, and the email travels only when
 * its owner chose to show it.
 *
 * Real router, controllers, services and database; only the session is placed
 * by hand.
 */
import express from 'express';
import http from 'http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { User } from '@/entities/user.entity';
import { UserProfile } from '@/entities/userProfile.entity';
import { setupTestDatabase, teardownTestDatabase } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { listenForTests } from '../test-utils/testServer';
import { errorHandler } from '../../middleware/errorHandler';

const mockAuth = { userId: '' };

jest.mock('../../middleware/authentication', () => ({
	isAuthenticated: (req: any, _res: any, next: any) => {
		req.user = { id: mockAuth.userId };
		next();
	},
}));

const getDS = () => (TestDataFactory as any)['testDataSource'];

describe('social lists hand out only what each person chose to show (round 5)', () => {
	let app: express.Application;
	let server: http.Server;
	let ds: any;
	const stamp = Date.now();
	const ids: Record<string, string> = {};

	const mkUser = async (name: string, showEmail: boolean) => {
		const id = randomUUID();
		await ds.getRepository(User).save(
			ds.getRepository(User).create({
				id,
				email: `r5b-${name}-${stamp}@example.com`,
				displayName: name,
				photo: null,
				emailVerified: false,
			}),
		);
		await ds.getRepository(UserProfile).save(ds.getRepository(UserProfile).create({ userId: id, showEmail }));
		return id;
	};

	/** The fields of the account that belong to the owner alone. */
	const PRIVATE_FIELDS = ['emailVerified', 'participantId', 'isPending', 'password', 'googleId', 'invitationToken'];

	beforeAll(async () => {
		await setupTestDatabase();
		ds = getDS();

		for (const [name, shown] of [
			['viewer', false],
			['shown', true],
			['hidden', false],
			['asker', false],
			['target', true],
			['fan', false],
			['blocked', false],
		] as const) {
			ids[name] = await mkUser(name, shown);
		}

		// Loaded once the test database exists: the services bind their
		// repositories when their module is first imported.
		const social = require('../../services/userSocialService');
		const viewer = ids.viewer;
		await social.sendFriendRequest(ids.shown, viewer);
		await social.acceptFriendRequest(viewer, ids.shown);
		await social.sendFriendRequest(viewer, ids.hidden);
		await social.acceptFriendRequest(ids.hidden, viewer);
		await social.sendFriendRequest(ids.asker, viewer);
		await social.sendFriendRequest(viewer, ids.target);
		await social.followUser(ids.fan, viewer);
		await social.followUser(viewer, ids.fan);
		await social.blockUser(viewer, ids.blocked);

		const routes: { default: express.Router } = require('../../routes/userSocial.routes');
		app = express();
		app.use(express.json());
		app.use('/social', routes.default);
		app.use(errorHandler);
		server = await listenForTests(app);
		mockAuth.userId = viewer;
	});

	afterAll(async () => {
		await new Promise((resolve) => server.close(resolve));
		await teardownTestDatabase();
	});

	it.each([
		['/social/friends', ['shown', 'hidden']],
		['/social/friends/pending', ['asker']],
		['/social/friends/sent', ['target']],
		['/social/followers', ['fan']],
		['/social/following', ['fan']],
		['/social/blocked', ['blocked']],
	])('GET %s lists people without their account details', async (path, expected) => {
		const res = await request(server).get(path);

		expect(res.status).toBe(200);
		expect(res.body.map((row: any) => row.user.id).sort()).toEqual(
			expected.map((name) => ids[name]).sort(),
		);
		for (const row of res.body) {
			expect(Object.keys(row.user).sort()).toEqual(
				expect.arrayContaining(['createdAt', 'displayName', 'id', 'photo']),
			);
			for (const field of PRIVATE_FIELDS) {
				expect(row.user).not.toHaveProperty(field);
			}
			expect(row.user).not.toHaveProperty('profile');
		}
	});

	it('the email travels only to those who chose to show it', async () => {
		const friends = await request(server).get('/social/friends');
		const byName = (rows: any[]) => Object.fromEntries(rows.map((row) => [row.user.displayName, row.user]));

		const friendsByName = byName(friends.body);
		expect(friendsByName.shown.email).toBe(`r5b-shown-${stamp}@example.com`);
		expect(friendsByName.hidden).not.toHaveProperty('email');

		const sent = byName((await request(server).get('/social/friends/sent')).body);
		expect(sent.target.email).toBe(`r5b-target-${stamp}@example.com`);

		const pending = byName((await request(server).get('/social/friends/pending')).body);
		expect(pending.asker).not.toHaveProperty('email');

		const blocked = byName((await request(server).get('/social/blocked')).body);
		expect(blocked.blocked).not.toHaveProperty('email');
	});

	it('the relationship itself still travels: the lists are keyed by it', async () => {
		const friends = (await request(server).get('/social/friends')).body;
		const pending = (await request(server).get('/social/friends/pending')).body;
		const following = (await request(server).get('/social/following')).body;

		expect(friends.every((row: any) => row.friendship.status === 'accepted')).toBe(true);
		expect(pending[0].request.status).toBe('pending');
		expect(following[0].follow.followerId).toBe(ids.viewer);
		expect(following[0].follow.followingId).toBe(ids.fan);
	});
});

