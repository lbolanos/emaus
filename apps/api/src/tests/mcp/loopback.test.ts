import { LOOPBACK_HEADER, isLoopbackProof, loopbackProof } from '../../mcp/loopback';

const TARGET = 'GET /api/participants?retreatId=r-1';

describe('loopback proof (the tools calling the REST, R5)', () => {
	it('is accepted for the call it was made for, now and on either side of a window edge', () => {
		const now = Date.now();
		expect(isLoopbackProof(loopbackProof(TARGET, now), TARGET, now)).toBe(true);
		// The window may have turned between the call and the check.
		expect(isLoopbackProof(loopbackProof(TARGET, now - 59_000), TARGET, now)).toBe(true);
		expect(isLoopbackProof(loopbackProof(TARGET, now + 59_000), TARGET, now)).toBe(true);
	});

	it('is refused for another call, when stale, and when it is not a proof at all', () => {
		expect(isLoopbackProof(loopbackProof('GET /api/payments'), TARGET)).toBe(false);
		// Same route, another method or query: another call.
		expect(isLoopbackProof(loopbackProof('POST /api/participants?retreatId=r-1'), TARGET)).toBe(false);
		expect(isLoopbackProof(loopbackProof('GET /api/participants?retreatId=r-2'), TARGET)).toBe(false);
		// Ten minutes old is beyond any window edge.
		expect(isLoopbackProof(loopbackProof(TARGET, Date.now() - 10 * 60_000), TARGET)).toBe(false);
		for (const garbage of [undefined, null, '', 'x', 'a'.repeat(64), '1.' + 'a'.repeat(43), `${'9'.repeat(20)}.${'a'.repeat(43)}`]) {
			expect(isLoopbackProof(garbage, TARGET)).toBe(false);
		}
	});

	it('carries the name the REST reads, and never the same value twice in a row for one call', () => {
		expect(LOOPBACK_HEADER).toBe('x-emaus-mcp-loopback');
		expect(loopbackProof(TARGET)).not.toBe(loopbackProof(TARGET, Date.now() + 60_000));
	});
});
