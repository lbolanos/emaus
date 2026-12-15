import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	MigrationChainMissingError,
	locateMigrationChain,
	missingChainIsFatal,
} from '../migration-chain-location';

describe('locateMigrationChain', () => {
	let tmp: string;

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emaus-chain-'));
	});

	afterEach(() => {
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	const folder = (...segments: string[]) => {
		const dir = path.join(tmp, ...segments);
		fs.mkdirSync(dir, { recursive: true });
		return dir;
	};
	/** Creates `<...segments>/migrations/sqlite` with a migration in it; returns the folder that holds it. */
	const withChain = (...segments: string[]) => {
		const chain = folder(...segments, 'migrations', 'sqlite');
		fs.writeFileSync(path.join(chain, '20260101000000_First.js'), '');
		return path.join(tmp, ...segments);
	};
	const locate = (fileDir: string, fromBundle: boolean, cwd: string) =>
		locateMigrationChain({ migrationsPath: './src/migrations/sqlite', fileDir, fromBundle, cwd });

	it('from the bundle: next to the bundle first, whatever folder it was started from', () => {
		const bundle = withChain('apps', 'api', 'dist');
		const elsewhere = folder('somewhere', 'else');
		expect(locate(bundle, true, elsewhere).dir).toBe(path.join(bundle, 'migrations', 'sqlite'));
	});

	it('from the bundle: the working directory when nothing sits next to it', () => {
		const bundle = folder('bundle');
		const api = path.join(withChain('apps', 'api', 'dist'), '..');
		expect(locate(bundle, true, api).dir).toBe(path.join(api, 'dist', 'migrations', 'sqlite'));
	});

	it('from the source tree: the working directory first, then next to the manager', () => {
		const manager = folder('apps', 'api', 'src', 'database');
		const source = withChain('apps', 'api', 'src');
		const expected = path.join(source, 'migrations', 'sqlite');

		expect(locate(manager, false, path.join(source, '..')).dir).toBe(expected);

		// Started from another folder: the old code found nothing here.
		expect(locate(manager, false, folder('somewhere', 'else')).dir).toBe(expected);
	});

	it('nowhere: no directory, and every candidate it looked at', () => {
		const bundle = folder('bundle');
		const elsewhere = folder('somewhere', 'else');
		const found = locate(bundle, true, elsewhere);
		expect(found.dir).toBeNull();
		expect(found.tried).toEqual([
			path.join(bundle, 'migrations', 'sqlite'),
			path.join(elsewhere, 'dist', 'migrations', 'sqlite'),
		]);
	});

	it('a file where the directory should be counts as not finding it', () => {
		const bundle = folder('bundle');
		fs.writeFileSync(path.join(bundle, 'migrations'), 'not a directory');
		expect(locate(bundle, true, folder('elsewhere')).dir).toBeNull();
	});
});

describe('a missing chain', () => {
	it('only stops the start when the database already records migrations', () => {
		expect(missingChainIsFatal(0)).toBe(false);
		expect(missingChainIsFatal(1)).toBe(true);
		expect(missingChainIsFatal(164)).toBe(true);
	});

	it('says where it looked and how much history is behind the database', () => {
		const message = new MigrationChainMissingError(['/a/dist/migrations/sqlite', '/b/dist/migrations/sqlite'], 164, 'migrations').message;
		expect(message).toContain('/a/dist/migrations/sqlite');
		expect(message).toContain('/b/dist/migrations/sqlite');
		expect(message).toContain('164 migrations are already recorded in "migrations"');
		expect(new MigrationChainMissingError(['/a'], 1, 'migrations')).toBeInstanceOf(Error);
	});
});
