/**
 * M1.8 (specs/mcp-server): END-TO-END harness. Spawns the REAL API bundle
 * (dist/index.js) as a child process on a fixed port with a scratch sqlite
 * file, lets MIGRATIONS_AUTO_RUN apply every migration (roles, api_token —
 * all of them), then seeds one user per role plus tokens inserted straight
 * into the DB (bypassing A1 for non-eligible roles, harness-only). Helpers:
 *
 *   callTool(token, name, args) — POST /api/mcp, JSON-RPC tools/call, protocol
 *   2026-07-28 via the envelope _meta; listTools(token) — tools/list.
 *
 * Requires `pnpm --filter api build` first (dist exists) plus the migrations
 * dir copied next to dist — the base-migration-manager resolves
 * src/migrations/sqlite → dist/migrations/sqlite in prod.
 */
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { hashToken } from '@/services/apiTokenService';
import { allTools } from '@/mcp/toolRegistry';
import '@/mcp/tools';

const STAMP = Date.now();
const HARNESS_PORT = 3900 + (STAMP % 90);
const API_ROOT = path.join(__dirname, '../../..');
const HARNESS_DB = path.join(API_ROOT, `harness-${STAMP}.sqlite`);
const TOKEN = (name: string) => `emaus_pat_${name}0000000000000000000000000000`;

jest.setTimeout(180_000);

let child: ChildProcess | null = null;
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

const waitFor = async (url: string, tries = 180): Promise<boolean> => {
	for (let i = 0; i < tries; i++) {
		try {
			const res = await fetch(url);
			if (res.ok) return true;
		} catch {
			/* not up yet */
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	return false;
};

beforeAll(async () => {
	// Migrations compiled next to dist (the prod layout the verifier expects):
	// emit the compiled .js migrations with the same tsc project the build uses.
	const tsc = spawn('pnpm', ['exec', 'tsc', '-p', 'tsconfig.migrations.json'], {
		cwd: API_ROOT,
		stdio: 'ignore',
	});
	await new Promise<void>((resolve, reject) => {
		tsc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`tsc exit ${code}`))));
	});

	// Harness DB = consistent snapshot of the MAIN checkout's dev DB (same
	// trick as worktree-testing): it already has San Agustín and every applied
	// migration, so the data migrations won't choke on a fresh file. The main
	// checkout is eight levels up from this test file (verified with existsSync
	// on apps/api/database.sqlite), with a fallback one level further.
	let mainRoot = path.resolve(__dirname, ...Array(8).fill('..'));
	if (!fs.existsSync(path.join(mainRoot, 'apps', 'api', 'database.sqlite'))) {
		mainRoot = path.resolve(mainRoot, '..');
	}
	const mainDb = path.join(mainRoot, 'apps', 'api', 'database.sqlite');
	const mainHandle = new Database(mainDb, { readonly: true });
	await mainHandle.backup(HARNESS_DB);
	mainHandle.close();

	const env = {
		...process.env,
		PORT: String(HARNESS_PORT),
		DB_TYPE: 'sqlite',
		DB_DATABASE: HARNESS_DB,
		MIGRATIONS_AUTO_RUN: 'true',
		MCP_ENABLED: 'true',
		NODE_ENV: 'test',
		SESSION_SECRET: 'harness-secret',
		SKIP_RATE_LIMIT: 'true',
		FRONTEND_URL: `http://127.0.0.1:${HARNESS_PORT}`,
		AUDIT_FILE_ENABLED: 'false',
	};
	// Boot log lives in the OS temp dir, never inside the repo.
	const bootLog = fs.openSync(path.join(os.tmpdir(), `emaus-mcp-harness-${STAMP}.log`), 'a');
	child = spawn('node', [path.join(API_ROOT, 'dist', 'index.js')], {
		env,
		cwd: API_ROOT,
		stdio: ['ignore', bootLog, bootLog],
	});

	const up = await waitFor(`http://127.0.0.1:${HARNESS_PORT}/api/health`);
	if (!up) throw new Error('harness API did not come up — see harness api log');

	// Seed AFTER migrations: one user per role + tokens straight into the DB.
	const db = new Database(HARNESS_DB);
	const mkUser = (email: string, roleName: string) => {
		const id = randomUUID();
		const roleId = (db.prepare(`SELECT id FROM roles WHERE name = ?`).get(roleName) as any).id;
		db.prepare(
			`INSERT INTO users (id, email, displayName, password, createdAt, updatedAt)
			 VALUES (?, ?, 'Harness', 'x', datetime('now'), datetime('now'))`,
		).run(id, email);
		db.prepare(
			`INSERT INTO user_roles (userId, roleId, createdAt) VALUES (?, ?, datetime('now'))`,
		).run(id, roleId);
		return id;
	};
	const roleNameById = (id: number) =>
		(db.prepare(`SELECT name FROM roles WHERE id = ?`).get(id) as any).name;

	const roles = db.prepare(`SELECT id, name FROM roles ORDER BY id`).all() as any[];
	for (const r of roles) {
		if (!['superadmin', 'admin', 'regular_server', 'regular'].includes(r.name)) continue;
		const email = `${r.name}@harness.test`;
		const uid = mkUser(email, r.name);
		ids[r.name] = uid;
	}
	void roleNameById;

	// A1: 'admin' means admin OF A RETREAT (an active user_retreats row) — the
	// global admin role alone is not eligible. Give the admin a retreat (the
	// main snapshot already has retreats with their houses).
	const retreatId = (
		db.prepare(`SELECT id FROM retreat ORDER BY startDate DESC LIMIT 1`).get() as any
	).id;
	db.prepare(
		`INSERT INTO user_retreats (userId, retreatId, roleId, status, createdAt)
		 SELECT ?, ?, r.id, 'active', datetime('now') FROM roles r WHERE r.name = 'admin'`,
	).run(ids.admin, retreatId);

	const mkToken = (userId: string, name: string, write: boolean) => {
		const raw = TOKEN(name);
		db.prepare(
			`INSERT INTO api_token (id, userId, name, tokenHash, tokenPrefix, scopes, kind, expiresAt, createdAt)
			 VALUES (?, ?, ?, ?, ?, ?, 'pat', datetime('now', '+30 days'), datetime('now'))`,
		).run(randomUUID(), userId, name, hashToken(raw), raw.slice(0, 14), write ? 'emaus:read emaus:write' : 'emaus:read');
		tokens[name] = raw;
	};
	mkToken(ids.superadmin, 'superadmin', true);
	mkToken(ids.superadmin, 'superadmin_ro', false);
	mkToken(ids.admin, 'admin', true);
	mkToken(ids.admin, 'admin_ro', false);
	mkToken(ids.regular_server, 'server', false);
	mkToken(ids.regular, 'nobody', false);
	db.close();
});

afterAll((done) => {
	if (child) {
		child.on('exit', () => done());
		child.kill('SIGTERM');
	} else {
		done();
	}
	try {
		fs.unlinkSync(HARNESS_DB);
		fs.rmSync(path.join(API_ROOT, `harness-${STAMP}.sqlite-wal`), { force: true });
		fs.rmSync(path.join(API_ROOT, `harness-${STAMP}.sqlite-shm`), { force: true });
	} catch {
		/* best effort */
	}
});

describe('MCP end-to-end (M1.8)', () => {
	// The legacy route answers SSE-framed: event: message\ndata: {json}
	const parseSse = (res: any): any => JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);
	const base = `http://127.0.0.1:${HARNESS_PORT}`;
	// The 2025-11-25 revision carries no _meta nor modern headers: it is the
	// simple path and the server serves it stateless (prototype, research §10).
	const callTool = (token: string, name: string, args?: unknown) =>
		request(base)
			.post('/api/mcp')
			.set('Authorization', `Bearer ${token}`)
			.set('Content-Type', 'application/json').set('Accept', 'application/json, text/event-stream')
			.send({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name, arguments: args ?? {} },
			});

	const listTools = (token: string) =>
		request(base)
			.post('/api/mcp')
			.set('Authorization', `Bearer ${token}`)
			.set('Content-Type', 'application/json').set('Accept', 'application/json, text/event-stream')
			.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

	it('the MCP endpoint demands a token', async () => {
		const res = await request(base).post('/api/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
		expect(res.status).toBe(401);
	});

	// The list the REAL bundle serves must equal the whole catalog, not just
	// contain the session tools (that weaker assertion let 37 tools ship
	// unreachable).
	const expectedNames = allTools()
		.map((t) => t.name)
		.sort();
	expect(expectedNames.length).toBeGreaterThanOrEqual(39);

	it('a superadmin token lists the WHOLE catalog from the real bundle', async () => {
		const res = await listTools(tokens.superadmin);
		expect(res.status).toBe(200);
		const names = ((res.body.result ?? parseSse(res).result)?.tools ?? []).map((t: any) => t.name).sort();
		expect(names).toEqual(expectedNames);
	});

	it('a read-only token never sees write tools', async () => {
		const res = await listTools(tokens.superadmin_ro);
		expect(res.status).toBe(200);
		const tools = ((res.body.result ?? parseSse(res).result).tools ?? []) as Array<{ name: string; annotations?: any }>;
		expect(tools.length).toBeGreaterThan(0);
		for (const t of tools) {
			expect(t.annotations?.readOnlyHint).not.toBe(false);
		}
	});

	it('whoami answers through the loopback for eligible tokens (A1/R25)', async () => {
		const eligible = [['superadmin', 'superadmin'], ['admin', 'admin']] as const;
		for (const [name, tokName] of eligible) {
			const res = await callTool(tokens[tokName], 'whoami', {});
			expect(res.status).toBe(200);
			const payload = JSON.parse((res.body.result ?? parseSse(res).result).content[0].text);
			expect(payload.user.id).toBe(ids[name]);
			expect(payload.globalRoles).toEqual([name]);
		}
		for (const tokName of ['server', 'nobody']) {
			const res = await callTool(tokens[tokName], 'whoami', {});
			expect(res.status).toBe(401);
		}
	});

	it('list_my_retreats returns an empty list for users without retreats', async () => {
		const res = await callTool(tokens.admin, 'list_my_retreats', {});
		expect(res.status).toBe(200);
		expect(JSON.parse((res.body.result ?? parseSse(res).result).content[0].text)).toEqual([]);
	});

	it('a legacy client parses the SSE-framed result', async () => {
		const res = await request(base)
			.post('/api/mcp')
			.set('Authorization', `Bearer ${tokens.superadmin}`)
			.set('Content-Type', 'application/json').set('Accept', 'application/json, text/event-stream')
			.send({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'whoami', arguments: {} },
			});
		expect(res.status).toBe(200);
		const body = JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);
		const payload = JSON.parse(body.result.content[0].text);
		expect(payload.user.id).toBe(ids.superadmin);
	});
});
