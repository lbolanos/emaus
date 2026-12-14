/**
 * M6.2 (specs/mcp-server): memory and latency of the REAL bundle with the MCP
 * in use. Not part of the usual run — it takes a minute and its numbers are
 * for reading. To measure:
 *
 *   MCP_MEASURE=1 pnpm --filter api test -- src/tests/mcp/measure.setup.test.ts
 *
 * What it guards, with generous ceilings: under the load one token is allowed
 * memory does not creep, and no tool takes long. Measured on 2026-12-14
 * (developer Mac, small retreat; the figures are in specs/mcp-server/tasks.md,
 * M6.2): tools answer in 2-6 ms (p95 at most 11 ms) and memory held within
 * 10 MB of its starting point across 1,850 calls in 30 s. A hundred times
 * that load lets V8 grow the heap towards 1 GB before collecting; ten seconds
 * after the load stops it comes back — garbage, not a leak.
 */
import { execSync } from 'child_process';
import request from 'supertest';
import { HarnessApi, startHarnessApi } from './helpers/harness';
import { HarnessSeed, seedHarness } from './helpers/harnessSeed';

jest.setTimeout(900_000);

const describeWhenMeasuring = process.env.MCP_MEASURE ? describe : describe.skip;

describeWhenMeasuring('memory and latency of the real bundle under MCP load', () => {
	let api: HarnessApi;
	let seed: HarnessSeed;

	const call = async (name: string, args: unknown = {}) => {
		const started = process.hrtime.bigint();
		const res = await request(api.base)
			.post('/api/mcp')
			.set('Authorization', `Bearer ${seed.tokens.admin}`)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json, text/event-stream')
			.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
		const ms = Number(process.hrtime.bigint() - started) / 1e6;
		if (res.status !== 200 || /"isError":true/.test(res.text)) throw new Error(`${name} failed: ${res.text.slice(0, 200)}`);
		return ms;
	};

	const rssMb = () => Number(execSync(`ps -o rss= -p ${api.child.pid}`).toString().trim()) / 1024;
	const pct = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor((values.length * p) / 100))];
	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	/** One round of the catalog's heaviest paths, in series. */
	const round = async (): Promise<Array<[string, number]>> => {
		const R = { retreatId: seed.retreatId };
		return [
			['record_payment', await call('record_payment', { participantId: seed.betoId, ...R, amount: 10, paymentMethod: 'cash' })],
			['whoami', await call('whoami')],
			['list_participants', await call('list_participants', R)],
			['get_participant', await call('get_participant', { participantId: seed.anaId, ...R })],
			['get_schedule', await call('get_schedule', R)],
			['get_payment_summary', await call('get_payment_summary', R)],
			['list_pre_retreat_tasks', await call('list_pre_retreat_tasks', R)],
			['shift_schedule_item', await call('shift_schedule_item', { ...R, itemId: seed.scheduleItemId, minutesDelta: 0 })],
			['prepare_whatsapp_message', await call('prepare_whatsapp_message', { ...R, participantId: seed.anaId, templateId: seed.templateId })],
		];
	};

	beforeAll(async () => {
		api = await startHarnessApi();
		seed = seedHarness(api.dbFile);
	});

	afterAll(async () => {
		await api.stop();
	});

	it('latency: one caller, one call at a time', async () => {
		const per: Record<string, number[]> = {};
		for (let i = 0; i < 60; i++) {
			for (const [name, ms] of await round()) (per[name] ??= []).push(ms);
		}
		const summary = Object.fromEntries(
			Object.entries(per).map(([name, values]) => [name, { p50: pct(values, 50), p95: pct(values, 95) }]),
		);
		console.log(`[measure] ms per tool: ${JSON.stringify(summary, null, 1)}`);
		const slow = Object.entries(summary).filter(([, { p95 }]) => p95 >= 400).map(([name]) => name);
		expect(slow).toEqual([]);
	});

	it('memory holds under the load a token is allowed', async () => {
		const idle = rssMb();
		// The ceiling of one token is 60 calls a minute; a user may hold ten.
		// Ten calls a second for half a minute is far past that.
		const samples: number[] = [];
		const started = Date.now();
		let made = 0;
		while (Date.now() - started < 30_000) {
			await round();
			made += 9;
			samples.push(rssMb());
			await sleep(100);
		}
		const peak = Math.max(...samples);
		console.log(`[measure] ${made} calls in 30 s: rss idle ${idle.toFixed(0)} MB, peak ${peak.toFixed(0)} MB`);
		expect(made).toBeGreaterThan(300);
		expect(peak - idle).toBeLessThan(250);
	});
});
