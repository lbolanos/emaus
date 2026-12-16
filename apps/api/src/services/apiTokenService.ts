import * as crypto from 'node:crypto';
import cron from 'node-cron';
import { LessThan } from 'typeorm';
import { AppDataSource } from '../data-source';
import { ApiToken } from '../entities/apiToken.entity';
import { UserRole } from '../entities/userRole.entity';
import { UserRetreat } from '../entities/userRetreat.entity';
import { config } from '../config';

export const READ_SCOPE = 'emaus:read';
export const WRITE_SCOPE = 'emaus:write';
export const TOKEN_PREFIX = 'emaus_pat_';

/** A token record as the profile list shows it — never the hash, never the raw. */
export interface ApiTokenDTO {
	id: string;
	name: string;
	tokenPrefix: string;
	scopes: string[];
	expiresAt: Date;
	revokedAt: Date | null;
	lastUsedAt: Date | null;
	usageRuleAcceptedAt: Date | null;
	createdAt: Date;
}

const repo = () => AppDataSource.getRepository(ApiToken);

export function hashToken(raw: string): string {
	return crypto.createHash('sha256').update(raw).digest('hex');
}

export function scopesFor(write: boolean): string {
	return write ? `${READ_SCOPE} ${WRITE_SCOPE}` : READ_SCOPE;
}

/**
 * A1 (spec.md): only superadmin and retreat admins may connect Claude. A1 is
 * enforced at token CREATION and on EVERY USE (verifyToken) — losing the last
 * admin role disables the tokens without anyone revoking them (R25).
 *
 * Read from the tables, not from the permission service: that one caches for
 * a minute, and a role removed outside the routes that invalidate the cache
 * (a script, a direct fix in the database) would keep the token alive until
 * the cache expired. Same rule as AuthorizationService.getUserPermissions:
 * superadmin by global role, or admin of a retreat with an ACTIVE membership.
 */
export async function isEligible(userId: string): Promise<boolean> {
	const superadmin = await AppDataSource.getRepository(UserRole)
		.createQueryBuilder('userRole')
		.innerJoin('userRole.role', 'role')
		.where('userRole.userId = :userId', { userId })
		.andWhere('role.name = :role', { role: 'superadmin' })
		.getCount();
	if (superadmin > 0) return true;
	const retreatAdmin = await AppDataSource.getRepository(UserRetreat)
		.createQueryBuilder('userRetreat')
		.innerJoin('userRetreat.role', 'role')
		.where('userRetreat.userId = :userId', { userId })
		.andWhere('userRetreat.status = :status', { status: 'active' })
		.andWhere('role.name = :role', { role: 'admin' })
		.getCount();
	return retreatAdmin > 0;
}

function toDto(t: ApiToken): ApiTokenDTO {
	return {
		id: t.id,
		name: t.name,
		tokenPrefix: t.tokenPrefix,
		scopes: t.scopes.split(' '),
		expiresAt: t.expiresAt,
		revokedAt: t.revokedAt ?? null,
		lastUsedAt: t.lastUsedAt ?? null,
		usageRuleAcceptedAt: t.usageRuleAcceptedAt ?? null,
		createdAt: t.createdAt,
	};
}

export class ApiTokenError extends Error {
	constructor(
		public httpStatus: number,
		message: string,
	) {
		super(message);
	}
}

const MAX_ACTIVE_TOKENS = 10;

export async function createToken(
	userId: string,
	input: { name: string; write: boolean; days: 30 | 90; acceptedUsageRule: boolean },
): Promise<{ token: string; record: ApiTokenDTO }> {
	if (input.acceptedUsageRule !== true) {
		// A9: the rule is what keeps participant data off accounts that train
		// on it. No token without the administrator's explicit acceptance.
		throw new ApiTokenError(400, 'Debes aceptar la regla de uso para crear un token');
	}
	if (!(await isEligible(userId))) {
		throw new ApiTokenError(
			403,
			'Solo superadmin y admin de retiro pueden crear tokens de acceso',
		);
	}
	// Only tokens that still WORK count toward the cap: an expired one is
	// already rejected by verifyToken and must not block creating a new one.
	const activeCount = (
		await repo().query(
			`SELECT COUNT(*) AS c FROM api_token
			 WHERE userId = ? AND revokedAt IS NULL AND expiresAt > datetime('now')`,
			[userId],
		)
	)[0].c;
	if (Number(activeCount) >= MAX_ACTIVE_TOKENS) {
		throw new ApiTokenError(409, `Ya tienes ${MAX_ACTIVE_TOKENS} tokens activos; revoca uno primero`);
	}
	const raw = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
	const saved = await repo().save(
		repo().create({
			userId,
			name: input.name.slice(0, 100),
			tokenHash: hashToken(raw),
			tokenPrefix: raw.slice(0, 14),
			scopes: scopesFor(input.write),
			kind: 'pat',
			usageRuleAcceptedAt: new Date(),
			expiresAt: new Date(Date.now() + input.days * 24 * 60 * 60 * 1000),
		}),
	);
	return { token: raw, record: toDto(saved) };
}

export async function listTokens(userId: string): Promise<ApiTokenDTO[]> {
	const tokens = await repo().find({
		where: { userId },
		order: { createdAt: 'DESC' },
	});
	return tokens.map(toDto);
}

export async function revokeToken(userId: string, id: string): Promise<boolean> {
	const result = await repo().createQueryBuilder()
		.update(ApiToken)
		.set({ revokedAt: new Date() })
		.where('id = :id AND userId = :userId AND revokedAt IS NULL', { id, userId })
		.execute();
	return (result.affected ?? 0) > 0;
}

export async function revokeAllForUser(userId: string): Promise<number> {
	const result = await repo().createQueryBuilder()
		.update(ApiToken)
		.set({ revokedAt: new Date() })
		.where('userId = :userId AND revokedAt IS NULL', { userId })
		.execute();
	return result.affected ?? 0;
}

export interface VerifiedToken {
	tokenId: string;
	userId: string;
	scopes: string[];
}

/**
 * Validates a raw bearer token. Returns null when anything is off: unknown
 * token, revoked, expired, or the owner no longer meets A1 (R25). Bumps
 * lastUsedAt at most once a minute to keep the write volume low.
 */
export async function verifyToken(raw: string): Promise<VerifiedToken | null> {
	if (!raw?.startsWith(TOKEN_PREFIX)) return null;
	const token = await repo().findOne({ where: { tokenHash: hashToken(raw) } });
	if (!token) return null;
	if (token.revokedAt) return null;
	if (new Date(token.expiresAt).getTime() <= Date.now()) return null;
	if (!(await isEligible(token.userId))) return null;

	const last = token.lastUsedAt ? new Date(token.lastUsedAt).getTime() : 0;
	if (Date.now() - last > 60_000) {
		await repo().update(token.id, { lastUsedAt: new Date() });
	}
	return { tokenId: token.id, userId: token.userId, scopes: token.scopes.split(' ') };
}

/**
 * Housekeeping: purge tokens expired more than `tokenMaxDays` ago. Called by
 * the daily job below; expired tokens are already rejected by verifyToken, so
 * this only keeps the table from growing forever.
 */
export async function purgeExpired(): Promise<number> {
	const cutoff = new Date(Date.now() - config.mcp.tokenMaxDays * 24 * 60 * 60 * 1000);
	return (await repo().delete({ expiresAt: LessThan(cutoff) })).affected ?? 0;
}

let purgeTask: ReturnType<typeof cron.schedule> | null = null;

/** Schedules the daily purge. A no-op (and idempotent) when MCP is off. */
export function startApiTokenPurge(): ReturnType<typeof cron.schedule> | null {
	if (!config.mcp.enabled || purgeTask) {
		return purgeTask;
	}
	purgeTask = cron.schedule('40 4 * * *', async () => {
		try {
			const removed = await purgeExpired();
			if (removed > 0) console.log(`[apiToken] purged ${removed} expired tokens`);
		} catch (error) {
			console.error('[apiToken] expired token purge failed:', error);
		}
	});
	console.log('✅ API token purge scheduled (daily)');
	return purgeTask;
}
