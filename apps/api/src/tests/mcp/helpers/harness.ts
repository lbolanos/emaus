/**
 * E2E harness for the MCP server (specs/mcp-server): the REAL API bundle
 * (dist/index.js) as a child process, on a scratch sqlite file built from
 * EMPTY by the real migrations, under an explicit environment (no .env is
 * loaded) and with fictional data seeded by the harness itself. Nothing here
 * depends on a developer database, so the run is the same locally and in CI.
 *
 *   startHarnessApi() → { base, dbFile, root, child, stop() }
 *
 * The pieces are exported for suites that need a boot of their own (a
 * bundle with something taken away, a database prepared beforehand):
 * prepareHarnessRoot, launchBundle, stopBundle, snapshotDatabase, freePort,
 * waitForHealth.
 */
import { ChildProcess, spawn, spawnSync } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { TOKEN_PREFIX } from '@/services/apiTokenService';

export const API_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const MIGRATIONS_DIR = path.join(API_ROOT, 'src', 'migrations', 'sqlite');
const DIST_DIR = path.join(API_ROOT, 'dist');
const BOOT_TIMEOUT_MS = 120_000;

/**
 * Every harness of this checkout builds into the same apps/api/dist, and jest
 * may run the harness suites side by side (the pre-push hook does: it runs
 * jest without `--detectOpenHandles`, which is what keeps the others in
 * line). Passed on 2026-12-14 in the pre-push run, like this: harness B
 * booted while harness A rebuilt dist, the bundle did not find its migrations
 * directory for a moment, its verifier took that as "nothing pending", and B
 * came up on a database with 85 of the 163 migrations.
 *
 * So: one build at a time (a lock directory in the temp dir, atomic to
 * create), and each harness runs from a PRIVATE COPY of what it built, with
 * that copy's folder as its working directory. The bundle resolves its
 * migrations (and a few seed files) against the working directory, so a
 * private copy alone would not do: nobody can rebuild under a running
 * harness.
 */
const LOCK_DIR = path.join(
	os.tmpdir(),
	`emaus-mcp-harness-${createHash('sha1').update(API_ROOT).digest('hex').slice(0, 12)}.lock`,
);
const LOCK_WAIT_MS = 10 * 60_000;
/** Older than that, the lock was left by a run that died. */
const STALE_LOCK_MS = 10 * 60_000;

async function withBuildLock<T>(critical: () => T): Promise<T> {
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			fs.mkdirSync(LOCK_DIR);
			break;
		} catch (error: any) {
			if (error.code !== 'EEXIST') throw error;
			const age = Date.now() - fs.statSync(LOCK_DIR).mtimeMs;
			if (age > STALE_LOCK_MS) {
				// Renaming takes a stale lock from exactly one of the waiters:
				// removing it outright would also remove a fresh one.
				try {
					const gone = `${LOCK_DIR}.stale.${process.pid}`;
					fs.renameSync(LOCK_DIR, gone);
					fs.rmSync(gone, { recursive: true, force: true });
				} catch {
					// Somebody else took it: fall through and look again.
				}
				continue;
			}
			if (Date.now() > deadline) {
				throw new Error(`another harness has held the build lock for more than ${LOCK_WAIT_MS / 60_000} minutes`);
			}
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
	}
	try {
		return await critical();
	} finally {
		fs.rmSync(LOCK_DIR, { recursive: true, force: true });
	}
}

/**
 * Builds dist/ from the current source (a stale bundle would test stale
 * code), takes a private copy of it under a scratch folder, links next to it
 * what the bundle looks up around itself, and gives `mutateRoot` the chance
 * to take something away from the copy before anything runs from it.
 * Returns the folder to run from.
 */
export async function prepareHarnessRoot(options: Pick<HarnessOptions, 'mutateRoot'> = {}): Promise<string> {
	const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emaus-mcp-harness-'));
	try {
		await withBuildLock(() => {
			const run = spawnSync('pnpm', ['run', 'build'], { cwd: API_ROOT, encoding: 'utf8' });
			if (run.status !== 0 || !fs.existsSync(path.join(DIST_DIR, 'index.js'))) {
				throw new Error(`api build failed (exit ${run.status}):\n${(run.stderr || run.stdout).slice(-3000)}`);
			}
			fs.cpSync(DIST_DIR, path.join(scratchDir, 'dist'), { recursive: true });
			// Node resolves packages from the bundle's own folder upwards, and the
			// bundle reads the seed files of `src/` against its working directory.
			for (const entry of ['node_modules', 'src']) {
				fs.symlinkSync(path.join(API_ROOT, entry), path.join(scratchDir, entry), 'dir');
			}
			return scratchDir;
		});
	} catch (error) {
		fs.rmSync(scratchDir, { recursive: true, force: true });
		throw error;
	}
	options.mutateRoot?.(scratchDir);
	return scratchDir;
}

/**
 * Migrations bound to rows of the production lineage: each one throws on a
 * database that never held that data, so the chain cannot be replayed from
 * empty. The harness records these as applied without running them. Any
 * OTHER migration that fails on an empty database fails the harness.
 */
export const DATA_BOUND_MIGRATIONS = ['AssignSanAgustinTables', 'FixBuenDespachoPalancasSequence'];

export interface MigrationFile {
	name: string;
	timestamp: string;
}

export interface HarnessApi {
	base: string;
	dbFile: string;
	/** The private folder the bundle runs from: its copy of dist, the database and the log. */
	root: string;
	child: ChildProcess;
	/** Everything the bundle wrote to stdout and stderr since it booted. */
	logFile: string;
	skippedMigrations: string[];
	/** Stops the bundle and deletes its folder, unless asked to keep the files. */
	stop(keepFiles?: boolean): Promise<void>;
}

export interface HarnessOptions {
	/** `MCP_ENABLED` for the bundle; on unless said otherwise. */
	mcpEnabled?: boolean;
	/**
	 * Run with the rate limiters ACTIVE. Off by default: the suites would be
	 * slow and would trip the ceilings; limits.setup.test.ts turns them on.
	 */
	rateLimits?: boolean;
	/** `MIGRATIONS_WARN_ONLY=true`, as production runs: a failed verification must not stop the boot. */
	warnOnly?: boolean;
	/** Runs on the private copy before anything is booted from it: to take something away from it. */
	mutateRoot?: (root: string) => void;
}

/** A bundle started by `launchBundle`, with the promise of how it ends. */
export interface LaunchedBundle {
	child: ChildProcess;
	/** The exit code, or null when the process was killed by a signal. */
	exited: Promise<number | null>;
	logFile: string;
	/** How many bytes the log had when this bundle started: what follows is its own. */
	logFrom: number;
	closeLog(): void;
}

export interface LaunchSettings {
	port: number;
	dbFile: string;
	mcpEnabled?: boolean;
	rateLimits?: boolean;
	warnOnly?: boolean;
}

export function listMigrations(): MigrationFile[] {
	return fs
		.readdirSync(MIGRATIONS_DIR)
		.filter((file) => file.endsWith('.ts'))
		.sort()
		.map((file) => {
			const [, timestamp, name] = file.match(/^(\d{14})_(.+)\.ts$/) ?? [];
			return { timestamp, name: name.replace(/_/g, ' ') };
		});
}

/** The first migration file without a row in `migrations` (compared by name, like the verifier). */
function firstUnapplied(dbFile: string, migrations: MigrationFile[]): MigrationFile | undefined {
	if (!fs.existsSync(dbFile)) return migrations[0];
	const db = new Database(dbFile, { readonly: true });
	try {
		const table = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migrations'`).get();
		if (!table) return migrations[0];
		const applied = new Set(db.prepare('SELECT name FROM migrations').all().map((row: any) => row.name));
		return migrations.find((migration) => !applied.has(migration.name));
	} finally {
		db.close();
	}
}

function markApplied(dbFile: string, migration: MigrationFile): void {
	const db = new Database(dbFile);
	try {
		db.prepare(
			"INSERT INTO migrations (name, timestamp, executed_at, execution_time) VALUES (?, ?, datetime('now'), 0)",
		).run(migration.name, migration.timestamp);
	} finally {
		db.close();
	}
}

/**
 * A free port BELOW the ephemeral range, for the bundle to listen on. The
 * ephemeral allocator can hand out a port another process already listens on
 * (see test-utils/testServer.ts); the child would then fail to bind and the
 * harness would report a boot failure.
 *
 * The probe binds the way the bundle does (any interface). Probing on
 * 127.0.0.1 is not enough: on macOS a second harness server in the same
 * process got the FIRST one's port — the probe bound, the child then failed,
 * and the first server answered the health check for it.
 *
 * The range is disjoint from `listenForTests`'s (25000 and up): that one
 * keys on the worker's pid and this one used to sit one pid-step away from
 * it, so with jest in parallel a harness landed on the port another suite's
 * express app was about to take (2026-12-14, twice in pre-push runs).
 */
const FIRST_PORT = 21000 + ((process.pid + 1) % 2000) * 2;

export const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const attempt = (offset: number) => {
			const probe = net.createServer();
			probe.once('error', (error: NodeJS.ErrnoException) => {
				if (error.code === 'EADDRINUSE' && offset < 40) return attempt(offset + 1);
				reject(error);
			});
			probe.listen(FIRST_PORT + offset, () => {
				const { port } = probe.address() as net.AddressInfo;
				probe.close(() => resolve(port));
			});
		};
		attempt(0);
	});

const isHealthy = (url: string) =>
	new Promise<boolean>((resolve) => {
		// Each probe is bounded: one that never answers must not hold the
		// boot deadline below hostage.
		const req = http.get(url, { agent: new http.Agent({ keepAlive: false }), timeout: 2_000 }, (res) => {
			res.resume();
			resolve(res.statusCode === 200);
		});
		req.on('timeout', () => req.destroy(new Error('probe timeout')));
		req.on('error', () => resolve(false));
	});

/** Whether the bundle has announced, in its own log, that it is listening on `port`. */
const announced = (launched: LaunchedBundle, port: number) => {
	try {
		return fs
			.readFileSync(launched.logFile)
			.subarray(launched.logFrom)
			.toString('utf8')
			.includes(`Server is running on http://localhost:${port}`);
	} catch {
		return false;
	}
};

/**
 * True once THIS bundle answers its health. The port is free for the whole
 * boot (seconds: the bundle loads, opens the database, runs its migrations),
 * and another server can take it in that window — its health answer then
 * reads as ours. So the bundle's own announcement is required too: only the
 * process that bound the port writes it.
 */
export async function waitForHealth(url: string, launched: LaunchedBundle, port: number): Promise<boolean> {
	const { child } = launched;
	const deadline = Date.now() + BOOT_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) return false;
		if (announced(launched, port)) {
			if (!(await isHealthy(url))) return false;
			// A child that failed to bind dies within moments of the other
			// server's first answer.
			await new Promise((resolve) => setTimeout(resolve, 250));
			return child.exitCode === null && child.signalCode === null;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	return false;
}

/**
 * Everything the bundle receives. DOTENV_CONFIG_PATH points at a file that
 * does not exist: the developer's apps/api/.env (real keys) is never loaded,
 * so the harness proves the bundle boots on exactly these variables.
 */
function harnessEnv(
	port: number,
	dbFile: string,
	mcpEnabled: boolean,
	rateLimits = false,
	warnOnly = false,
): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH ?? '',
		HOME: process.env.HOME ?? '',
		DOTENV_CONFIG_PATH: path.join(path.dirname(dbFile), 'no.env'),
		PORT: String(port),
		DB_TYPE: 'sqlite',
		DB_DATABASE: dbFile,
		MIGRATIONS_AUTO_RUN: 'true',
		// Above the default of 10 the verifier logs "Too many pending" as an
		// error BEFORE auto-running them, and shuts down after applying them.
		MIGRATIONS_MAX_PENDING: '1000',
		MIGRATIONS_WARN_ONLY: warnOnly ? 'true' : 'false',
		MCP_ENABLED: String(mcpEnabled),
		MCP_PUBLIC_URL: mcpEnabled ? `http://127.0.0.1:${port}/api/mcp` : '',
		// "development" is what makes SKIP_RATE_LIMIT effective: the limiters
		// ignore it in every other environment. The MCP limit itself (60 calls
		// per user a minute) has its own unit test.
		NODE_ENV: rateLimits ? 'test' : 'development',
		SESSION_SECRET: randomBytes(48).toString('hex'),
		// Nothing listens on the discard port: a write that triggers a
		// sequence can only fail to send.
		SMTP_HOST: '127.0.0.1',
		SMTP_PORT: '9',
		SMTP_SECURE: 'false',
		SMTP_USER: '',
		SMTP_PASS: '',
		SKIP_RATE_LIMIT: rateLimits ? 'false' : 'true',
		FRONTEND_URL: `http://127.0.0.1:${port}`,
		AUDIT_FILE_ENABLED: 'false',
	};
}

/** The value of `promise` if it settles in time, else null (the timer is cleared either way). */
const settlesWithin = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
	new Promise((resolve) => {
		const timer = setTimeout(() => resolve(null), ms);
		promise.then((value) => {
			clearTimeout(timer);
			resolve(value);
		});
	});

/**
 * Starts the bundle from a prepared root. The caller owns the outcome: read
 * the log, wait for `exited`, and free the port.
 */
export function launchBundle(root: string, settings: LaunchSettings): LaunchedBundle {
	const logFile = path.join(root, 'api.log');
	const logFrom = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
	const logFd = fs.openSync(logFile, 'a');
	let logOpen = true;
	const closeLog = () => {
		if (!logOpen) return;
		logOpen = false;
		fs.closeSync(logFd);
	};
	const child = spawn(process.execPath, [path.join(root, 'dist', 'index.js')], {
		cwd: root,
		env: harnessEnv(settings.port, settings.dbFile, settings.mcpEnabled ?? true, settings.rateLimits ?? false, settings.warnOnly ?? false),
		stdio: ['ignore', logFd, logFd],
	});
	const exited = new Promise<number | null>((resolve) => child.on('exit', resolve)).then((code) => {
		closeLog();
		return code;
	});
	return { child, exited, logFile, logFrom, closeLog };
}

/**
 * Stops a launched bundle if it is still running; resolves with its exit code
 * (null when it was killed) once its log is closed.
 */
export async function stopBundle(launched: LaunchedBundle): Promise<number | null> {
	const { child, exited } = launched;
	if (child.exitCode === null && child.signalCode === null) {
		child.kill('SIGTERM');
		if ((await settlesWithin(exited, 10_000)) === null) {
			child.kill('SIGKILL');
			await settlesWithin(exited, 10_000);
		}
	}
	const code = await settlesWithin(exited, 10_000);
	launched.closeLog();
	return code;
}

/** What this bundle wrote to its own log (earlier boots in the same folder stay out). */
export const logOf = (launched: LaunchedBundle): string => fs.readFileSync(launched.logFile).subarray(launched.logFrom).toString('utf8');

/** A consistent copy of a live sqlite database: the online backup API, WAL included. */
export function snapshotDatabase(from: string, to: string): Promise<void> {
	const db = new Database(from, { readonly: true });
	return new Promise<void>((resolve, reject) => {
		db.backup(to)
			.then(() => resolve(), reject)
			.finally(() => db.close());
	});
}

export async function startHarnessApi(options: HarnessOptions = {}): Promise<HarnessApi> {
	const mcpEnabled = options.mcpEnabled ?? true;
	const rateLimits = options.rateLimits ?? false;
	const root = await prepareHarnessRoot(options);
	const dbFile = path.join(root, 'harness.sqlite');
	const logFile = path.join(root, 'api.log');
	const migrations = listMigrations();
	const skippedMigrations: string[] = [];
	const failure = (reason: string) =>
		[
			reason,
			'--- api.log tail ---',
			fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-60).join('\n'),
		].join('\n');
	const cleanup = async (launched: LaunchedBundle, keepFiles = false) => {
		await stopBundle(launched);
		if (!keepFiles) fs.rmSync(root, { recursive: true, force: true });
	};

	// The bundle applies the chain with its own runner (atomic per migration)
	// and exits at the first migration that cannot run; that one is recorded
	// as applied and the boot repeats. A boot that fails with nothing left to
	// skip gets ONE retry (a boot that applied everything can still exit on
	// the pending threshold above); a second one is a real startup failure.
	let takenPorts = 0;
	for (let idleRetries = 0; ; ) {
		// A fresh port on every attempt: one that another server took between
		// the probe and the bind is left behind, not fought over.
		const port = await freePort();
		const base = `http://127.0.0.1:${port}`;
		const launched = launchBundle(root, { port, dbFile, mcpEnabled, rateLimits, warnOnly: options.warnOnly });
		if (await waitForHealth(`${base}/api/health`, launched, port)) {
			return { base, dbFile, root, child: launched.child, logFile, skippedMigrations, stop: (keepFiles = false) => cleanup(launched, keepFiles) };
		}
		// It is not serving: make sure it is gone before the database is read.
		const exitCode = await stopBundle(launched);
		if (exitCode !== null && logOf(launched).includes('EADDRINUSE') && takenPorts++ < 5) {
			continue;
		}
		const next = firstUnapplied(dbFile, migrations);
		const message = next
			? `Migration "${next.name}" cannot run on an empty database (the harness DB is built from empty).`
			: 'Harness API did not come up.';
		if (next && !DATA_BOUND_MIGRATIONS.includes(next.name)) {
			const detail = failure(message);
			await cleanup(launched);
			throw new Error(detail);
		}
		if (next) {
			markApplied(dbFile, next);
			skippedMigrations.push(next.name);
			idleRetries = 0;
		} else if (++idleRetries > 1) {
			const detail = failure(message);
			await cleanup(launched);
			throw new Error(detail);
		}
	}
}

/** A raw harness token; it only ever exists in the scratch database and in memory. */
export const harnessToken = () => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
