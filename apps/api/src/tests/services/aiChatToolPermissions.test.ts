/**
 * S3 (fix 2026-12-08): every gated chat tool demands the retreat-scoped
 * permission of its equivalent REST route via hasPermissionInRetreat, BEFORE
 * any write happens.
 *
 * The service and data-source mocks exist so every tool can reach its gate:
 * tools that load a resource first (tables, participants, beds) get a fixture
 * from the mock, then the gate rejects. Nothing here needs a database.
 */
jest.mock('@/data-source', () => ({
	AppDataSource: {
		getRepository: () => ({
			findOne: jest.fn().mockResolvedValue({ id: 'bed-1', retreatId: 'r-1', participantId: null }),
			find: jest.fn().mockResolvedValue([]),
		}),
		transaction: jest.fn(),
		query: jest.fn().mockResolvedValue([]),
	},
	DataSource: class {},
}));
jest.mock('@/services/tableMesaService', () => ({
	findTablesByRetreatId: jest.fn(),
	findTableById: jest.fn(),
	assignWalkerToTable: jest.fn(),
	unassignWalkerFromTable: jest.fn(),
	assignLeaderToTable: jest.fn(),
	unassignLeaderFromTable: jest.fn(),
}));
jest.mock('@/services/inventoryService', () => ({
	getRetreatInventory: jest.fn(),
	getInventoryAlerts: jest.fn(),
	findInventoryItem: jest.fn(),
	updateRetreatInventory: jest.fn(),
	addCustomItemToRetreat: jest.fn(),
}));
jest.mock('@/services/participantService', () => ({
	findAllParticipants: jest.fn().mockResolvedValue([]),
	findParticipantById: jest.fn().mockResolvedValue({ id: 'p-1', retreatId: 'r-1' }),
}));

import { authorizationService } from '@/middleware/authorization';
import { buildChatTools } from '@/services/aiChatService';
import * as tableMesaService from '@/services/tableMesaService';
import * as inventoryService from '@/services/inventoryService';

// tool name → permission of the equivalent REST route (plan S3 table)
const GATED: Array<[string, string]> = [
	['listParticipants', 'participant:list'],
	['searchParticipants', 'participant:list'],
	['findByIdOnRetreat', 'participant:list'],
	['getBirthdaysDuringRetreat', 'participant:list'],
	['getParticipantDetails', 'participant:read'],
	['getPalancasStatus', 'participant:read'],
	['getRetreatDetails', 'retreat:read'],
	['getPaymentSummary', 'payment:read'],
	['getTableAssignments', 'table:list'],
	['getInventory', 'retreatInventory:read'],
	['getInventoryAlerts', 'retreatInventory:read'],
	['findInventoryItem', 'retreatInventory:read'],
	['updateInventoryQuantity', 'retreatInventory:update'],
	['addCustomInventoryItem', 'retreatInventory:create'],
	['getResponsibilities', 'responsability:list'],
	['getRetreatBeds', 'house:read'],
	['assignWalkerToTableTool', 'table:update'],
	['unassignWalkerFromTableTool', 'table:update'],
	['moveWalkerToTable', 'table:update'],
	['assignLeaderToTableTool', 'table:update'],
	['unassignLeaderFromTableTool', 'table:update'],
	['assignParticipantToBed', 'house:update'],
	['moveParticipantToBed', 'house:update'],
];

describe('chat tool permission gate (S3)', () => {
	let deny: jest.SpyInstance;

	beforeEach(() => {
		deny = jest.spyOn(authorizationService, 'hasPermissionInRetreat').mockResolvedValue(false);
		(tableMesaService.findTableById as jest.Mock).mockResolvedValue({ id: 't-1', retreatId: 'r-1' });
	});

	afterEach(() => {
		jest.clearAllMocks();
		jest.restoreAllMocks();
	});

	it('buildChatTools exposes all 23 gated tools', () => {
		const tools = buildChatTools('user-1') as Record<string, { execute?: unknown }>;
		for (const [name] of GATED) {
			expect(tools[name]?.execute).toBeDefined();
		}
	});

	it('every gated tool rejects with the permission message before mutating anything', async () => {
		const tools = buildChatTools('user-1') as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
		for (const [name] of GATED) {
			await expect(tools[name].execute({})).rejects.toThrow('No tienes permiso');
		}
	});

	it('the gate asks for the tool permission on the requested retreat', async () => {
		const tools = buildChatTools('user-1') as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
		await expect(tools.getTableAssignments.execute({ retreatId: 'r-9' })).rejects.toThrow('No tienes permiso');
		expect(deny).toHaveBeenCalledWith('user-1', 'r-9', 'table:list');
	});

	it('a denied table write never reaches the service', async () => {
		const tools = buildChatTools('user-1') as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
		await expect(
			tools.assignWalkerToTableTool.execute({ tableId: 't-1', participantId: 'p-1' }),
		).rejects.toThrow('No tienes permiso');
		expect(tableMesaService.assignWalkerToTable).not.toHaveBeenCalled();
	});

	it('a denied inventory write never reaches the service', async () => {
		const tools = buildChatTools('user-1') as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
		await expect(
			tools.updateInventoryQuantity.execute({ retreatId: 'r-1', retreatInventoryId: 'i-1', quantity: 2 }),
		).rejects.toThrow('No tienes permiso');
		expect(inventoryService.updateRetreatInventory).not.toHaveBeenCalled();
	});

	it('a denied bed write never reaches its repository write', async () => {
		const tools = buildChatTools('user-1') as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
		await expect(
			tools.assignParticipantToBed.execute({ bedId: 'bed-1', participantId: 'p-1' }),
		).rejects.toThrow('No tienes permiso');
	});

	it('with the permission granted, the tool passes the gate and calls its service', async () => {
		deny.mockResolvedValue(true);
		(tableMesaService.assignWalkerToTable as jest.Mock).mockResolvedValue({
			id: 't-1',
			name: 'Mesa 1',
			walkers: [{ id: 'p-1' }],
		});
		const tools = buildChatTools('user-1') as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
		const result = (await tools.assignWalkerToTableTool.execute({
			tableId: 't-1',
			participantId: 'p-1',
		})) as { success?: boolean };
		expect(result.success).toBe(true);
		expect(tableMesaService.assignWalkerToTable).toHaveBeenCalledWith('t-1', 'p-1');
	});
});
