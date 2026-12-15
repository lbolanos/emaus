import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Proof that a request to the REST API comes from the MCP tools of THIS
 * process (specs/mcp-server, R5).
 *
 * The tools call the REST with the caller's bearer token. Outside the tools
 * that token must be worth nothing: through the REST it would reach health
 * data, cancellations and the token management, none of which is in the
 * catalog. So the REST takes a token on `/api/mcp` and `whoami` only, plus
 * the calls that carry this proof — an HMAC under a secret generated at boot
 * that never leaves the process. A client holding a valid token cannot make
 * one, and a proof only covers the method and address it was made for.
 */
export const LOOPBACK_HEADER = 'x-emaus-mcp-loopback';

const WINDOW_MS = 60_000;
const MAC_BYTES = 32;
const secret = randomBytes(32);

const macOf = (bucket: number, target: string) =>
	createHmac('sha256', secret).update(`${bucket}:${target}`).digest();

/** `target` is `${method} ${path and query}` of the call about to be made. */
export function loopbackProof(target: string, now = Date.now()): string {
	const bucket = Math.floor(now / WINDOW_MS);
	return `${bucket}.${macOf(bucket, target).toString('base64url')}`;
}

export function isLoopbackProof(proof: unknown, target: string, now = Date.now()): boolean {
	if (typeof proof !== 'string' || proof.length > 100) return false;
	const dot = proof.indexOf('.');
	const bucket = Number(proof.slice(0, dot));
	if (!Number.isSafeInteger(bucket)) return false;
	// The window may have turned between the call and this check.
	const current = Math.floor(now / WINDOW_MS);
	if (Math.abs(current - bucket) > 1) return false;
	const given = Buffer.from(proof.slice(dot + 1), 'base64url');
	if (given.length !== MAC_BYTES) return false;
	return timingSafeEqual(given, macOf(bucket, target));
}
