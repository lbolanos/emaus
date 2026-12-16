/**
 * A8 (specs/mcp-server): who refused the AI assistant and what the guard does
 * with it, on the real test database. The tools themselves are exercised
 * against the real bundle in tests/mcp/optOut.setup.test.ts.
 */
import type { Request } from 'express';
import { AppDataSource } from '@/data-source';
import { Participant } from '@/entities/participant.entity';
import { Retreat } from '@/entities/retreat.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { updateParticipant } from '@/services/participantService';
import {
	AiAssistantRefusalError,
	assertRetreatAllowsAiAssistant,
	countAiAssistantRefusals,
	countAiAssistantRefusalsByRetreat,
} from '@/services/aiAssistantService';

const participants = () => AppDataSource.getRepository(Participant);
const storedFlag = async (participantId: string) => (await participants().findOneByOrFail({ id: participantId })).aiAssistantOptOut;

/** What bearerAuth leaves on a REST call made by an MCP tool. */
const toolRequest = () => ({ mcpAuth: { tokenId: 't-1', scopes: ['emaus:write'], rawToken: 'x', fromTools: true } }) as unknown as Request;
/** A browser session, and the MCP transport itself: never a tool call. */
const otherRequests = () =>
	[
		{},
		{ user: { id: 'u-1' } },
		{ mcpAuth: { tokenId: 't-1', scopes: [], rawToken: 'x' } },
	].map((req) => req as unknown as Request);

describe('aiAssistantService (A8)', () => {
	let retreat: Retreat;
	let otherRetreat: Retreat;
	let personId: string;

	beforeAll(async () => {
		await setupTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		retreat = await TestDataFactory.createTestRetreat();
		otherRetreat = await TestDataFactory.createTestRetreat();
		personId = (await TestDataFactory.createTestParticipant(retreat.id)).id;
		// The same person serves in a second retreat (the per-retreat overlay row).
		await AppDataSource.getRepository(RetreatParticipant).save({
			participantId: personId,
			retreatId: otherRetreat.id,
			roleInRetreat: 'server',
			type: 'server',
			isCancelled: false,
		});
	});

	afterAll(async () => {
		const { performanceOptimizationService } = await import('@/services/performanceOptimizationService');
		performanceOptimizationService.cleanup();
		await teardownTestDatabase();
	});

	it('nobody refused: the counts are zero and the guard lets every request through', async () => {
		expect(await countAiAssistantRefusals(retreat.id)).toBe(0);
		expect([...(await countAiAssistantRefusalsByRetreat([retreat.id, otherRetreat.id]))]).toEqual([]);
		await expect(assertRetreatAllowsAiAssistant(toolRequest(), retreat.id)).resolves.toBeUndefined();
	});

	it('the participant form sets the refusal through the usual update, and it reaches every retreat the person is in', async () => {
		await updateParticipant(personId, { aiAssistantOptOut: true, contextRetreatId: retreat.id });
		expect(await storedFlag(personId)).toBe(true);

		expect(await countAiAssistantRefusals(retreat.id)).toBe(1);
		expect(await countAiAssistantRefusals(otherRetreat.id)).toBe(1);
		const byRetreat = await countAiAssistantRefusalsByRetreat([retreat.id, otherRetreat.id, 'retreat-without-refusals']);
		expect(Object.fromEntries(byRetreat)).toEqual({ [retreat.id]: 1, [otherRetreat.id]: 1 });

		await expect(assertRetreatAllowsAiAssistant(toolRequest(), retreat.id)).rejects.toMatchObject({
			name: 'AiAssistantRefusalError',
			status: 403,
			code: 'AI_ASSISTANT_OPT_OUT',
			retreatId: retreat.id,
			count: 1,
			message: expect.stringContaining('una persona pidió'),
		});
	});

	it('only a tool call is stopped: the web and the MCP transport keep working', async () => {
		await updateParticipant(personId, { aiAssistantOptOut: true });
		for (const req of otherRequests()) {
			await expect(assertRetreatAllowsAiAssistant(req, retreat.id)).resolves.toBeUndefined();
		}
		// Nor does the guard invent a retreat.
		await expect(assertRetreatAllowsAiAssistant(toolRequest(), undefined)).resolves.toBeUndefined();
	});

	it('the refusal leaves through the same update, and the retreat is open again', async () => {
		await updateParticipant(personId, { aiAssistantOptOut: true });
		await updateParticipant(personId, { aiAssistantOptOut: false });
		expect(await storedFlag(personId)).toBe(false);
		await expect(assertRetreatAllowsAiAssistant(toolRequest(), retreat.id)).resolves.toBeUndefined();
	});

	it('a deleted ficha has nothing left to refuse', async () => {
		await updateParticipant(personId, { aiAssistantOptOut: true });
		await participants().update({ id: personId }, { dataDeletedAt: new Date() });
		expect(await countAiAssistantRefusals(retreat.id)).toBe(0);
	});

	it('two refusals read as plural, and the same person is not counted twice in one retreat', async () => {
		const second = await TestDataFactory.createTestParticipant(retreat.id);
		await AppDataSource.getRepository(RetreatParticipant).save({ participantId: second.id, retreatId: retreat.id, roleInRetreat: 'walker', type: 'walker', isCancelled: false });
		await updateParticipant(personId, { aiAssistantOptOut: true });
		await updateParticipant(second.id, { aiAssistantOptOut: true });
		// The first person is both the primary retreat and an overlay member away.
		expect(await countAiAssistantRefusals(retreat.id)).toBe(2);
		const error = new AiAssistantRefusalError(retreat.id, 2);
		expect(error.message).toContain('2 personas pidieron');
	});
});
