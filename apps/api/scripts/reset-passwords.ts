import bcrypt from 'bcrypt';
import Database from 'better-sqlite3';
import path from 'path';

export const DEFAULT_PASSWORD = '123456';

export async function resetPasswords(
	dbPath: string,
	password: string = DEFAULT_PASSWORD,
): Promise<number> {
	const hash = await bcrypt.hash(password, 10);
	const db = new Database(dbPath);
	try {
		return db.prepare('UPDATE users SET password = ?').run(hash).changes;
	} finally {
		db.close();
	}
}

const invokedPath = process.argv[1] ?? '';
if (invokedPath.endsWith('reset-passwords.ts') || invokedPath.endsWith('reset-passwords.js')) {
	const dbPath = path.resolve(process.cwd(), 'database.sqlite');
	resetPasswords(dbPath)
		.then((changes) => {
			console.log(`Updated ${changes} user(s) with password: ${DEFAULT_PASSWORD}`);
		})
		.catch((err) => {
			console.error('Error:', err.message);
			process.exit(1);
		});
}
