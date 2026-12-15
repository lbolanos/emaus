/**
 * END-TO-END: the REAL bundle refuses to start when its migration files are
 * missing on a database that already records migrations — with
 * MIGRATIONS_WARN_ONLY=true, which is how production runs and which lets
 * every other failed verification through.
 *
 * Until 2026-12-14 the verifier took a missing chain as "nothing pending".
 * A harness server came up that way on a database with 85 of the 164
 * migrations and answered /api/health; its tests then failed with "no column
 * named specialCase". In production that is new code on an old schema, and
 * nothing says so.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	freePort,
	launchBundle,
	listMigrations,
	logOf,
	snapshotDatabase,
	startHarnessApi,
	stopBundle,
	waitForHealth,
	HarnessApi,
	LaunchedBundle,
} from '../mcp/helpers/harness';
import { readRow } from '../mcp/helpers/harnessSeed';

jest.setTimeout(300_000);

describe('the real bundle without its migrations', () => {
	let api: HarnessApi;
	let scratch: string;
	let migrated: string;
	let launched: LaunchedBundle | undefined;
	let chain: string;

	beforeAll(async () => {
		// The whole chain applied on an empty database; a copy of it is what
		// the other boots run against.
		api = await startHarnessApi();
		scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'emaus-api-chain-'));
		migrated = path.join(scratch, 'migrated.sqlite');
		await snapshotDatabase(api.dbFile, migrated);
		chain = path.join(api.root, 'dist', 'migrations');
		// The harness server is stopped; its private copy of the bundle is
		// reused below, once without the migrations and once with them.
		await api.stop(true);
	});

	afterEach(async () => {
		if (launched) {
			await stopBundle(launched);
			launched = undefined;
		}
	});

	afterAll(async () => {
		if (launched) await stopBundle(launched);
		if (api) fs.rmSync(api.root, { recursive: true, force: true });
		if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
	});

	it('refuses to start on a database that records migrations, even with MIGRATIONS_WARN_ONLY', async () => {
		const recorded = readRow(migrated, 'SELECT COUNT(*) AS count FROM migrations').count;
		expect(recorded).toBe(listMigrations().length);

		fs.renameSync(chain, `${chain}.taken-away`);
		try {
			launched = launchBundle(api.root, { port: await freePort(), dbFile: migrated, mcpEnabled: false, warnOnly: true });
			expect(await launched.exited).toBe(1);
		} finally {
			fs.renameSync(`${chain}.taken-away`, chain);
		}

		const log = logOf(launched);
		expect(log).toContain('Migration files not found');
		expect(log).toContain(`${recorded} migrations are already recorded`);
		expect(log).toContain('Shutting down');
		expect(log).not.toContain('All migrations are up to date');
		// It stopped before touching anything: the database is as it was.
		expect(readRow(migrated, 'SELECT COUNT(*) AS count FROM migrations').count).toBe(recorded);
	});

	it('comes up on that same database as soon as the migrations are back', async () => {
		const port = await freePort();
		launched = launchBundle(api.root, { port, dbFile: migrated, mcpEnabled: true, warnOnly: true });
		expect(await waitForHealth(`http://127.0.0.1:${port}/api/health`, launched, port)).toBe(true);

		await stopBundle(launched);
		const log = logOf(launched);
		expect(log).toContain('All migrations are up to date');
		expect(log).not.toContain('Migration files not found');
	});
});
