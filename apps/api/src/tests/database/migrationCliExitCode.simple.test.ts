/**
 * The deploy aborts before restarting the API when `migration:run` exits with
 * an error, so the exit code is the contract. These checks run the real command
 * with its own chain and database, in a folder under apps/api: vite-node keeps
 * the process open when it loads a file from outside its root.
 */
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import path from 'path';

const apiRoot = path.join(__dirname, '..', '..', '..');
const viteNode = path.join(apiRoot, 'node_modules', 'vite-node', 'dist', 'cli.mjs');
const command = path.join(apiRoot, 'src', 'cli', 'migration-cli.ts');

describe('migration command: a failed migration is an error for whoever called it', () => {
	let dir = '';
	const migration = (timestamp: string, name: string, up: string, down = 'SELECT 1') =>
		writeFileSync(
			path.join(dir, 'src', 'migrations', 'sqlite', `${timestamp}_${name}.ts`),
			`export class ${name}${timestamp} {
	name = '${name}${timestamp}';
	timestamp = '${timestamp}';
	async up(q: { query(sql: string): Promise<unknown> }) { await q.query(\`${up}\`); }
	async down(q: { query(sql: string): Promise<unknown> }) { await q.query(\`${down}\`); }
}
`,
		);
	const run = (...args: string[]) => {
		const result = spawnSync(process.execPath, [viteNode, '--root', apiRoot, command, ...args], {
			cwd: dir,
			encoding: 'utf8',
			timeout: 45_000,
			env: {
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				NODE_ENV: 'production',
				DB_TYPE: 'sqlite',
				DB_DATABASE: path.join(dir, 'database.sqlite'),
			},
		});
		return { status: result.status, output: result.stdout + result.stderr };
	};

	beforeEach(() => {
		dir = mkdtempSync(path.join(apiRoot, '.tmp-migration-cli-'));
		mkdirSync(path.join(dir, 'src', 'migrations', 'sqlite'), { recursive: true });
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('exits 0 when everything ran and when nothing is left', () => {
		migration('20270101000000', 'CreateProbe', 'CREATE TABLE "probe" (id integer)');

		const first = run('run');
		expect(first.output).toContain('CreateProbe executed successfully');
		expect(first.status).toBe(0);

		const second = run('run');
		expect(second.output).toContain('No pending migrations');
		expect(second.status).toBe(0);
	}, 100_000);

	it('exits 1 when one fails, even if the ones after it succeed', () => {
		migration('20270101000000', 'AlterMissing', 'ALTER TABLE "missing" ADD COLUMN "x" varchar');
		migration('20270101000001', 'CreateProbe', 'CREATE TABLE "probe" (id integer)');

		const { status, output } = run('run');
		expect(output).toContain('Failed to run migration AlterMissing');
		expect(output).toContain('CreateProbe executed successfully');
		expect(status).toBe(1);
	}, 100_000);

	it('exits 1 when a revert fails', () => {
		migration('20270101000000', 'CreateProbe', 'CREATE TABLE "probe" (id integer)', 'DROP TABLE "missing"');
		expect(run('run').status).toBe(0);

		const { status, output } = run('revert');
		expect(output).toContain('Failed to revert migration CreateProbe');
		expect(status).toBe(1);
	}, 100_000);
});
