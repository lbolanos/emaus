/**
 * END-TO-END with the rate limits ON (specs/mcp-server R17), on the REAL
 * bundle. The other harness files switch the limiters off to stay fast; here
 * they are active, so what is checked is the wiring as production runs it:
 * the transport ceiling per user, that one user's tool calls cannot spend
 * another user's REST budget, and that a flood of made-up tokens is cut off
 * at the ceiling.
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { HarnessApi, startHarnessApi } from './helpers/harness';
import { HarnessSeed, execRow, readRow, seedHarness, storeHarnessToken } from './helpers/harnessSeed';

jest.setTimeout(300_000);

let api: HarnessApi;
let seed: HarnessSeed;

const rpc = (token: string, method: string, params: unknown = {}) =>
	request(api.base)
		.post('/api/mcp')
		.set('Authorization', `Bearer ${token}`)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json, text/event-stream')
		.send({ jsonrpc: '2.0', id: 1, method, params });

const envelopeOf = (res: request.Response): any =>
	res.body?.result || res.body?.error
		? res.body
		: JSON.parse(res.text.replace(/^event: message\ndata: /, '').split('\n')[0]);

/** A successful call: no transport error, no JSON-RPC error, no tool error. */
const ok = async (token: string, name: string, args: unknown = {}): Promise<any> => {
	const res = await rpc(token, 'tools/call', { name, arguments: args });
	const envelope = envelopeOf(res);
	// The failure, if any, is named in the message: a limiter says "Demasiadas…".
	const failure = envelope.error?.message ?? (envelope.result?.isError === true ? envelope.result?.content?.[0]?.text : undefined);
	expect({ name, status: res.status, failure }).toEqual({ name, status: 200, failure: undefined });
	return envelope.result;
};

/** One more superadmin, with a write token: each ceiling is per user, so tests need their own. */
const freshSuperadmin = (label: string): string => {
	const userId = randomUUID();
	execRow(
		api.dbFile,
		'INSERT INTO users (id, email, displayName, password) VALUES (?, ?, ?, ?)',
		userId,
		`${label}@harness.test`,
		label,
		'not-a-real-hash',
	);
	execRow(
		api.dbFile,
		'INSERT INTO user_roles (userId, roleId) VALUES (?, ?)',
		userId,
		readRow(api.dbFile, `SELECT id FROM roles WHERE name = 'superadmin'`).id,
	);
	return storeHarnessToken(api.dbFile, userId, { write: true, name: label });
};

beforeAll(async () => {
	api = await startHarnessApi({ rateLimits: true });
	seed = seedHarness(api.dbFile);
});

afterAll(async () => {
	await api.stop();
});

describe('with the rate limits active', () => {
	it("one user's tool calls do not spend another user's REST budget", async () => {
		// The tools call the REST from the server itself: every call arrives
		// from the same address. Keyed by address, these two would share one
		// budget of 300 a minute, and this is far past it.
		const heavy = (token: string) =>
			ok(token, 'prepare_whatsapp_message', { retreatId: seed.retreatId, participantId: seed.anaId, templateId: seed.templateId });
		// Each call is four or five REST requests: the most any tool makes.
		for (let i = 0; i < 60; i++) await heavy(seed.tokens.admin);
		for (let i = 0; i < 60; i++) await heavy(seed.tokens.superadmin);
		expect(readRow(api.dbFile, 'SELECT COUNT(*) AS count FROM participant_communications').count).toBeGreaterThanOrEqual(120);
	});

	it('the transport takes 60 calls a minute per user; another user is not touched', async () => {
		const user = freshSuperadmin('limit-user');
		const statuses: number[] = [];
		for (let i = 0; i < 60; i++) {
			statuses.push((await rpc(user, 'tools/list')).status);
		}
		expect(statuses.filter((status) => status === 200)).toHaveLength(60);
		const over = await rpc(user, 'tools/list');
		expect({ status: over.status, body: over.body }).toEqual({
			status: 429,
			body: { message: 'Demasiadas llamadas al MCP. Espera un momento.', error: 'MCP_RATE_LIMIT_EXCEEDED' },
		});
		// Same address, own budget.
		expect((await rpc(freshSuperadmin('other-user'), 'tools/list')).status).toBe(200);
	});

	it('a flood of made-up tokens is cut off, and the address is left out until its failures age out', async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 301; i++) {
			statuses.push((await rpc(`emaus_pat_made-up-${i}`, 'tools/list')).status);
		}
		// Every one of them was refused; from the 301st on, without a lookup.
		expect(statuses.filter((status) => status === 401)).toHaveLength(300);
		expect(statuses[300]).toBe(429);
		// The trade-off, on purpose (see middleware/tokenFlood.ts): past the
		// ceiling this ADDRESS is not looked up at all, so a good token of the
		// same address waits too, until the failures age out (a minute at most).
		const verified = freshSuperadmin('after-the-flood');
		expect((await rpc(verified, 'tools/list')).status).toBe(429);
	});
});
