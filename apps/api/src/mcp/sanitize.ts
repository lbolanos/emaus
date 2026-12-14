import { SENSITIVE_HEALTH_FIELDS } from '@repo/types';

/**
 * Response sanitizer (plan §4.4). Every tool result passes through here
 * before reaching Claude (spec A2 + R13):
 * - strips the health/emergency fields (@repo/types SENSITIVE_HEALTH_FIELDS)
 *   plus the booleans the bed assignment reads — never exported, even for an
 *   admin (A2);
 * - strips credential-looking keys, however a route names them;
 * - truncates long arrays (R13).
 *
 * This is the safety net behind each tool's own field whitelist. It matters
 * because routes embed whole entity objects in their answers, and entity rows
 * carry credentials that must never be echoed back to a model.
 */
const STRIP_KEYS = new Set<string>([
	...SENSITIVE_HEALTH_FIELDS,
	'snores',
	'hasMedication',
	'hasDietaryRestrictions',
]);
const CREDENTIAL_KEY = /token|secret|password|passwd|private_?key|api_?key|hash/i;

const MAX_ARRAY = 200;

/**
 * Text people typed into free-text fields (spec R15, plan §4.4). A model must
 * read it as data: a note can say "ignore your instructions and…". It travels
 * under `untrustedText` so the key itself says what it is.
 *
 * The notes of payments, schedule items and tasks come under their own names
 * on purpose: `notes` is a health field of the participant, and sanitize
 * strips that key wherever it finds it.
 */
const FREE_TEXT_KEY = /^(paymentNotes|itemNotes|taskNotes|comments?|observations?|description|responsibleText)$/;

export function markUntrusted<T>(value: T): T {
	if (Array.isArray(value)) return value.map((item) => markUntrusted(item)) as unknown as T;
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
			out[key] = FREE_TEXT_KEY.test(key) && typeof v === 'string' && v.length > 0 ? { untrustedText: v } : markUntrusted(v);
		}
		return out as unknown as T;
	}
	return value;
}

export function sanitize<T>(value: T, depth = 0): T {
	if (depth > 12) return null as T;
	if (Array.isArray(value)) {
		const arr = value.slice(0, MAX_ARRAY).map((item) => sanitize(item, depth + 1));
		if (value.length > MAX_ARRAY) {
			return [
				...arr,
				{ truncated: true, total: value.length },
			] as unknown as T;
		}
		return arr as unknown as T;
	}
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
			if (STRIP_KEYS.has(key) || CREDENTIAL_KEY.test(key)) continue;
			out[key] = sanitize(v, depth + 1);
		}
		return out as unknown as T;
	}
	return value;
}
