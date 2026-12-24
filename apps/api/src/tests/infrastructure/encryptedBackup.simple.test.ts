/**
 * The database backup that leaves the server is encrypted with a public key,
 * and the app's AWS key can only PUT it (round 6, A-3). These checks run the
 * real backup-db.sh with stand-ins for sqlite3, age and aws, so they need none
 * of them installed: what matters here is what gets uploaded, and that nothing
 * is uploaded when it cannot be encrypted.
 */
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

const root = path.join(__dirname, '..', '..', '..', '..', '..');
const script = path.join(root, 'backup-db.sh');
const source = readFileSync(script, 'utf8');
const PUBLIC_KEY = 'age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';

describe('backup-db.sh: what leaves the server is encrypted', () => {
	let dir = '';
	const at = (...parts: string[]) => path.join(dir, ...parts);
	const stub = (name: string, body: string) => {
		writeFileSync(at('bin', name), `#!/bin/bash\n${body}\n`);
		chmodSync(at('bin', name), 0o755);
	};
	const run = () =>
		spawnSync('bash', [script], {
			encoding: 'utf8',
			env: {
				PATH: `${at('bin')}:/usr/bin:/bin`,
				DB_PATH: at('database.sqlite'),
				BACKUP_DIR: at('backups'),
				RECIPIENT_FILE: at('recipient.txt'),
			},
		});
	const uploads = () => (existsSync(at('uploads')) ? readdirSync(at('uploads')) : []);
	const local = () => readdirSync(at('backups'));

	beforeEach(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), 'emaus-backup-'));
		mkdirSync(at('bin'));
		mkdirSync(at('uploads'));
		writeFileSync(at('database.sqlite'), 'x');
		writeFileSync(at('recipient.txt'), `${PUBLIC_KEY}\n`);
		// `.backup <file>` writes the snapshot.
		stub('sqlite3', 'f="${2#.backup }"; printf "PLAINTEXT-ROWS" > "$f"');
		// age -R <recipients> -o <out> <in>
		stub('age', '[ "$1" = "-R" ] && [ "$3" = "-o" ] || exit 9; printf "ENCRYPTED" > "$4"');
		// aws s3 cp <file> <s3 url> …
		stub('aws', `[ "$1 $2" = "s3 cp" ] || exit 9; cp "$3" "${at('uploads')}/$(basename "$4")"`);
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('uploads only the encrypted copy and keeps the plain one on the server', () => {
		const result = run();
		expect(result.status).toBe(0);
		expect(uploads()).toHaveLength(1);
		expect(uploads()[0]).toMatch(/^emaus_\d{8}_\d{6}\.sqlite\.gz\.age$/);
		expect(readFileSync(at('uploads', uploads()[0]), 'utf8')).toBe('ENCRYPTED');
		expect(local()).toHaveLength(1);
		expect(local()[0]).toMatch(/\.sqlite\.gz$/);
	});

	it.each([
		['there is no public key', () => rmSync(at('recipient.txt'))],
		['the public key file holds something else', () => writeFileSync(at('recipient.txt'), 'AGE-SECRET-KEY-1NOT-A-RECIPIENT\n')],
		['encryption fails', () => stub('age', 'exit 1')],
	])('uploads nothing and fails when %s; the local backup stays', (_case, breakIt) => {
		breakIt();
		const result = run();
		expect(result.status).not.toBe(0);
		expect(uploads()).toHaveLength(0);
		expect(local().filter((name) => name.endsWith('.gz'))).toHaveLength(1);
	});

	it('a failed snapshot is not counted as a backup', () => {
		stub('sqlite3', 'f="${2#.backup }"; : > "$f"; exit 1');
		const result = run();
		expect(result.status).toBe(1);
		expect(result.stdout).toContain('❌');
		expect(local()).toHaveLength(0);
		expect(uploads()).toHaveLength(0);
	});

	it('does not ask S3 for anything the write-only key cannot do', () => {
		expect(source).not.toMatch(/aws s3 rm|delete-object|list-objects|get-object|head-object|aws s3 ls|aws s3 sync/);
	});
});
