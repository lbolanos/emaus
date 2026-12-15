/**
 * POST /api/telemetry/public/csp-report (round 5, M3)
 *
 * nginx sends the SPA's strict Content-Security-Policy as Report-Only first, so
 * the policy can be completed from what real browsers would have blocked before
 * it is enforced. Browsers post without a session and without a CSRF header, so
 * the route lives under `/telemetry/public/` and before `isAuthenticated`.
 * What is logged must never carry a query string: the attendance sheet's link
 * carries its token there.
 */
import express from 'express';
import http from 'http';
import request from 'supertest';
import { listenForTests } from '../test-utils/testServer';

jest.mock('../../data-source', () => ({ AppDataSource: { getRepository: jest.fn() } }));
jest.mock('../../services/telemetryCollectionService', () => ({
	getTelemetryCollectionService: () => ({}),
}));
jest.mock('../../services/telemetryAggregationService', () => ({
	getTelemetryAggregationService: () => ({}),
}));
jest.mock('../../middleware/isAuthenticated', () => ({
	isAuthenticated: (_req: any, res: any) => res.status(401).json({ message: 'Unauthorized' }),
}));
jest.mock('../../middleware/authorization', () => ({
	requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));

import telemetryRoutes from '../../routes/telemetryRoutes';

const app = express();
app.use(express.json());
app.use('/telemetry', telemetryRoutes);

const TOKEN = 'f'.repeat(32);
const SHEET = `https://emaus.cc/public/attendance/c-1/m-1?t=${TOKEN}`;

describe('CSP violation reports (public)', () => {
	let server: http.Server;
	let warn: jest.SpyInstance;

	beforeAll(async () => {
		server = await listenForTests(app);
	});

	afterAll(async () => {
		await new Promise((done) => server.close(done));
	});

	beforeEach(() => {
		warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		warn.mockRestore();
	});

	const logged = () => warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[CSP REPORT]'));

	it('takes a report-uri report without a session and logs directive, origin and page', async () => {
		const res = await request(server)
			.post('/telemetry/public/csp-report')
			.set('Content-Type', 'application/csp-report')
			.send(
				JSON.stringify({
					'csp-report': {
						'document-uri': SHEET,
						'effective-directive': 'script-src-elem',
						'blocked-uri': 'https://cdn.example.org/lib.js?v=3',
						'source-file': `https://emaus.cc/assets/index.js?x=${TOKEN}`,
						disposition: 'report',
					},
				}),
			);
		expect(res.status).toBe(204);
		const lines = logged();
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('directive=script-src-elem');
		expect(lines[0]).toContain('blocked=https://cdn.example.org/lib.js');
		expect(lines[0]).toContain('page=/public/attendance/c-1/m-1');
		expect(lines[0]).toContain('disposition=report');
	});

	it('never logs a query string, where a link can carry its token', async () => {
		await request(server)
			.post('/telemetry/public/csp-report')
			.set('Content-Type', 'application/csp-report')
			.send(JSON.stringify({ 'csp-report': { 'document-uri': SHEET, 'blocked-uri': SHEET, 'violated-directive': 'img-src' } }));
		const lines = logged();
		expect(lines).toHaveLength(1);
		expect(lines[0]).not.toContain(TOKEN);
		expect(lines[0]).not.toContain('?');
	});

	it('takes the Reporting API format and names inline and data sources by keyword', async () => {
		const res = await request(server)
			.post('/telemetry/public/csp-report')
			.set('Content-Type', 'application/reports+json')
			.send(
				JSON.stringify([
					{ type: 'csp-violation', body: { documentURL: 'https://emaus.cc/', effectiveDirective: 'script-src-elem', blockedURL: 'inline' } },
					{ type: 'csp-violation', body: { documentURL: 'https://emaus.cc/', effectiveDirective: 'img-src', blockedURL: 'data:image/png;base64,AAAA' } },
					{ type: 'deprecation', body: { message: 'not a CSP report' } },
				]),
			);
		expect(res.status).toBe(204);
		const lines = logged();
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain('blocked=inline');
		expect(lines[1]).toContain('blocked=data');
		expect(lines[1]).not.toContain('AAAA');
	});

	it('answers 204 to anything else without logging it', async () => {
		const res = await request(server)
			.post('/telemetry/public/csp-report')
			.set('Content-Type', 'application/json')
			.send({ hello: 'world' });
		expect(res.status).toBe(204);
		expect(logged()).toHaveLength(0);
	});

	it('stays ahead of the authentication gate of the rest of telemetry', async () => {
		const res = await request(server).post('/telemetry/metrics').send({});
		expect(res.status).toBe(401);
	});
});
