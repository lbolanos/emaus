import { Request, Response, NextFunction } from 'express';
import { AppDataSource, DataSource } from '../data-source';
import { User } from '../entities/user.entity';
import { UserRole } from '../entities/userRole.entity';
import { UserRetreat } from '../entities/userRetreat.entity';
import { Role } from '../entities/role.entity';
import { RolePermission } from '../entities/rolePermission.entity';
import { Permission } from '../entities/permission.entity';
import { Retreat } from '../entities/retreat.entity';
import { ROLES } from '@repo/types';
import { assertRetreatAllowsAiAssistant, isAiAssistantRefusal, isAiAssistantRequest } from '../services/aiAssistantService';
import { performanceOptimizationService } from '../services/performanceOptimizationService';
import { getRepositories } from '../utils/repositoryHelpers';

export interface AuthenticatedRequest extends Request {
	user?: User;
	userPermissions?: string[];
	userRoles?: string[];
	userRetreats?: Array<{
		retreatId: string;
		role: string;
	}>;
	/** Permissions recorded by `requirePermission` guards in the current chain. */
	requiredPermissions?: string[];
	/** Retreats already vetted by a retreat guard in the current chain. */
	checkedRetreatIds?: string[];
}

export class AuthorizationService {
	private static instance: AuthorizationService;

	private constructor() {}

	public static getInstance(): AuthorizationService {
		if (!AuthorizationService.instance) {
			AuthorizationService.instance = new AuthorizationService();
		}
		return AuthorizationService.instance;
	}

	public async getUserPermissions(userId: string): Promise<{
		permissions: string[];
		roles: string[];
		retreats: Array<{
			retreatId: string;
			role: string;
		}>;
	}> {
		// Check if we have cached final permissions
		const cachedPermissionsResult =
			await performanceOptimizationService.getCachedUserPermissionsResult(userId);
		if (cachedPermissionsResult) {
			return cachedPermissionsResult;
		}

		// Check cache for user retreats
		const cachedUserRetreats = await performanceOptimizationService.getCachedUserRetreats(userId);

		let userRetreats: UserRetreat[];
		if (cachedUserRetreats) {
			// Transform cached data back to entities for processing
			// We need to fetch the actual role data since it's not fully cached
			const activeCachedRetreats = cachedUserRetreats.filter((ur) => ur.status === 'active');
			const roleNames = [...new Set(activeCachedRetreats.map((ur) => ur.role))];

			// Fetch roles by name
			const roles =
				roleNames.length > 0
					? await AppDataSource.getRepository(Role)
							.createQueryBuilder('role')
							.where('role.name IN (:...roleNames)', { roleNames })
							.getMany()
					: [];

			const roleMap = new Map(roles.map((r) => [r.name, r]));

			userRetreats = activeCachedRetreats
				.map((ur) => {
					const entity = new UserRetreat();
					entity.userId = userId;
					entity.retreatId = ur.retreatId;
					entity.status = ur.status;
					// Reconstruct the role object
					const role = roleMap.get(ur.role);
					if (role) {
						entity.role = role;
					}
					return entity;
				})
				.filter((ur) => ur.role); // Filter out any entries without valid roles
		} else {
			// Fetch from database
			// Only ACTIVE memberships grant permissions: a pending invitation must
			// not contribute to the permission union before it is accepted
			// (fix 2026-12-08: a pending admin invitation granted its full role).
			userRetreats = await AppDataSource.getRepository(UserRetreat)
				.createQueryBuilder('userRetreat')
				.leftJoinAndSelect('userRetreat.role', 'role')
				.where('userRetreat.userId = :userId', { userId })
				.andWhere('userRetreat.status = :status', { status: 'active' })
				.getMany();

			// Cache the results (only if we have valid role data)
			const validUserRetreats = userRetreats.filter((ur) => ur.role);
			const cacheData = validUserRetreats.map((ur) => ({
				retreatId: ur.retreatId,
				role: ur.role.name,
				status: ur.status,
			}));
			await performanceOptimizationService.setCachedUserRetreats(userId, cacheData);

			// Filter out any userRetreats without valid roles
			userRetreats = validUserRetreats;
		}

		const userRoles = await AppDataSource.getRepository(UserRole)
			.createQueryBuilder('userRole')
			.leftJoinAndSelect('userRole.role', 'role')
			.where('userRole.userId = :userId', { userId })
			.getMany();

		// Filter out any userRoles without valid roles
		const validUserRoles = userRoles.filter((ur) => ur.role);
		const roleIds = validUserRoles.map((ur) => ur.role.id);
		const retreatRoleIds = userRetreats.map((ur) => ur.role.id);
		const allRoleIds = [...new Set([...roleIds, ...retreatRoleIds])];

		const rolePermissions = await AppDataSource.getRepository(RolePermission)
			.createQueryBuilder('rolePermission')
			.leftJoinAndSelect('rolePermission.permission', 'permission')
			.where('rolePermission.roleId IN (:...roleIds)', { roleIds: allRoleIds })
			.getMany();

		const permissions = rolePermissions.map(
			(rp) => `${rp.permission.resource}:${rp.permission.operation}`,
		);
		const roles = validUserRoles.map((ur) => ur.role.name);
		const retreats = userRetreats.map((ur) => ({
			retreatId: ur.retreatId,
			role: ur.role.name,
		}));

		const result = {
			permissions: [...new Set(permissions)],
			roles: [...new Set(roles)],
			retreats,
		};

		// Cache the final computed permissions
		await performanceOptimizationService.setCachedUserPermissionsResult(userId, result);
		performanceOptimizationService.logCacheOperation(
			'MISS',
			'userPermissionsResult',
			userId,
			false,
		);
		performanceOptimizationService.logCacheOperation('SET', 'userPermissionsResult', userId, false);

		return result;
	}

	public async getUserPermissionsForRetreat(
		userId: string,
		retreatId: string,
	): Promise<{
		permissions: string[];
		roles: string[];
		retreats: Array<{
			retreatId: string;
			role: string;
		}>;
		retreatSpecificRole?: string;
	}> {
		// Check cache for retreat-specific permissions
		const cacheKey = `${userId}:${retreatId}`;
		const cachedPermissionsResult =
			await performanceOptimizationService.getCachedUserPermissionsResult(cacheKey);
		if (cachedPermissionsResult) {
			performanceOptimizationService.logCacheOperation(
				'HIT',
				'userPermissionsResult',
				cacheKey,
				true,
			);
			return cachedPermissionsResult;
		}

		// Get global permissions first (reuse existing logic)
		const globalPermissions = await this.getUserPermissions(userId);

		// Filter user retreats to only include the specific retreat
		const filteredRetreats = globalPermissions.retreats.filter(
			(retreat) => retreat.retreatId === retreatId,
		);

		// Get the specific role for this retreat
		const retreatSpecificRole = filteredRetreats.length > 0 ? filteredRetreats[0].role : undefined;

		// If user has no access to this retreat, return minimal permissions
		if (filteredRetreats.length === 0) {
			const result = {
				permissions: globalPermissions.permissions, // Keep global permissions
				roles: globalPermissions.roles, // Keep global roles
				retreats: [], // No retreat access
				retreatSpecificRole: undefined,
			};

			// Cache the negative result for shorter time
			await performanceOptimizationService.setCachedUserPermissionsResult(cacheKey, result);
			return result;
		}

		// User has access to this retreat, get full permissions
		// Fetch role permissions for both global roles and retreat-specific role
		const userRoles = await AppDataSource.getRepository(UserRole)
			.createQueryBuilder('userRole')
			.leftJoinAndSelect('userRole.role', 'role')
			.where('userRole.userId = :userId', { userId })
			.getMany();

		// Get ALL active retreat role data. The schema allows several roles for
		// the same (userId, retreatId) — UNIQUE(userId, retreatId, roleId) — so
		// the effective permission set is the UNION of all of them. The previous
		// getOne() picked one arbitrarily and also counted pending invitations.
		const userRetreatRoles = await AppDataSource.getRepository(UserRetreat)
			.createQueryBuilder('userRetreat')
			.leftJoinAndSelect('userRetreat.role', 'role')
			.where('userRetreat.userId = :userId', { userId })
			.andWhere('userRetreat.retreatId = :retreatId', { retreatId })
			.andWhere('userRetreat.status = :status', { status: 'active' })
			.getMany();

		// Collect all role IDs (global + every active retreat role)
		const globalRoleIds = userRoles.filter((ur) => ur.role).map((ur) => ur.role.id);

		const retreatRoleIds = userRetreatRoles
			.filter((ur) => ur.role)
			.map((ur) => ur.role.id);

		const allRoleIds = [...new Set([...globalRoleIds, ...retreatRoleIds])];

		// Get permissions for all relevant roles
		const rolePermissions = await AppDataSource.getRepository(RolePermission)
			.createQueryBuilder('rolePermission')
			.leftJoinAndSelect('rolePermission.permission', 'permission')
			.where('rolePermission.roleId IN (:...roleIds)', { roleIds: allRoleIds })
			.getMany();

		const permissions = rolePermissions.map(
			(rp) => `${rp.permission.resource}:${rp.permission.operation}`,
		);

		const roles = [
			...userRoles.filter((ur) => ur.role).map((ur) => ur.role.name),
			...userRetreatRoles.filter((ur) => ur.role).map((ur) => ur.role.name),
		];

		const result = {
			permissions: [...new Set(permissions)],
			roles: [...new Set(roles)],
			retreats: filteredRetreats,
			retreatSpecificRole,
		};

		// Cache the result
		await performanceOptimizationService.setCachedUserPermissionsResult(cacheKey, result);
		performanceOptimizationService.logCacheOperation(
			'MISS',
			'userPermissionsResult',
			cacheKey,
			false,
		);
		performanceOptimizationService.logCacheOperation(
			'SET',
			'userPermissionsResult',
			cacheKey,
			false,
		);

		return result;
	}

	public async hasPermission(userId: string, permission: string): Promise<boolean> {
		const userPermissions = await this.getUserPermissions(userId);
		return userPermissions.permissions.includes(permission);
	}

	/**
	 * Permission check scoped to ONE retreat: the permission must come from the
	 * user's global roles or from their ACTIVE role(s) in that retreat, and the
	 * user must have access to it. Superadmin always passes.
	 *
	 * `hasPermission` computes the union across ALL of a user's retreats, which
	 * let an admin of retreat A pass write guards on retreat B where they are a
	 * regular server (fix 2026-12-08). Guards that know which retreat they are
	 * protecting must use this method instead.
	 */
	public async hasPermissionInRetreat(
		userId: string,
		retreatId: string,
		permission: string,
	): Promise<boolean> {
		if (!permission || !permission.includes(':')) {
			return false;
		}

		const isSuperadmin = await this.hasRole(userId, 'superadmin');
		if (isSuperadmin) {
			return true;
		}

		const hasAccess = await this.hasRetreatAccess(userId, retreatId);
		if (!hasAccess) {
			return false;
		}

		const scoped = await this.getUserPermissionsForRetreat(userId, retreatId);
		return scoped.permissions.includes(permission);
	}

	/**
	 * Check permission directly from database (bypass cache)
	 * Use for critical operations where stale cache is unacceptable
	 */
	public async hasPermissionDirect(userId: string, permission: string): Promise<boolean> {
		// Validate permission format
		if (!permission || !permission.includes(':')) {
			return false;
		}

		const [resource, operation] = permission.split(':');
		if (!resource || !operation) {
			return false;
		}

		const result = await AppDataSource.query(
			`
			SELECT COUNT(*) as count
			FROM user_roles ur
			JOIN role_permissions rp ON ur.role_id = rp.role_id
			JOIN permissions p ON rp.permission_id = p.id
			WHERE ur.user_id = ?
				AND p.resource = ?
				AND p.operation = ?
			`,
			[userId, resource, operation],
		);

		return result[0].count > 0;
	}

	public async hasRole(userId: string, role: string): Promise<boolean> {
		const userRoles = await this.getUserPermissions(userId);
		return userRoles.roles.includes(role);
	}

	public async hasRetreatAccess(
		userId: string,
		retreatId: string,
		dataSource?: DataSource,
	): Promise<boolean> {
		// Check if user is superadmin first - superadmins have access to all retreats
		const isSuperadmin = await this.hasRole(userId, 'superadmin');
		if (isSuperadmin) {
			return true;
		}

		// Check retreat access cache first
		const cachedAccess = await performanceOptimizationService.getCachedRetreatAccess(
			userId,
			retreatId,
		);
		if (cachedAccess !== null) {
			performanceOptimizationService.logCacheOperation(
				'HIT',
				'retreatAccess',
				`${userId}:${retreatId}`,
				true,
			);
			return cachedAccess;
		}

		// Check user retreats cache
		const userRetreats = await performanceOptimizationService.getCachedUserRetreats(userId);
		let hasAccess = false;

		if (userRetreats) {
			hasAccess = userRetreats.some((ur) => ur.retreatId === retreatId && ur.status === 'active');
		} else {
			// Fallback to database query
			const repos = getRepositories(dataSource);
			const userRetreat = await repos.userRetreat
				.createQueryBuilder('userRetreat')
				.leftJoin('userRetreat.role', 'role')
				.where('userRetreat.userId = :userId', { userId })
				.andWhere('userRetreat.retreatId = :retreatId', { retreatId })
				.andWhere('userRetreat.status = :status', { status: 'active' })
				.getOne();

			hasAccess = !!userRetreat;
		}

		// Cache the result for future queries
		await performanceOptimizationService.setCachedRetreatAccess(userId, retreatId, hasAccess);
		performanceOptimizationService.logCacheOperation(
			'MISS',
			'retreatAccess',
			`${userId}:${retreatId}`,
			false,
		);
		performanceOptimizationService.logCacheOperation(
			'SET',
			'retreatAccess',
			`${userId}:${retreatId}`,
			false,
		);

		return hasAccess;
	}

	public async hasRetreatRole(
		userId: string,
		retreatId: string,
		role: string,
		dataSource?: DataSource,
	): Promise<boolean> {
		// Check retreat role cache first
		const cachedRole = await performanceOptimizationService.getCachedRetreatRole(
			userId,
			retreatId,
			role,
		);
		if (cachedRole !== null) {
			return cachedRole;
		}

		// Check user retreats cache
		const userRetreats = await performanceOptimizationService.getCachedUserRetreats(userId);
		let hasRole = false;

		if (userRetreats) {
			hasRole = userRetreats.some(
				(ur) => ur.retreatId === retreatId && ur.role === role && ur.status === 'active',
			);
		} else {
			// Fallback to database query
			const repos = getRepositories(dataSource);
			const userRetreat = await repos.userRetreat
				.createQueryBuilder('userRetreat')
				.leftJoin('userRetreat.role', 'role')
				.where('userRetreat.userId = :userId', { userId })
				.andWhere('userRetreat.retreatId = :retreatId', { retreatId })
				.andWhere('role.name = :role', { role })
				.andWhere('userRetreat.status = :status', { status: 'active' })
				.getOne();

			hasRole = !!userRetreat;
		}

		// Cache the result for future queries
		await performanceOptimizationService.setCachedRetreatRole(userId, retreatId, role, hasRole);

		return hasRole;
	}

	public async isRetreatCreator(
		userId: string,
		retreatId: string,
		dataSource?: DataSource,
	): Promise<boolean> {
		const repos = getRepositories(dataSource);
		const retreat = await repos.retreat
			.createQueryBuilder('retreat')
			.where('retreat.id = :retreatId', { retreatId })
			.andWhere('retreat.createdBy = :userId', { userId })
			.getOne();

		return !!retreat;
	}

	public async assignRetreatRole(
		userId: string,
		retreatId: string,
		roleId: number,
		invitedBy?: string,
		expiresAt?: Date,
		dataSource?: DataSource,
	): Promise<UserRetreat> {
		const repos = getRepositories(dataSource);

		// PESSIMISTIC CACHE INVALIDATION: Invalidate BEFORE database change
		performanceOptimizationService.invalidateUserRetreatCache(userId);
		performanceOptimizationService.invalidateUserPermissionCache(userId);
		performanceOptimizationService.invalidateRetreatPermissionCache(retreatId);
		performanceOptimizationService.invalidateRetreatAccessCache(userId, retreatId);
		performanceOptimizationService.invalidateUserPermissionsResultCache(userId);

		// Check if assignment already exists
		const existingAssignment = await repos.userRetreat.findOne({
			where: {
				userId,
				retreatId,
				roleId,
			},
		});

		if (existingAssignment) {
			// Update existing assignment
			existingAssignment.status = 'active';
			existingAssignment.invitedBy = invitedBy;
			existingAssignment.invitedAt = new Date();
			existingAssignment.expiresAt = expiresAt;
			return await repos.userRetreat.save(existingAssignment);
		}

		// Create new assignment
		const userRetreat = repos.userRetreat.create({
			userId,
			retreatId,
			roleId,
			invitedBy,
			invitedAt: invitedBy ? new Date() : undefined,
			expiresAt,
			status: 'active',
		});

		return await repos.userRetreat.save(userRetreat);
	}

	public async revokeRetreatRole(
		userId: string,
		retreatId: string,
		roleId: number,
		dataSource?: DataSource,
	): Promise<boolean> {
		// PESSIMISTIC CACHE INVALIDATION: Invalidate BEFORE database change
		performanceOptimizationService.invalidateUserRetreatCache(userId);
		performanceOptimizationService.invalidateUserPermissionCache(userId);
		performanceOptimizationService.invalidateRetreatPermissionCache(retreatId);
		performanceOptimizationService.invalidateRetreatAccessCache(userId, retreatId);
		performanceOptimizationService.invalidateUserPermissionsResultCache(userId);

		const repos = getRepositories(dataSource);
		const result = await repos.userRetreat
			.createQueryBuilder()
			.update(UserRetreat)
			.set({ status: 'revoked' })
			.where('userId = :userId', { userId })
			.andWhere('retreatId = :retreatId', { retreatId })
			.andWhere('roleId = :roleId', { roleId })
			.execute();

		return (result.affected || 0) > 0;
	}

	public async getRetreatInvitations(retreatId: string): Promise<UserRetreat[]> {
		return AppDataSource.getRepository(UserRetreat)
			.createQueryBuilder('userRetreat')
			.leftJoinAndSelect('userRetreat.user', 'user')
			.leftJoinAndSelect('userRetreat.role', 'role')
			.leftJoinAndSelect('userRetreat.inviter', 'inviter')
			.where('userRetreat.retreatId = :retreatId', { retreatId })
			.andWhere('userRetreat.status IN (:...statuses)', { statuses: ['pending', 'active'] })
			.getMany();
	}

	public async expireOverdueInvitations(): Promise<number> {
		const result = await AppDataSource.getRepository(UserRetreat)
			.createQueryBuilder()
			.update(UserRetreat)
			.set({ status: 'expired' })
			.where('expiresAt IS NOT NULL')
			.andWhere('expiresAt < :now', { now: new Date() })
			.andWhere('status = :status', { status: 'active' })
			.execute();

		return result.affected || 0;
	}
}

export const authorizationService = AuthorizationService.getInstance();

/**
 * Boolean core of the retreat-scoped crossing (fix 2026-12-08): verifies the
 * user has access to the retreat, records it on the request, and demands every
 * permission recorded by `requirePermission` guards in the same chain for THIS
 * retreat. Order-independent: whichever guard or helper runs second performs
 * the cross. Does NOT respond — returns false and lets the caller decide the
 * shape of the 403. Used by the route guards (via
 * `crossPermissionsWithRetreat`) and by controller-level helpers that keep
 * their own 403 message.
 *
 * Throws `AiAssistantRefusalError` for an MCP-tool request on a retreat where
 * someone refused the assistant (specs/mcp-server, A8): the refusal must
 * reach the tool with its own message whatever 403 the caller would shape.
 */
export async function checkRetreatPermission(req: any, retreatId: string): Promise<boolean> {
	const userId = (req.user)?.id;;
	if (!userId) {
		return false;
	}
	if (!(await authorizationService.hasRetreatAccess(userId, retreatId))) {
		return false;
	}
	await assertRetreatAllowsAiAssistant(req, retreatId);
	req.checkedRetreatIds = [...new Set([...(req.checkedRetreatIds ?? []), retreatId])];
	for (const requiredPermission of req.requiredPermissions ?? []) {
		const scoped = await authorizationService.hasPermissionInRetreat(
			userId,
			retreatId,
			requiredPermission,
		);
		if (!scoped) {
			console.log(
				`Retreat-scoped permission denied: user ${userId} lacks '${requiredPermission}' for retreat ${retreatId}`,
			);
			return false;
		}
	}
	return true;
}

/**
 * Retreat-scoped crossing for route guards: same as `checkRetreatPermission`,
 * but responds 403 itself.
 */
async function crossPermissionsWithRetreat(
	req: any,
	res: Response,
	retreatId: string,
): Promise<boolean> {
	if (await checkRetreatPermission(req, retreatId)) {
		return true;
	}
	res.status(403).json({ message: 'Forbidden' });
	return false;
}

/**
 * Guard de acceso a retiro para usar DENTRO de un controller, cuando el
 * retreatId no viene en la ruta (viene del body o se deriva del registro
 * cargado por `:id`) y `requireRetreatAccess` no alcanza.
 *
 * Responde 401/403 y devuelve `false` si el usuario no tiene acceso; el
 * controller debe cortar con `if (!(await ensureRetreatAccess(...))) return;`.
 * Superadmin siempre pasa (bypass dentro de `hasRetreatAccess`).
 */
export async function ensureRetreatAccess(
	req: Request,
	res: Response,
	retreatId: string,
): Promise<boolean> {
	const userId = (req.user as any)?.id;
	if (!userId) {
		res.status(401).json({ message: 'No autorizado' });
		return false;
	}
	const hasAccess = await authorizationService.hasRetreatAccess(userId, retreatId);
	if (!hasAccess) {
		res.status(403).json({ message: 'No tienes acceso a este retiro' });
		return false;
	}
	// Crossing with permissions required by route-level guards.
	return await crossPermissionsWithRetreat(req, res, retreatId);
}

/**
 * Guard for a record that lives in MORE THAN ONE retreat at a time — today
 * the participant ficha, which is global and is read per retreat. Meant for
 * controllers, once the record is loaded: answers 401/403 and returns false
 * unless the user has access to at least one of `retreatIds`, with every
 * permission the route-level guards recorded holding in THAT retreat.
 * `contextRetreatId`, when given, must be accessible on its own: it is the
 * retreat the caller asked to read the record from.
 * Superadmin always passes (bypass inside `hasRetreatAccess`).
 */
export async function ensureRetreatAccessAny(
	req: Request,
	res: Response,
	retreatIds: Array<string | null | undefined>,
	contextRetreatId?: string | null,
): Promise<boolean> {
	const userId = (req.user as any)?.id;
	if (!userId) {
		res.status(401).json({ message: 'No autorizado' });
		return false;
	}
	const hasAccess = (retreatId: string) => authorizationService.hasRetreatAccess(userId, retreatId);
	if (contextRetreatId && !(await hasAccess(contextRetreatId))) {
		res.status(403).json({ message: 'No tienes acceso a este retiro' });
		return false;
	}
	const candidates = [...new Set(retreatIds.filter(Boolean) as string[])];
	for (const retreatId of candidates) {
		if (!(await hasAccess(retreatId))) continue;
		return await crossPermissionsWithRetreat(req, res, retreatId);
	}
	res.status(403).json({ message: 'Forbidden' });
	return false;
}

/**
 * Filtra una lista de registros dejando solo los de retiros a los que el usuario
 * tiene acceso. Para lecturas por participante (pagos/deudas) cuyo recurso puede
 * abarcar varios retiros y donde `requireRetreatAccess` (parámetro de ruta) no
 * alcanza. Superadmin recibe todo (bypass dentro de `hasRetreatAccess`).
 *
 * With `permission`, the filter also demands that the permission hold IN that
 * retreat (hasPermissionInRetreat) instead of access alone.
 *
 * With `req`, a call made by an MCP tool on rows of a retreat where someone
 * refused the assistant is rejected instead of filtered (specs/mcp-server, A8).
 */
export async function filterByRetreatAccess<T extends { retreatId: string }>(
	userId: string,
	rows: T[],
	permission?: string,
	req?: any,
): Promise<T[]> {
	const uniqueRetreatIds = [...new Set(rows.map((r) => r.retreatId))];
	const accessible = new Set<string>();
	await Promise.all(
		uniqueRetreatIds.map(async (retreatId) => {
			const allowed = permission
				? await authorizationService.hasPermissionInRetreat(userId, retreatId, permission)
				: await authorizationService.hasRetreatAccess(userId, retreatId);
			if (allowed) {
				accessible.add(retreatId);
			}
		}),
	);
	if (req && isAiAssistantRequest(req)) {
		for (const retreatId of accessible) {
			await assertRetreatAllowsAiAssistant(req, retreatId);
		}
	}
	return rows.filter((r) => accessible.has(r.retreatId));
}

export const requirePermission = (permission: string): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const hasPermission = await authorizationService.hasPermission(req.user.id, permission);

			if (!hasPermission) {
				console.log(`Permission denied: user ${req.user.id} lacks '${permission}'`);
				return res.status(403).json({ message: 'Forbidden' });
			}

			// Retreat-scoped crossing (fix 2026-12-08): the global union only says
			// the user holds the permission SOMEWHERE. If a retreat guard already
			// ran in this chain, the permission must hold in each checked retreat.
			req.requiredPermissions = [...(req.requiredPermissions ?? []), permission];
			for (const checkedRetreatId of req.checkedRetreatIds ?? []) {
				const scoped = await authorizationService.hasPermissionInRetreat(
					req.user.id,
					checkedRetreatId,
					permission,
				);
				if (!scoped) {
					console.log(
						`Retreat-scoped permission denied: user ${req.user.id} lacks '${permission}' in retreat ${checkedRetreatId}`,
					);
					return res.status(403).json({ message: 'Forbidden' });
				}
			}

			next();
		} catch (error) {
			console.error('Permission check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

export const requireRole = (role: string): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const hasRole = await authorizationService.hasRole(req.user.id, role);
			if (!hasRole) {
				return res.status(403).json({ message: 'Forbidden' });
			}

			next();
		} catch (error) {
			console.error('Role check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

/**
 * Require permission with cache bypass for critical operations
 * Use for high-value operations where stale cache is unacceptable
 */
export const requireCriticalPermission = (permission: string): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'No autenticado' });
			}

			const hasPermission = await authorizationService.hasPermissionDirect(req.user.id, permission);

			if (!hasPermission) {
				return res.status(403).json({ message: 'No autorizado' });
			}

			next();
		} catch (error) {
			console.error('Critical permission check error:', error);
			return res.status(500).json({ message: 'Error interno' });
		}
	};
};

export const requireRetreatAccess = (
	retreatIdParam: string = 'retreatId',
	source: 'params' | 'body' | 'query' = 'params',
): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const retreatId =
				source === 'body'
					? req.body?.[retreatIdParam]
					: source === 'query'
						? req.query?.[retreatIdParam]
						: req.params[retreatIdParam];
			if (!retreatId) {
				return res.status(400).json({ message: 'Retreat ID is required' });
			}

			const hasAccess = await authorizationService.hasRetreatAccess(req.user.id, retreatId);

			if (!hasAccess) {
				console.log(`Retreat access denied: user ${req.user.id} for retreat ${retreatId}`);
				return res.status(403).json({ message: 'Forbidden' });
			}

			// Retreat-scoped crossing (fix 2026-12-08): record the protected
			// retreat and demand every permission already recorded by
			// `requirePermission` guards in this chain for THIS retreat.
			if (!(await crossPermissionsWithRetreat(req, res, retreatId))) {
				return;
			}

			next();
		} catch (error) {
			// A refusal is an answer, not a failure (specs/mcp-server, A8).
			if (isAiAssistantRefusal(error)) {
				return next(error);
			}
			console.error('Retreat access check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

export const requireRetreatRole = (role: string, retreatIdParam: string = 'retreatId'): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const retreatId = req.params[retreatIdParam];
			if (!retreatId) {
				return res.status(400).json({ message: 'Retreat ID is required' });
			}

			const hasRole = await authorizationService.hasRetreatRole(req.user.id, retreatId, role);
			if (!hasRole) {
				return res.status(403).json({ message: 'Forbidden' });
			}

			next();
		} catch (error) {
			console.error('Retreat role check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

export const requireRetreatCreator = (retreatIdParam: string = 'retreatId'): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const retreatId = req.params[retreatIdParam];
			if (!retreatId) {
				return res.status(400).json({ message: 'Retreat ID is required' });
			}

			const isCreator = await authorizationService.isRetreatCreator(req.user.id, retreatId);
			const isSuperadmin = await authorizationService.hasRole(req.user.id, 'superadmin');
			if (!isCreator && !isSuperadmin) {
				console.log(`Retreat creator check failed: user ${req.user.id} for retreat ${retreatId}`);
				return res.status(403).json({ message: 'Forbidden' });
			}

			next();
		} catch (error) {
			console.error('Retreat creator check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

export const requireRetreatAccessOrCreator = (
	retreatIdParam: string = 'retreatId',
	source: 'params' | 'body' | 'query' = 'params',
): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const retreatId = req[source]?.[retreatIdParam];
			// A repeated query key arrives as an array; only a single id is valid.
			if (!retreatId || typeof retreatId !== 'string') {
				return res.status(400).json({ message: 'Retreat ID is required' });
			}

			const [hasAccess, isCreator] = await Promise.all([
				authorizationService.hasRetreatAccess(req.user.id, retreatId),
				authorizationService.isRetreatCreator(req.user.id, retreatId),
			]);

			if (!hasAccess && !isCreator) {
				return res.status(403).json({ message: 'Forbidden' });
			}

			// Retreat-scoped crossing (fix 2026-12-08). Only when the user passed
			// via membership: a creator without a user_retreats row keeps the old
			// behavior until the creator exception (S-D1) is decided.
			if (hasAccess && !(await crossPermissionsWithRetreat(req, res, retreatId))) {
				return;
			}

			next();
		} catch (error) {
			if (isAiAssistantRefusal(error)) {
				return next(error);
			}
			console.error('Retreat access/creator check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

export const loadUserPermissions = async (
	req: AuthenticatedRequest,
	_res: Response,
	next: NextFunction,
) => {
	try {
		if (!req.user) {
			return next();
		}

		const userPermissions = await authorizationService.getUserPermissions(req.user.id);
		req.userPermissions = userPermissions.permissions;
		req.userRoles = userPermissions.roles;
		req.userRetreats = userPermissions.retreats;

		next();
	} catch (error) {
		console.error('Error loading user permissions:', error);
		next();
	}
};

// Community-specific authorization middleware
export const requireCommunityAccess = (communityIdParam: string = 'id'): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const communityId = req.params[communityIdParam];

			if (!communityId) {
				return res.status(400).json({ message: 'Community ID is required' });
			}

			// Superadmins bypass community-admin checks (mirrors `getCommunities`
			// in communityService.ts where superadmins see every community).
			const isSuperadmin = await authorizationService.hasRole(req.user.id, 'superadmin');
			if (isSuperadmin) {
				req.communityAdmin = null;
				return next();
			}

			const { CommunityAdmin } = await import('../entities/communityAdmin.entity');

			// Check if user is an active admin of this community
			const adminRecord = await AppDataSource.getRepository(CommunityAdmin).findOne({
				where: {
					communityId,
					userId: req.user.id,
					status: 'active',
				},
			});

			if (!adminRecord) {
				return res.status(403).json({ message: 'Forbidden' });
			}

			// Attach community admin info to request for later use
			req.communityAdmin = adminRecord;

			next();
		} catch (error) {
			console.error('Community access check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

// SECURITY: requireCommunityOwner — solo permite a owner (o superadmin) ejecutar
// operaciones destructivas o de gestión de admins. Un admin invitado NO pasa.
// Usado para: editar/eliminar community, eliminar miembros, invitar/revocar admins.
export const requireCommunityOwner = (communityIdParam: string = 'id'): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}
			const communityId = req.params[communityIdParam];
			if (!communityId) {
				return res.status(400).json({ message: 'Community ID is required' });
			}

			const isSuperadmin = await authorizationService.hasRole(req.user.id, 'superadmin');
			if (isSuperadmin) {
				req.communityAdmin = null;
				return next();
			}

			const { CommunityAdmin } = await import('../entities/communityAdmin.entity');
			const adminRecord = await AppDataSource.getRepository(CommunityAdmin).findOne({
				where: {
					communityId,
					userId: req.user.id,
					status: 'active',
					role: 'owner',
				},
			});

			if (!adminRecord) {
				return res.status(403).json({ message: 'Forbidden — owner role required' });
			}

			req.communityAdmin = adminRecord;
			next();
		} catch (error) {
			console.error('Community owner check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};

// Community meeting authorization middleware - looks up community from meeting ID
export const requireCommunityMeetingAccess = (meetingIdParam: string = 'id'): any => {
	return async (req: any, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				return res.status(401).json({ message: 'Unauthorized' });
			}

			const { CommunityMeeting } = await import('../entities/communityMeeting.entity');
			const meetingId = req.params[meetingIdParam];

			if (!meetingId) {
				return res.status(400).json({ message: 'Meeting ID is required' });
			}

			// Get the meeting to find its community
			const meeting = await AppDataSource.getRepository(CommunityMeeting).findOne({
				where: { id: meetingId },
			});

			if (!meeting) {
				return res.status(404).json({ message: 'Meeting not found' });
			}

			// Superadmins bypass community-admin checks.
			const isSuperadmin = await authorizationService.hasRole(req.user.id, 'superadmin');
			if (isSuperadmin) {
				req.communityAdmin = null;
				next();
				return;
			}

			const { CommunityAdmin } = await import('../entities/communityAdmin.entity');

			// Check if user is an active admin of this meeting's community
			const adminRecord = await AppDataSource.getRepository(CommunityAdmin).findOne({
				where: {
					communityId: meeting.communityId,
					userId: req.user.id,
					status: 'active',
				},
			});

			if (!adminRecord) {
				return res.status(403).json({ message: 'Forbidden' });
			}

			// Attach community admin info to request for later use
			req.communityAdmin = adminRecord;

			next();
		} catch (error) {
			console.error('Community meeting access check error:', error);
			return res.status(500).json({ message: 'Internal server error' });
		}
	};
};
