/**
 * Bounds what an unverified token can cost. bearerAuth runs before the API's
 * general limiter — it has to, to spare bearer requests the session flow —
 * so a flood of made-up tokens would otherwise reach the database unchecked.
 *
 * Only FAILED verifications are counted, per address, over the last minute.
 * Past the ceiling an address's tokens are refused without a lookup, good
 * ones included, until its failures age out. That is the trade-off, on
 * purpose: the REST could not tell a good token from a bad one without the
 * lookup, and the flood has to stop costing database reads. It lasts a
 * minute at most, and only for an address that failed 300 times in a minute.
 */
const CEILING = 300;
const WINDOW_MS = 60_000;

const failures = new Map<string, number[]>();

/** Off where the API's limiters are off: a development server with SKIP_RATE_LIMIT. */
const switchedOff = () => process.env.NODE_ENV === 'development' && process.env.SKIP_RATE_LIMIT === 'true';

const recent = (address: string, now: number): number[] => {
	const cutoff = now - WINDOW_MS;
	const kept = (failures.get(address) ?? []).filter((at) => at > cutoff);
	if (kept.length) failures.set(address, kept);
	else failures.delete(address);
	return kept;
};

export function tokenFailures(address: string, now = Date.now()): number {
	if (switchedOff()) return 0;
	return recent(address, now).length;
}

export function noteTokenFailure(address: string, now = Date.now()): void {
	if (switchedOff()) return;
	failures.set(address, [...recent(address, now), now]);
}

/** True while the address is past the ceiling: its tokens are refused without a lookup. */
export function addressSpentItsTokens(address: string, now = Date.now()): boolean {
	return tokenFailures(address, now) >= CEILING;
}

/** Tests only. */
export function forgetTokenFailures(): void {
	failures.clear();
}
