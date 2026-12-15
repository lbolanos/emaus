/**
 * END-TO-END (specs/mcp-server, M6.1): the security boundary of the personal
 * token, on the REAL bundle (see helpers/harness.ts).
 *
 *   not a session   with a token, nothing outside the MCP surface answers:
 *                   neither the REST routes the tools call nor the token
 *                   management (R5); the proof the tools carry cannot be made
 *                   from outside
 *   ids             an id a model sends cannot reshape the route a tool calls
 *   gates           the transport's own answers, and revocation, expiry and
 *                   eligibility (criteria 10, 11 and 19)
 *   switched off    what the bundle answers with MCP_ENABLED off (criterion 12)
 *
 * Each assertion here was written against the bundle BEFORE its fix, so a
 * green run means the hole is closed, not that the test never caught it.
 */
import fs from 'fs';
import request from 'supertest';
import { hashToken } from '@/services/apiTokenService';
import { HarnessApi, startHarnessApi } from './helpers/harness';
import { HarnessSeed, execRow, readRow, seedHarness, storeHarnessToken } from './helpers/harnessSeed';

jest.setTimeout(300_000);

let api: HarnessApi;
let seed: HarnessSeed;
let apiOff: HarnessApi;
/** Raw tokens minted by this file: none may ever show in an answer or the log. */
const minted: string[] = [];

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const RPC_BODY = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

const post = (base: string, path: string, token?: string) =>
	request(base)
		.post(path)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json, text/event-stream')
		.set(token ? as(token) : {});

const rpc = (base: string, token: string, method: string, params: unknown = {}) =>
	post(base, '/api/mcp', token).send({ jsonrpc: '2.0', id: 1, method, params });

/** Errors and legacy revisions answer SSE-framed; results answer JSON. */
const envelopeOf = (res: request.Response): any =>
	res.body?.result || res.body?.error
		? res.body
		: JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);

/** `tools/call` narrowed to what tells whether it ran: a JSON-RPC error, or a tool error, or neither. */
const callOutcome = async (name: string, args: unknown): Promise<{ rpcError?: number; isError: boolean; text: string }> => {
	const envelope = envelopeOf(await rpc(api.base, seed.tokens.admin, 'tools/call', { name, arguments: args }));
	const result = envelope.result ?? envelope.error;
	return { rpcError: envelope.error?.code, isError: Boolean(envelope.error) || result?.isError === true, text: result?.content?.[0]?.text ?? '' };
};

/** jest 29 has no `expect(value, message)`: these fail naming what was asked. */
const expectStatus = (what: string, status: number, expected: number) =>
	expect({ what, status }).toEqual({ what, status: expected });

/** The SDK refuses the arguments before the handler runs, as a tool error naming the field. */
const expectRefused = async (tool: string, args: unknown) => {
	const outcome = await callOutcome(tool, args);
	expect({ tool, args, refused: outcome.isError && /No es un id válido/.test(outcome.text), answer: outcome.text }).toEqual({
		tool,
		args,
		refused: true,
		answer: expect.stringContaining('No es un id válido'),
	});
};

const stateOf = (participantId: string) =>
	readRow(
		api.dbFile,
		'SELECT isCancelled, tableId FROM retreat_participants WHERE participantId = ? AND retreatId = ?',
		participantId,
		seed.retreatId,
	);

beforeAll(async () => {
	api = await startHarnessApi();
	seed = seedHarness(api.dbFile);
});

afterAll(async () => {
	await api?.stop();
	await apiOff?.stop();
});

describe('the token is not a session', () => {
	it('the REST refuses it outside the MCP tools', async () => {
		// These are the very routes the tools call. Called directly they answer
		// 403, so the curated catalog stays the only way to the data (A2, D8, R13).
		for (const path of [
			`/api/participants?retreatId=${seed.retreatId}`,
			`/api/participants/${seed.anaId}`,
			'/api/participants',
			`/api/payments/retreat/${seed.retreatId}`,
			`/api/retreats/${seed.retreatId}`,
			'/api/retreats',
			`/api/tables/retreat/${seed.retreatId}`,
			'/api/message-templates',
			`/api/schedule/retreats/${seed.retreatId}/items`,
			'/api/service-teams',
		]) {
			const res = await request(api.base).get(path).set(as(seed.tokens.admin));
			expectStatus(path, res.status, 403);
			expect({ path, leaks: res.text.includes("CANARY-") }).toEqual({ path, leaks: false });
		}
		// A read-only token, and a superadmin's: same refusal.
		expect((await request(api.base).get('/api/participants').set(as(seed.tokens.adminReadOnly))).status).toBe(403);
		expect((await request(api.base).get('/api/participants').set(as(seed.tokens.superadmin))).status).toBe(403);
	});

	it('a write is refused too', async () => {
		const before = stateOf(seed.betoId);
		// With no tool for it, this is a cancellation of the ficha (D8).
		const res = await request(api.base).delete(`/api/participants/${seed.betoId}`).set(as(seed.tokens.admin));
		expect(res.status).toBe(403);
		expect(stateOf(seed.betoId)).toEqual(before);
		expect((await post(api.base, '/api/payments', seed.tokens.admin).send({ amount: 1 })).status).toBe(403);
	});

	it('token management is out of reach, even for a write token', async () => {
		const count = () => readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM api_token').count;
		const before = count();
		// Through this door a stolen write token could mint a fresh 90-day one
		// and revoke the owner's others.
		expect((await request(api.base).get('/api/api-tokens').set(as(seed.tokens.admin))).status).toBe(403);
		expect(
			(await post(api.base, '/api/api-tokens', seed.tokens.admin).send({ name: 'clon', write: true, days: 90 })).status,
		).toBe(403);
		expect(count()).toBe(before);
		const tokenId = readRow(api.dbFile, `SELECT id FROM api_token WHERE name = 'admin'`).id;
		expect((await request(api.base).delete(`/api/api-tokens/${tokenId}`).set(as(seed.tokens.admin))).status).toBe(403);
		// Nothing was revoked: the token still works.
		expect((await rpc(api.base, seed.tokens.admin, 'tools/list')).status).toBe(200);
	});

	it('the account and administration routes stay closed, the way the app mounts them', async () => {
		for (const path of [
			'/api/auth/me',
			'/api/user-management',
			'/api/retreat-roles',
			'/api/role-requests',
			'/api/permission-overrides',
			'/api/invitations',
			'/api/audit',
			'/api/domain-audit',
			'/api/telemetry',
			'/api/csrf-token',
		]) {
			expectStatus(path, (await request(api.base).get(path).set(as(seed.tokens.superadmin))).status, 403);
		}
	});

	it('whoami is the one route outside /api/mcp that answers a token', async () => {
		const res = await request(api.base).get('/api/api-tokens/whoami').set(as(seed.tokens.admin));
		expect(res.status).toBe(200);
		expect(res.body.user.id).toBe(seed.users.admin);
	});

	it('the proof the tools carry cannot be made from outside', async () => {
		for (const proof of [undefined, '', 'x', 'a'.repeat(64), '1.' + 'a'.repeat(43)]) {
			const req = request(api.base).get(`/api/participants?retreatId=${seed.retreatId}`).set(as(seed.tokens.admin));
			if (proof !== undefined) req.set('X-Emaus-Mcp-Loopback', proof);
			expectStatus(String(proof), (await req).status, 403);
		}
	});
});

describe('an id cannot reshape the route a tool calls', () => {
	// Without the check these reach other routes: the URL parser unfolds `%2e`
	// and reads '\' as '/', and the client's old guard only looked for a literal
	// ".." — `%2e%2e\%2e%2e\participants` passed it, and the REST took the token
	// on whatever route it landed.
	const hostile = [
		'..',
		'../participants',
		'%2e%2e',
		'%2e%2e%2fparticipants',
		'%2e%2e\\%2e%2e\\participants',
		'a/b',
		'a\\b',
		'a.b',
		'a%2fb',
		'a?b=1',
		'a#b',
		'a b',
		'',
		'x'.repeat(65),
	];

	it('every tool refuses them before any request is made', async () => {
		for (const id of hostile) {
			await expectRefused('get_participant', { participantId: id, retreatId: seed.retreatId });
			await expectRefused('get_schedule', { retreatId: id });
			await expectRefused('list_payments', { participantId: id });
			await expectRefused('create_pre_retreat_task', { retreatId: seed.retreatId, name: 'x', responsibleParticipantId: id });
			await expectRefused('add_team_member', { teamId: seed.teamId, participantId: seed.anaId, sourceTeamId: id });
		}
	});

	it('a write tool with a traversing id changes nothing', async () => {
		const before = stateOf(seed.betoId);
		const beto = `%2e%2e\\%2e%2e\\%2e%2e\\participants\\${seed.betoId}`;
		// DELETE /api/tables/<t>/walkers/../../../participants/<id>
		await expectRefused('unassign_walker_from_table', { tableId: seed.tableId, walkerId: beto });
		// DELETE /api/service-teams/<t>/members/../../../participants/<id>
		await expectRefused('remove_team_member', { teamId: seed.teamId, participantId: beto });
		// With the segments encoded another way.
		await expectRefused('unassign_walker_from_table', { tableId: '%2e%2e', walkerId: `%2e%2e%2fparticipants%2f${seed.betoId}` });
		expect(stateOf(seed.betoId)).toEqual(before);
	});

	it('a well-formed id still works', async () => {
		const outcome = await callOutcome('get_participant', { participantId: seed.anaId, retreatId: seed.retreatId });
		expect({ outcome, parsed: JSON.parse(outcome.text).id }).toEqual({ outcome, parsed: seed.anaId });
	});
});

describe('the gates of the token', () => {
	it('the transport answers each malformed request without failing', async () => {
		// R1: GET opens no stream here.
		expect((await request(api.base).get('/api/mcp').set(as(seed.tokens.admin))).status).toBe(405);
		const anonymous = await post(api.base, '/api/mcp').send(RPC_BODY);
		expect(anonymous.status).toBe(401);
		expect(anonymous.headers['www-authenticate']).toBe('Bearer');
		// Not a token of this API at all.
		expect((await rpc(api.base, 'basic-not-a-token', 'tools/list')).status).toBe(401);
		// A body that is not JSON, and one that is not JSON-RPC.
		const garbage = await request(api.base)
			.post('/api/mcp')
			.set(as(seed.tokens.admin))
			.set('Content-Type', 'application/json')
			.send('{not json');
		expect(garbage.status).toBeLessThan(500);
		// A body that is valid JSON but not JSON-RPC.
		expect(envelopeOf(await post(api.base, '/api/mcp', seed.tokens.admin).send({})).error?.code).toEqual(expect.any(Number));
		// Unknown method, unknown tool.
		expect(envelopeOf(await rpc(api.base, seed.tokens.admin, 'no/such_method')).error?.code).toBe(-32601);
		expect(envelopeOf(await rpc(api.base, seed.tokens.admin, 'tools/call', { name: 'no_such_tool' })).error?.code).toBe(-32602);
		// Still up.
		expect((await request(api.base).get('/api/health')).status).toBe(200);
	});

	it('a client can open a session the way real ones do: initialize, then list', async () => {
		// Claude Code and claude.ai both start here; a server that only answers
		// tools/list is not usable.
		const initialized = envelopeOf(
			await post(api.base, '/api/mcp', seed.tokens.admin).send({
				jsonrpc: '2.0',
				id: 0,
				method: 'initialize',
				params: {
					protocolVersion: '2025-06-18',
					capabilities: {},
					clientInfo: { name: 'boundary-test', version: '1.0.0' },
				},
			}),
		);
		expect(initialized.result.serverInfo.name).toBe('emaus');
		expect(initialized.result.capabilities.tools).toBeDefined();
		// A notification carries no id and expects no answer.
		const notification = await post(api.base, '/api/mcp', seed.tokens.admin).send({ jsonrpc: '2.0', method: 'notifications/initialized' });
		expect(notification.status).toBeLessThan(400);
		expect(envelopeOf(await rpc(api.base, seed.tokens.admin, 'ping')).result).toEqual({});
	});

	it('criterion 10: a revoked token is refused on the very next call', async () => {
		const raw = storeHarnessToken(api.dbFile, seed.users.admin, { write: true, name: 'to-revoke' });
		minted.push(raw);
		expect((await rpc(api.base, raw, 'tools/list')).status).toBe(200);
		execRow(api.dbFile, 'UPDATE api_token SET revokedAt = ? WHERE tokenHash = ?', new Date().toISOString(), hashToken(raw));
		expect((await rpc(api.base, raw, 'tools/list')).status).toBe(401);
	});

	it('criterion 11: an expired token is refused, and no answer ever carries a token value', async () => {
		const expired = storeHarnessToken(api.dbFile, seed.users.admin, { write: false, name: 'expired', days: -1 });
		minted.push(expired);
		expect((await rpc(api.base, expired, 'tools/list')).status).toBe(401);

		const answers = [
			(await rpc(api.base, seed.tokens.admin, 'tools/list')).text,
			(await rpc(api.base, seed.tokens.adminReadOnly, 'tools/call', { name: 'whoami', arguments: {} })).text,
			(await request(api.base).get('/api/api-tokens/whoami').set(as(seed.tokens.admin))).text,
		];
		for (const token of [...Object.values(seed.tokens), ...minted]) {
			for (const text of answers) expect(text).not.toContain(token);
		}
	});

	it('criterion 19: an admin who loses the last admin role is refused on the next call', async () => {
		const raw = storeHarnessToken(api.dbFile, seed.users.admin, { write: false, name: 'demoted' });
		minted.push(raw);
		expect((await rpc(api.base, raw, 'tools/list')).status).toBe(200);
		const adminRole = readRow(api.dbFile, `SELECT id FROM roles WHERE name = 'admin'`).id;
		const regularRole = readRow(api.dbFile, `SELECT id FROM roles WHERE name = 'regular'`).id;
		try {
			execRow(
				api.dbFile,
				'UPDATE user_retreats SET roleId = ? WHERE userId = ? AND retreatId = ?',
				regularRole,
				seed.users.admin,
				seed.retreatId,
			);
			expect((await rpc(api.base, raw, 'tools/list')).status).toBe(401);
			// The token still exists and is not expired: the role is what closed it.
			expect(readRow(api.dbFile, 'SELECT revokedAt FROM api_token WHERE tokenHash = ?', hashToken(raw)).revokedAt).toBeNull();
		} finally {
			execRow(
				api.dbFile,
				'UPDATE user_retreats SET roleId = ? WHERE userId = ? AND retreatId = ?',
				adminRole,
				seed.users.admin,
				seed.retreatId,
			);
		}
		expect((await rpc(api.base, raw, 'tools/list')).status).toBe(200);
	});

	it('nothing the server logged is a token', async () => {
		// A debug line once printed the caller's token on every call.
		const log = fs.readFileSync(api.logFile, 'utf8');
		for (const token of [...Object.values(seed.tokens), ...minted]) expect(log).not.toContain(token);
	});
});

describe('with MCP_ENABLED off', () => {
	beforeAll(async () => {
		apiOff = await startHarnessApi({ mcpEnabled: false });
	});

	it('criterion 12: /api/mcp is not there, the token routes are 404 and the status asks for a session', async () => {
		// Nothing answers for it. An anonymous request falls through to the
		// router (its CSRF gate refuses a POST with no session: 403) and never
		// reaches an MCP handler.
		expect([401, 403, 404]).toContain((await post(apiOff.base, '/api/mcp').send(RPC_BODY)).status);
		// D10: the bearer middleware rejects every token before any route is reached.
		expect((await rpc(apiOff.base, seed.tokens.admin, 'tools/list')).status).toBe(401);
		expect((await post(apiOff.base, '/api/payments', seed.tokens.admin).send({ amount: 1 })).status).toBe(401);
		expect((await request(apiOff.base).get('/api/api-tokens')).status).toBe(404);
		// An anonymous POST is refused earlier, by the router's CSRF gate.
		expect([403, 404]).toContain((await post(apiOff.base, '/api/api-tokens').send({ name: 'x' })).status);
		// The status answers (the settings page says "not enabled yet"), but only to a session.
		const status = await request(apiOff.base).get('/api/api-tokens/status');
		expect(status.status).toBe(401);
	});

	it('criterion 14: the bundle is up and answers its health', async () => {
		expect((await request(apiOff.base).get('/health')).status).toBe(200);
		expect((await request(apiOff.base).get('/api/health')).status).toBe(200);
	});
});
