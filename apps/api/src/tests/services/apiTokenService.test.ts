/**
 * M1.3 / M6.1 (specs/mcp-server): apiTokenService contract, on the real test
 * database.
 *
 * A1 eligibility is driven by REAL rows in the roles tables (user_roles,
 * user_retreats), not by mocking the permission service: `isEligible` reads
 * those tables on purpose, because the permission service caches for a minute
 * and a demoted admin's token outlived its role until the cache expired.
 */
import cron from 'node-cron';
import { In } from 'typeorm';
import { authorizationService } from '@/middleware/authorization';
import { ApiToken } from '@/entities/apiToken.entity';
import { Role } from '@/entities/role.entity';
import { UserRole } from '@/entities/userRole.entity';
import { UserRetreat } from '@/entities/userRetreat.entity';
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

/** The test database holds no seeded roles: the three A1 is about are made sure of before each test. */
const A1_ROLES = ['superadmin', 'admin', 'regular_server'];

const roleId = async (name: string) => (await AppDataSource.getRepository(Role).findOneByOrFail({ name })).id;
const roleRepo = () => AppDataSource.getRepository(UserRole);
const retreatRoleRepo = () => AppDataSource.getRepository(UserRetreat);

/** The global role, as the roles tables say it. */
const makeSuperadmin = async (userId: string) => {
	await roleRepo().save({ userId, roleId: await roleId('superadmin') });
};
const takeGlobalRoles = async (userId: string) => {
	await roleRepo().delete({ userId });
};
/** Admin of a fresh retreat, with the membership in the given state. */
const makeRetreatAdmin = async (userId: string, role = 'admin', status = 'active') => {
	const retreat = await TestDataFactory.createTestRetreat();
	await retreatRoleRepo().save({ userId, retreatId: retreat.id, roleId: await roleId(role), status });
};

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
		// The 10-token cap test leaves tokens behind: clear and recreate. The
		// test database holds no seeded roles: the three A1 is about are made
		// sure of here (the clear between tests does not always take them).
		await clearTestData();
		for (const name of A1_ROLES) {
			if (!(await AppDataSource.getRepository(Role).findOneBy({ name }))) {
				await TestDataFactory.createTestRole({ name });
			}
		}
		eligibleUserId = (await TestDataFactory.createTestUser()).id;
		ineligibleUserId = (await TestDataFactory.createTestUser()).id;
		await makeSuperadmin(eligibleUserId);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		// The role tables are not in the clear list: undo what the test granted.
		const mine = [eligibleUserId, ineligibleUserId].filter(Boolean);
		if (mine.length) {
			await retreatRoleRepo().delete({ userId: In(mine) });
			await roleRepo().delete({ userId: In(mine) });
		}
	});

	afterAll(async () => {
		const { performanceOptimizationService } = await import(
			'@/services/performanceOptimizationService'
		);
		performanceOptimizationService.cleanup();
		await teardownTestDatabase();
	});

	it('createToken returns an emaus_pat_ token of 53 chars', async () => {
		const { token, record } = await createToken(eligibleUserId, { name: 'Claude', write: false, days: 30, acceptedUsageRule: true });
		expect(token).toMatch(/^emaus_pat_[A-Za-z0-9_-]{43}$/);
		expect(token).toHaveLength(53);
		expect(record.name).toBe('Claude');
		expect(record.scopes).toEqual(['emaus:read']);
	});

	// A9: the usage rule is what keeps participant data off accounts that train
	// on it. The token is the record that the administrator accepted it.
	it('createToken refuses without an explicit acceptance of the usage rule, and records when it was accepted', async () => {
		for (const acceptedUsageRule of [undefined, false, 'yes', 1]) {
			await expect(
				createToken(eligibleUserId, { name: 'sin regla', write: false, days: 30, acceptedUsageRule } as any),
			).rejects.toMatchObject({ httpStatus: 400, message: 'Debes aceptar la regla de uso para crear un token' });
		}
		expect(await listTokens(eligibleUserId)).toEqual([]);

		const { record } = await createToken(eligibleUserId, { name: 'con regla', write: false, days: 30, acceptedUsageRule: true });
		expect(record.usageRuleAcceptedAt).toBeInstanceOf(Date);
		expect(new Date(record.usageRuleAcceptedAt!).getTime()).toBeLessThanOrEqual(Date.now());
	});

	it('stores the hash, never the token; listTokens hides the hash', async () => {
		const { token, record } = await createToken(eligibleUserId, { name: 'x', write: true, days: 90, acceptedUsageRule: true });
		const row = (await AppDataSource.getRepository(ApiToken).find({ where: { userId: eligibleUserId } }))[0];
		expect(row.tokenHash).toBe(hashToken(token));
		expect(row.tokenHash).not.toContain(token);
		const listed = (await listTokens(eligibleUserId))[0];
		expect(listed).toMatchObject({ id: record.id, name: 'x', scopes: ['emaus:read', 'emaus:write'] });
		expect(JSON.stringify(listed)).not.toContain(token);
		expect(JSON.stringify(listed)).not.toContain(row.tokenHash);
	});

	it('verifyToken accepts a fresh token and returns userId + scopes', async () => {
		const { token } = await createToken(eligibleUserId, { name: 'v', write: false, days: 30, acceptedUsageRule: true });
		expect(await verifyToken(token)).toMatchObject({ userId: eligibleUserId, scopes: ['emaus:read'] });
	});

	it('verifyToken returns null for unknown, revoked and expired tokens', async () => {
		expect(await verifyToken('emaus_pat_unknown')).toBeNull();
		const { token, record } = await createToken(eligibleUserId, { name: 'rev', write: false, days: 30, acceptedUsageRule: true });
		await revokeToken(eligibleUserId, record.id);
		expect(await verifyToken(token)).toBeNull();

		const raw = 'emaus_pat_' + 'e'.repeat(43);
		await AppDataSource.query(
			`INSERT INTO api_token (id, userId, name, tokenHash, tokenPrefix, scopes, kind, expiresAt, createdAt)
			 VALUES ('expired-1', ?, 'old', ?, 'emaus_pat_expi', 'emaus:read', 'pat', datetime('now','-1 day'), datetime('now'))`,
			[eligibleUserId, hashToken(raw)],
		);
		expect(await verifyToken(raw)).toBeNull();
	});

	it('verifyToken returns null when the owner stopped being eligible (R25)', async () => {
		// The token is created while superadmin and the user stops being one.
		// The permission cache is warm and still says superadmin: that must not
		// keep the token alive.
		const { token } = await createToken(eligibleUserId, { name: 'pre', write: false, days: 30, acceptedUsageRule: true });
		expect((await authorizationService.getUserPermissions(eligibleUserId)).roles).toContain('superadmin');
		await takeGlobalRoles(eligibleUserId);
		expect(await verifyToken(token)).toBeNull();
	});

	it('a retreat admin is eligible; a pending membership or a lesser role is not', async () => {
		expect(await isEligible(ineligibleUserId)).toBe(false);
		await makeRetreatAdmin(ineligibleUserId);
		expect(await isEligible(ineligibleUserId)).toBe(true);
		// Only an ACTIVE admin membership counts (a pending invitation grants nothing).
		await retreatRoleRepo().delete({ userId: ineligibleUserId });
		await makeRetreatAdmin(ineligibleUserId, 'admin', 'pending');
		expect(await isEligible(ineligibleUserId)).toBe(false);
		await retreatRoleRepo().delete({ userId: ineligibleUserId });
		await makeRetreatAdmin(ineligibleUserId, 'regular_server');
		expect(await isEligible(ineligibleUserId)).toBe(false);
		// The token follows the same rule, on the very next use.
		await retreatRoleRepo().delete({ userId: ineligibleUserId });
		await makeRetreatAdmin(ineligibleUserId);
		const { token } = await createToken(ineligibleUserId, { name: 'adm', write: false, days: 30, acceptedUsageRule: true });
		await retreatRoleRepo().delete({ userId: ineligibleUserId });
		expect(await verifyToken(token)).toBeNull();
	});

	it('write:false → read scope only; write:true → both scopes', () => {
		expect(scopesFor(false)).toBe('emaus:read');
		expect(scopesFor(true)).toBe('emaus:read emaus:write');
	});

	it('createToken rejects a non-eligible user with 403', async () => {
		await expect(
			createToken(ineligibleUserId, { name: 'x', write: false, days: 30, acceptedUsageRule: true }),
		).rejects.toBeInstanceOf(ApiTokenError);
		await expect(
			createToken(ineligibleUserId, { name: 'x', write: false, days: 30, acceptedUsageRule: true }),
		).rejects.toMatchObject({ httpStatus: 403 });
	});

	it('caps active tokens at 10 with 409', async () => {
		for (let i = 0; i < 10; i++) {
			await createToken(eligibleUserId, { name: `cap-${i}`, write: false, days: 30, acceptedUsageRule: true });
		}
		await expect(
			createToken(eligibleUserId, { name: 'cap-11', write: false, days: 30, acceptedUsageRule: true }),
		).rejects.toMatchObject({ httpStatus: 409 });
	});

	it('a lapsed token does not count toward the cap', async () => {
		// verifyToken already rejects it: it must not block the replacement either.
		for (let i = 0; i < 10; i++) {
			await createToken(eligibleUserId, { name: `lapsed-${i}`, write: false, days: 30, acceptedUsageRule: true });
		}
		await expireTokensNamed(eligibleUserId, Array.from({ length: 10 }, (_, i) => `lapsed-${i}`), 1000);
		await expect(createToken(eligibleUserId, { name: 'fresh', write: false, days: 30, acceptedUsageRule: true })).resolves.toMatchObject({
			token: expect.stringMatching(/^emaus_pat_/),
		});
	});

	it('purgeExpired deletes the tokens lapsed beyond the retention, and only those', async () => {
		for (const name of ['ancient', 'recent', 'valid']) {
			await createToken(eligibleUserId, { name, write: false, days: 30, acceptedUsageRule: true });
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
		const { record } = await createToken(eligibleUserId, { name: 'mine', write: false, days: 30, acceptedUsageRule: true });
		const revoked = await revokeToken(ineligibleUserId, record.id);
		expect(revoked).toBe(false);
		const still = await listTokens(eligibleUserId);
		expect(still.find((t) => t.id === record.id)?.revokedAt).toBeNull();
	});

	it('revokeAllForUser revokes all of the user and none of another', async () => {
		await createToken(eligibleUserId, { name: 'bulk-1', write: false, days: 30, acceptedUsageRule: true });
		await makeSuperadmin(ineligibleUserId);
		await createToken(ineligibleUserId, { name: 'theirs', write: false, days: 30, acceptedUsageRule: true });
		const n = await revokeAllForUser(eligibleUserId);
		expect(n).toBeGreaterThan(0);
		const mine = await listTokens(eligibleUserId);
		expect(mine.every((t) => t.revokedAt !== null)).toBe(true);
		const theirs = await listTokens(ineligibleUserId);
		expect(theirs).toHaveLength(1);
		expect(theirs.every((t) => t.revokedAt === null)).toBe(true);
	});

	it('lastUsedAt is set on first use and stable on immediate second use', async () => {
		const { token } = await createToken(eligibleUserId, { name: 'lu', write: false, days: 30, acceptedUsageRule: true });
		expect(await verifyToken(token)).not.toBeNull();
		const first = (await listTokens(eligibleUserId)).find((t) => t.name === 'lu')!.lastUsedAt;
		expect(first).not.toBeNull();
		await verifyToken(token);
		const second = (await listTokens(eligibleUserId)).find((t) => t.name === 'lu')!.lastUsedAt;
		expect(new Date(second!).getTime()).toBe(new Date(first!).getTime());
	});
});
