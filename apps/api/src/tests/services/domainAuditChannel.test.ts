/**
 * M1.5 (specs/mcp-server): MCP writes carry the audit channel and the token id
 * in DomainAuditLog.metadata, sourced from the AsyncLocalStorage context.
 */
import { AppDataSource } from '@/data-source';
import { auditContext } from '@/utils/auditContext';
import { domainAuditService } from '@/services/domainAuditService';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { performanceOptimizationService } from '@/services/performanceOptimizationService';

const getDS = () => (TestDataFactory as any)['testDataSource'];

describe('domainAudit channel mcp (M1.5)', () => {
	beforeAll(async () => {
		await setupTestDatabase();
	});

	afterEach(async () => {
		await clearTestData();
	});

	afterAll(async () => {
		performanceOptimizationService.cleanup();
		await teardownTestDatabase();
	});

	it('stamps channel and apiTokenId into metadata inside an MCP context', async () => {
		await auditContext.run(
			{ userId: 'u-1', channel: 'mcp', apiTokenId: 'tok-1' },
			async () => {
				await domainAuditService.log({
					action: 'participant.update' as any,
					resourceType: 'participant',
					resourceId: 'p-1',
				});
			},
		);
		const row = (
			await getDS().query(`SELECT metadata FROM domain_audit_log ORDER BY createdAt DESC LIMIT 1`)
		)[0];
		const metadata = JSON.parse(row.metadata ?? '{}');
		expect(metadata).toMatchObject({ channel: 'mcp', apiTokenId: 'tok-1' });
	});

	it('keeps metadata untouched outside an MCP context', async () => {
		await auditContext.run({ userId: 'u-2' }, async () => {
			await domainAuditService.log({
				action: 'participant.update' as any,
				resourceType: 'participant',
				resourceId: 'p-2',
				metadata: { from: 'web' },
			});
		});
		const row = (
			await getDS().query(`SELECT metadata FROM domain_audit_log ORDER BY createdAt DESC LIMIT 1`)
		)[0];
		const metadata = JSON.parse(row.metadata ?? '{}');
		expect(metadata.from).toBe('web');
		expect(metadata.channel).toBeUndefined();
	});
});
