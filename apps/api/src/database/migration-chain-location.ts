import fs from 'fs';
import path from 'path';

/**
 * Where the migration files of this process are looked up, and what their
 * absence means. Pure, so jest can import it: `base-migration-manager.ts`
 * reads `import.meta.url` and jest cannot load that file.
 */

export interface MigrationChainInput {
	/** As the manager was configured: `./src/migrations/sqlite`, relative to apps/api. */
	migrationsPath: string;
	/** Folder of the running file: `apps/api/dist` for the bundle, `apps/api/src/database` from source. */
	fileDir: string;
	/** True when running from the bundle. */
	fromBundle: boolean;
	cwd: string;
}

export interface MigrationChainWhereabouts {
	/** Absolute path of the first candidate that is a directory; null when none is. */
	dir: string | null;
	/** Every candidate looked at, in order: for the message when none is. */
	tried: string[];
}

/** The tail of the configured path from `migrations` on: `migrations/sqlite`. */
const CHAIN_TAIL = /migrations[\\/][^\\/]+$/;

function isDirectory(candidate: string): boolean {
	try {
		return fs.statSync(candidate).isDirectory();
	} catch {
		return false;
	}
}

/**
 * The bundle carries its migrations NEXT TO ITSELF, so they are looked up
 * there first: a process started from another folder used to find nothing.
 * The working directory stays as a candidate because that is where the
 * source tree keeps them (`vite-node src/cli/migration-cli.ts`, the deploy's
 * `migration:run`).
 */
export function locateMigrationChain(input: MigrationChainInput): MigrationChainWhereabouts {
	const { migrationsPath, fileDir, fromBundle, cwd } = input;
	const compiled = fromBundle ? migrationsPath.replace('/src/', '/dist/') : migrationsPath;
	const tail = CHAIN_TAIL.exec(migrationsPath)?.[0];

	const candidates: string[] = [];
	if (fromBundle && tail) {
		candidates.push(path.resolve(fileDir, tail));
	}
	candidates.push(path.resolve(cwd, compiled));
	if (!fromBundle && tail) {
		// From source the manager sits two folders below apps/api.
		candidates.push(path.resolve(fileDir, '..', tail));
	}

	const tried: string[] = [];
	for (const candidate of candidates) {
		tried.push(candidate);
		if (isDirectory(candidate)) return { dir: candidate, tried };
	}
	return { dir: null, tried };
}

/**
 * An empty chain reads as "nothing pending". That is only honest for a
 * database that never had a migration: with history behind it, it means the
 * files could not be read, and starting would run new code on an old schema.
 */
export function missingChainIsFatal(executedMigrations: number): boolean {
	return executedMigrations > 0;
}

export class MigrationChainMissingError extends Error {
	constructor(tried: string[], executed: number, migrationsTable: string) {
		super(
			`Migration files not found (looked in: ${tried.join('; ')}) while ${executed} migrations are already ` +
				`recorded in "${migrationsTable}". The chain cannot be treated as empty: the API would start on a ` +
				`database whose schema is behind its code.`,
		);
		this.name = 'MigrationChainMissingError';
	}
}
