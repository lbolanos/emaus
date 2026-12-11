/**
 * M1.3 (specs/mcp-server): apiTokenService contract.
 *
 * A1 eligibility is mocked on the real singleton (the factory-mock variant
 * does not reach internal callers — see reference_jest_factory_mock_vs_singleton
 * in project memory).
 */
import cron from 'node-cron';
import { authorizationService } from '@/middleware/authorization';
import { ApiToken } from '@/entities/apiToken.entity';
import { AppDataSource } from '@/data-source';
import { config } from '@/config';
import {
	ApiTokenError,
	createToken,
	hashToken,
	isEligible,
	listTokens,
	purgeExpired,
	revokeAllForUser,
	revokeToken,
	scopesFor,
	startApiTokenPurge,
	verifyToken,
} from '@/services/apiTokenService';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';

const DAY_MS = 24 * 60 * 60 * 1000;
const asSuperadmin = () =>
	jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
		permissions: [], roles: ['superadmin'], retreats: [],
	});
const expireTokensNamed = async (userId: string, names: string[], agoMs: number) => {
	const repo = AppDataSource.getRepository(ApiToken);
	for (const name of names) {
		const token = (await repo.find({ where: { userId, name } }))[0];
		await repo.update(token.id, { expiresAt: new Date(Date.now() - agoMs) });
	}
};

describe('apiTokenService (M1.3)', () => {
	let eligibleUserId = '';
	let ineligibleUserId = '';

	beforeAll(async () => {
		await setupTestDatabase();
	});

	beforeEach(async () => {
		// The 10-token cap test leaves tokens behind: clear and recreate.
		await clearTestData();
		eligibleUserId = (await TestDataFactory.createTestUser()).id;
		ineligibleUserId = (await TestDataFactory.createTestUser()).id;
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	afterAll(async () => {
		const { performanceOptimizationService } = await import(
			'@/services/performanceOptimizationService'
		);
		performanceOptimizationService.cleanup();
		await teardownTestDatabase();
	});

	it('createToken returns an emaus_pat_ token of 53 chars', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { token } = await createToken(eligibleUserId, { name: 'Claude', write: false, days: 30 });
		expect(token.startsWith('emaus_pat_')).toBe(true);
		expect(token).toHaveLength(53);
	});

	it('stores the hash, never the token; listTokens hides the hash', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { token } = await createToken(eligibleUserId, { name: 'Claude', write: false, days: 30 });
		const ds = (TestDataFactory as any)['testDataSource'];
		const row = (await ds.query(`SELECT tokenHash FROM api_token WHERE name = 'Claude' LIMIT 1`))[0];
		expect(row.tokenHash).toBe(hashToken(token));
		const list = await listTokens(eligibleUserId);
		expect(JSON.stringify(list)).not.toContain('tokenHash');
		expect(JSON.stringify(list)).not.toContain(token);
	});

	it('verifyToken accepts a fresh token and returns userId + scopes', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { token } = await createToken(eligibleUserId, { name: 'R1', write: false, days: 30 });
		const verified = await verifyToken(token);
		expect(verified).toMatchObject({ userId: eligibleUserId, scopes: ['emaus:read'] });
	});

	it('verifyToken returns null for unknown, revoked and expired tokens', async () => {
		expect(await verifyToken('emaus_pat_nope')).toBeNull();
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { token: t1 } = await createToken(eligibleUserId, { name: 'Rv', write: false, days: 30 });
		await revokeToken(eligibleUserId, (await listTokens(eligibleUserId)).find((t) => t.name === 'Rv')!.id);
		expect(await verifyToken(t1)).toBeNull();
		// expired: insert directly with a past date
		const ds = (TestDataFactory as any)['testDataSource'];
		const raw = 'emaus_pat_expired0000000000000000000000000000000';
		await ds.query(
			`INSERT INTO api_token (id, userId, name, tokenHash, tokenPrefix, scopes, kind, expiresAt, createdAt)
			 VALUES ('expired-1', ?, 'old', ?, 'emaus_pat_expi', 'emaus:read', 'pat', datetime('now','-1 day'), datetime('now'))`,
			[eligibleUserId, hashToken(raw)],
		);
		expect(await verifyToken(raw)).toBeNull();
	});

	it('verifyToken returns null when the owner stopped being eligible (R25)', async () => {
		// The token is created while superadmin and the user stops being one: R25 invalidates it.
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { token } = await createToken(eligibleUserId, { name: 'pre', write: false, days: 30 });
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: [], retreats: [],
		});
		expect(await verifyToken(token)).toBeNull();
	});

	it('write:false → read scope only; write:true → both scopes', () => {
		expect(scopesFor(false)).toBe('emaus:read');
		expect(scopesFor(true)).toBe('emaus:read emaus:write');
	});

	it('createToken rejects a non-eligible user with 403', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: [], retreats: [],
		});
		await expect(
			createToken(ineligibleUserId, { name: 'x', write: false, days: 30 }),
		).rejects.toMatchObject({ httpStatus: 403 });
	});

	it('caps active tokens at 10 with 409', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		for (let i = 0; i < 10; i++) {
			await createToken(eligibleUserId, { name: `cap-${i}`, write: false, days: 30 });
		}
		await expect(
			createToken(eligibleUserId, { name: 'cap-11', write: false, days: 30 }),
		).rejects.toMatchObject({ httpStatus: 409 });
	});

	it('a lapsed token does not count toward the cap', async () => {
		// verifyToken already rejects it: it must not block the replacement either.
		asSuperadmin();
		for (let i = 0; i < 10; i++) {
			await createToken(eligibleUserId, { name: `lapsed-${i}`, write: false, days: 30 });
		}
		await expireTokensNamed(eligibleUserId, Array.from({ length: 10 }, (_, i) => `lapsed-${i}`), 1000);
		await expect(createToken(eligibleUserId, { name: 'fresh', write: false, days: 30 })).resolves.toMatchObject({
			token: expect.stringMatching(/^emaus_pat_/),
		});
	});

	it('purgeExpired deletes the tokens lapsed beyond the retention, and only those', async () => {
		asSuperadmin();
		for (const name of ['ancient', 'recent', 'valid']) {
			await createToken(eligibleUserId, { name, write: false, days: 30 });
		}
		await expireTokensNamed(eligibleUserId, ['ancient'], (config.mcp.tokenMaxDays + 1) * DAY_MS);
		await expireTokensNamed(eligibleUserId, ['recent'], 5 * DAY_MS);

		expect(await purgeExpired()).toBe(1);
		expect((await listTokens(eligibleUserId)).map((token) => token.name).sort()).toEqual(['recent', 'valid']);
	});

	it('the daily purge is scheduled once, and not at all while MCP is off', () => {
		const schedule = jest.spyOn(cron, 'schedule').mockReturnValue({ stop: jest.fn() } as any);
		const wasEnabled = config.mcp.enabled;
		try {
			config.mcp.enabled = false;
			expect(startApiTokenPurge()).toBeNull();
			expect(schedule).not.toHaveBeenCalled();

			config.mcp.enabled = true;
			const task = startApiTokenPurge();
			expect(schedule).toHaveBeenCalledTimes(1);
			expect(schedule.mock.calls[0][0]).toBe('40 4 * * *');
			// Idempotent: a second bootstrap call does not add a second job.
			expect(startApiTokenPurge()).toBe(task);
			expect(schedule).toHaveBeenCalledTimes(1);
		} finally {
			config.mcp.enabled = wasEnabled;
			schedule.mockRestore();
		}
	});

	it('revokeToken of a foreign token returns false and leaves it active', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { record } = await createToken(eligibleUserId, { name: 'mine', write: false, days: 30 });
		const revoked = await revokeToken(ineligibleUserId, record.id);
		expect(revoked).toBe(false);
		const still = await listTokens(eligibleUserId);
		expect(still.find((t) => t.id === record.id)?.revokedAt).toBeNull();
	});

	it('revokeAllForUser revokes all of the user and none of another', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		await createToken(eligibleUserId, { name: 'bulk-1', write: false, days: 30 });
		const n = await revokeAllForUser(eligibleUserId);
		expect(n).toBeGreaterThan(0);
		const mine = await listTokens(eligibleUserId);
		expect(mine.every((t) => t.revokedAt !== null)).toBe(true);
		const theirs = await listTokens(ineligibleUserId);
		expect(theirs.every((t) => t.revokedAt === null)).toBe(true);
	});

	it('lastUsedAt is set on first use and stable on immediate second use', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['superadmin'], retreats: [],
		});
		const { token } = await createToken(eligibleUserId, { name: 'lu', write: false, days: 30 });
		expect(await verifyToken(token)).not.toBeNull();
		const first = (await listTokens(eligibleUserId)).find((t) => t.name === 'lu')!.lastUsedAt;
		expect(first).not.toBeNull();
		await verifyToken(token);
		const second = (await listTokens(eligibleUserId)).find((t) => t.name === 'lu')!.lastUsedAt;
		expect(new Date(second!).getTime()).toBe(new Date(first!).getTime());
	});

	it('isEligible mirrors superadmin and retreat admin roles', async () => {
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['regular'], retreats: [{ retreatId: 'r', role: 'admin' }],
		});
		expect(await isEligible('u')).toBe(true);
		jest.spyOn(authorizationService, 'getUserPermissions').mockResolvedValue({
			permissions: [], roles: ['regular'], retreats: [{ retreatId: 'r', role: 'regular_server' }],
		});
		expect(await isEligible('u')).toBe(false);
	});
});
