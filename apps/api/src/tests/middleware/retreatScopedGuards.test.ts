/**
 * Guards cross the required permission with the retreat they protect
 * (fix 2026-12-08, phase S2a).
 *
 * Contract: `requirePermission(p)` records `p` on the request and, for every
 * retreat already checked by a retreat guard in the same chain, demands
 * `hasPermissionInRetreat`. `requireRetreatAccess` /
 * `requireRetreatAccessOrCreator` / `ensureRetreatAccess` record the retreat
 * and cross it with every permission recorded so far. Order must not matter.
 *
 * `authorizationService` is spied; the service logic itself is covered by
 * retreatScopedPermissions.test.ts.
 */
import {
	requirePermission,
	requireRetreatAccess,
	requireRetreatAccessOrCreator,
	ensureRetreatAccess,
	authorizationService,
} from '@/middleware/authorization';

function mockRes() {
	const res: any = { statusCode: 200, body: undefined };
	res.status = jest.fn((code: number) => {
		res.statusCode = code;
		return res;
	});
	res.json = jest.fn((body: any) => {
		res.body = body;
		return res;
	});
	return res;
}

function mockReq(retreatId: string, source: 'params' | 'body' | 'query' = 'params') {
	return { user: { id: 'user-1' }, params: { retreatId }, body: { retreatId }, query: { retreatId }, source } as any;
}

/**
 * Runs a guard chain the way Express would: each guard gets its own `next`
 * (calling it means "go on to the next guard"). The chain is complete only if
 * the LAST guard called its next without any 403.
 */
async function runChain(
	chain: Array<(req: any, res: any, next: any) => Promise<unknown>>,
	req: any,
	res: any,
): Promise<jest.fn[]> {
	const nexts = chain.map(() => jest.fn());
	for (let i = 0; i < chain.length; i++) {
		await chain[i](req, res, nexts[i]);
	}
	return nexts;
}

describe('retreat-scoped guards', () => {
	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('permission held in the requested retreat passes, in both guard orders', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(true);
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(true);

		for (const order of ['perm-first', 'retreat-first'] as const) {
			const res = mockRes();
			const chain =
				order === 'perm-first'
					? [requirePermission('table:update'), requireRetreatAccess('retreatId')]
					: [requireRetreatAccess('retreatId'), requirePermission('table:update')];
			const nexts = await runChain(chain, mockReq('retreat-1'), res);
			for (const next of nexts) expect(next).toHaveBeenCalled();
			expect(res.status).not.toHaveBeenCalled();
		}
	});

	it('permission held only in ANOTHER retreat: the chain stops with 403, in both guard orders', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(false);
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(true);

		for (const order of ['perm-first', 'retreat-first'] as const) {
			const res = mockRes();
			const chain =
				order === 'perm-first'
					? [requirePermission('table:update'), requireRetreatAccess('retreatId')]
					: [requireRetreatAccess('retreatId'), requirePermission('table:update')];
			const nexts = await runChain(chain, mockReq('retreat-2'), res);
			// The last guard must be the one that denied.
			expect(nexts[nexts.length - 1]).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(403);
		}
	});

	it('no retreat access: 403 before any permission question', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		const inRetreat = jest.spyOn(authorizationService, 'hasPermissionInRetreat');
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(false);

		const res = mockRes();
		const chain = [requirePermission('table:update'), requireRetreatAccess('retreatId')];
		const nexts = await runChain(chain, mockReq('retreat-3'), res);

		expect(nexts[nexts.length - 1]).not.toHaveBeenCalled();
		expect(res.status).toHaveBeenCalledWith(403);
		expect(inRetreat).not.toHaveBeenCalled();
	});

	it('superadmin passes the crossing', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(true);
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(true);

		const res = mockRes();
		const chain = [requirePermission('table:update'), requireRetreatAccess('retreatId')];
		const nexts = await runChain(chain, mockReq('retreat-4'), res);

		for (const next of nexts) expect(next).toHaveBeenCalled();
		expect(res.status).not.toHaveBeenCalled();
	});

	it('two requirePermission guards: both are crossed against the retreat', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		const inRetreat = jest
			.spyOn(authorizationService, 'hasPermissionInRetreat')
			.mockImplementation(async (_u: string, _r: string, permission: string) => permission === 'table:read');
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(true);

		const res = mockRes();
		const chain = [
			requirePermission('table:read'),
			requirePermission('table:update'),
			requireRetreatAccess('retreatId'),
		];
		const nexts = await runChain(chain, mockReq('retreat-5'), res);

		expect(nexts[nexts.length - 1]).not.toHaveBeenCalled();
		expect(res.status).toHaveBeenCalledWith(403);
		expect(inRetreat).toHaveBeenCalledWith('user-1', 'retreat-5', 'table:update');
	});

	it('retreat guard source: body and query are crossed too', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		const inRetreat = jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(false);
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(true);

		for (const source of ['body', 'query'] as const) {
			const res = mockRes();
			const chain = [requirePermission('payment:create'), requireRetreatAccess('retreatId', source)];
			const nexts = await runChain(chain, mockReq('retreat-6', source), res);
			expect(nexts[nexts.length - 1]).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(403);
			expect(inRetreat).toHaveBeenCalledWith('user-1', 'retreat-6', 'payment:create');
		}
	});

	it('ensureRetreatAccess records the retreat and crosses recorded permissions', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(false);
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(true);

		const req = mockReq('retreat-7');
		const res = mockRes();
		const next = jest.fn();
		await requirePermission('table:update')(req, res, next);
		const ok = await ensureRetreatAccess(req, res, 'retreat-7');

		expect(ok).toBe(false);
		expect(res.status).toHaveBeenCalledWith(403);
	});

	it('creator without membership keeps the old behavior (S-D1 pending): no crossing for creators', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		const inRetreat = jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(false);
		jest.spyOn(authorizationService, 'hasRetreatAccess').mockResolvedValue(false);
		jest.spyOn(authorizationService, 'isRetreatCreator').mockResolvedValue(true);

		const next = jest.fn();
		const res = mockRes();
		await requirePermission('retreat:update')(mockReq('retreat-8'), res, next);
		await requireRetreatAccessOrCreator('retreatId')(mockReq('retreat-8'), res, next);

		expect(next).toHaveBeenCalled();
		expect(inRetreat).not.toHaveBeenCalled();
	});

	it('a retreat-less permission check keeps the global union behavior', async () => {
		jest.spyOn(authorizationService, 'hasPermission').mockResolvedValue(true);
		const inRetreat = jest.spyOn(authorizationService, 'hasPermissionInRetreat');

		const next = jest.fn();
		const res = mockRes();
		await requirePermission('house:list')({ user: { id: 'user-1' } } as any, res, next);

		expect(next).toHaveBeenCalled();
		expect(inRetreat).not.toHaveBeenCalled();
	});
});
