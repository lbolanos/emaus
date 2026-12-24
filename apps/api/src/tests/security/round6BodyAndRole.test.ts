/**
 * Round 6 (2026-12-24), the pieces that need no HTTP:
 *
 *  - `pickFields`, the allowlist services use on a request body;
 *  - the mails of user management escape the values they interpolate;
 *  - the default role of every account loses `house:create` (migration);
 *  - the two REST writes that cannot be exercised under jest keep their
 *    allowlist (source guards).
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Role } from '@/entities/role.entity';
import { Permission } from '@/entities/permission.entity';
import { RolePermission } from '@/entities/rolePermission.entity';
import { pickFields } from '@/utils/pickFields';
import { UserManagementMailer } from '@/services/userManagementMailer';
import { RemoveHouseCreateFromRegularRole20261224120000 } from '@/migrations/sqlite/20261224120000_RemoveHouseCreateFromRegularRole';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { getTestDataSource } from '../test-utils/retreatScopeFixture';

const source = (...parts: string[]) => readFileSync(path.join(__dirname, '..', '..', ...parts), 'utf8');

describe('round 6: request bodies, mails and the default role', () => {
	describe('pickFields', () => {
		it('keeps only the listed keys that are present', () => {
			const body = { id: 'other-row', retreatId: 'other-retreat', name: 'x', priority: 0, isActive: false, note: undefined };
			expect(pickFields(body, ['name', 'priority', 'isActive', 'note', 'description'] as const)).toEqual({
				name: 'x',
				priority: 0,
				isActive: false,
			});
		});

		it('does not read inherited keys and survives a body that is not an object', () => {
			const polluted = Object.create({ name: 'inherited' });
			expect(pickFields(polluted, ['name'] as const)).toEqual({});
			expect(pickFields(undefined, ['name'] as const)).toEqual({});
			expect(pickFields('text', ['name'] as const)).toEqual({});
		});
	});

	describe('user management mails', () => {
		const render = (template: string, data: Record<string, unknown>) =>
			(new UserManagementMailer() as any).processTemplate(template, data) as string;

		it('a name with markup arrives as text, not as markup', () => {
			const html = render('<p>Hola {user.displayName}, te invita {inviterName}</p>', {
				user: { displayName: '<a href="https://evil.invalid">click</a>', email: 'a@example.com' },
				inviterName: '<img src=x onerror=alert(1)>',
			});
			expect(html).not.toContain('<a href="https://evil.invalid">');
			expect(html).not.toContain('<img');
			expect(html).toContain('&lt;a href=&quot;https://evil.invalid&quot;&gt;click&lt;/a&gt;');
		});

		it('the link is dropped unless it is http(s), and escaped when it is', () => {
			const template = '<a href="{shareLink}">abrir</a> {invitationUrl}';
			expect(render(template, { shareLink: 'javascript:alert(1)' })).toBe('<a href="">abrir</a> ');
			expect(render(template, { shareLink: 'https://emaus.cc/x?a=1&b="2"' })).toBe(
				'<a href="https://emaus.cc/x?a=1&amp;b=&quot;2&quot;">abrir</a> https://emaus.cc/x?a=1&amp;b=&quot;2&quot;',
			);
		});

		it('a value with `$&` is not read as a replacement pattern', () => {
			expect(render('{inviterName}', { inviterName: 'A $& B' })).toBe('A $&amp; B');
		});
	});

	describe('the default role loses house:create', () => {
		let ds: any;
		let regularRoleId = 0;
		const held = async () =>
			(
				await ds.query(
					`SELECT p.resource || ':' || p.operation AS name FROM role_permissions rp
					 JOIN permissions p ON p.id = rp.permissionId WHERE rp.roleId = ? ORDER BY name`,
					[regularRoleId],
				)
			).map((row: any) => row.name);

		beforeAll(async () => {
			await setupTestDatabase();
			await clearTestData();
			ds = getTestDataSource();
			regularRoleId = (await ds.getRepository(Role).save(ds.getRepository(Role).create({ name: 'regular', description: 'r6' }))).id;
			const adminRoleId = (await ds.getRepository(Role).save(ds.getRepository(Role).create({ name: 'admin', description: 'r6' }))).id;
			for (const [resource, operation] of [
				['house', 'create'],
				['house', 'read'],
				['retreat', 'read'],
			]) {
				const permission = await ds.getRepository(Permission).save(ds.getRepository(Permission).create({ resource, operation }));
				for (const roleId of [regularRoleId, adminRoleId]) {
					await ds.getRepository(RolePermission).save(ds.getRepository(RolePermission).create({ roleId, permissionId: permission.id }));
				}
			}
		});
		afterAll(async () => {
			await teardownTestDatabase();
		});

		it('up removes it from `regular` only, twice without error, and down puts it back', async () => {
			const migration = new RemoveHouseCreateFromRegularRole20261224120000();
			const runner = ds.createQueryRunner();
			try {
				expect(await held()).toEqual(['house:create', 'house:read', 'retreat:read']);
				await migration.up(runner);
				await migration.up(runner);
				expect(await held()).toEqual(['house:read', 'retreat:read']);
				const adminKeeps = await ds.query(
					`SELECT count(*) AS n FROM role_permissions rp JOIN roles r ON r.id = rp.roleId
					 JOIN permissions p ON p.id = rp.permissionId
					 WHERE r.name = 'admin' AND p.resource = 'house' AND p.operation = 'create'`,
				);
				expect(Number(adminKeeps[0].n)).toBe(1);
				await migration.down(runner);
				await migration.down(runner);
				expect(await held()).toEqual(['house:create', 'house:read', 'retreat:read']);
			} finally {
				await runner.release();
			}
		});
	});

	describe('REST writes that jest cannot drive keep their allowlist', () => {
		it('inscription (history) writes pick their fields from the body', () => {
			const controller = source('controllers', 'retreatParticipantController.ts');
			expect(controller).toContain('createHistoryEntry(pickFields(req.body, HISTORY_CREATE_FIELDS)');
			expect(controller).toContain('updateHistoryEntry(id, pickFields(req.body, HISTORY_UPDATE_FIELDS)');
			const fields = /const HISTORY_UPDATE_FIELDS = \[([^\]]+)\]/.exec(controller)?.[1] ?? '';
			for (const forbidden of ['id', 'retreatId', 'participantId', 'userId', 'tableId', 'isCancelled', 'type']) {
				expect(fields).not.toContain(`'${forbidden}'`);
			}
		});

		it('pre-retreat task writes hand the controller the parsed body (schemas omit id and retreatId)', () => {
			const routes = source('routes', 'retreatPreRetreatTaskRoutes.ts');
			expect(routes).toContain('validateRequest(CreateRetreatPreRetreatTaskSchema, { assignParsedBody: true })');
			expect(routes).toContain('validateRequest(UpdateRetreatPreRetreatTaskSchema, { assignParsedBody: true })');
		});
	});
});
