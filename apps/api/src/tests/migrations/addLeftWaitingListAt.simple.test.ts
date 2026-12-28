import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { AppDataSource } from '@/data-source';
import { AddLeftWaitingListAtToRetreatParticipants20261227230000 } from '@/migrations/sqlite/20261227230000_AddLeftWaitingListAtToRetreatParticipants';

/** The test DB is synchronized from the entities, so `down()` first to run the real ALTER TABLE. */
describe('AddLeftWaitingListAtToRetreatParticipants20261227230000', () => {
	beforeAll(async () => {
		await setupTestDatabase();
	});
	afterAll(async () => {
		await teardownTestDatabase();
	});
	beforeEach(async () => {
		await clearTestData();
	});

	it('adds an empty column, keeps the rows and can run twice', async () => {
		const retreat = await TestDataFactory.createTestRetreat({});
		await TestDataFactory.createTestParticipant(retreat.id);
		await TestDataFactory.createTestParticipant(retreat.id, { type: 'waiting' } as any);
		const migration = new AddLeftWaitingListAtToRetreatParticipants20261227230000();
		const qr = AppDataSource.createQueryRunner();
		const rows = () => qr.query(`SELECT * FROM "retreat_participants" ORDER BY id`);

		await migration.down(qr);
		await migration.down(qr);
		const before = await rows();
		expect(before).toHaveLength(2);
		expect(before[0]).not.toHaveProperty('leftWaitingListAt');

		await migration.up(qr);
		await migration.up(qr);
		expect(await rows()).toEqual(before.map((row: object) => ({ ...row, leftWaitingListAt: null })));
		await qr.release();
	});
});
