import { SENSITIVE_HEALTH_FIELDS } from '@repo/types';

/**
 * Response sanitizer (plan §4.4). Every tool result passes through here
 * before reaching Claude (spec A2 + R13):
 * - strips the health/emergency fields (@repo/types SENSITIVE_HEALTH_FIELDS)
 *   plus the booleans the bed assignment reads — never exported, even for an
 *   admin (A2);
 * - strips credential-looking keys if a route ever leaks one;
 * - truncates long arrays (R13).
 */
const STRIP_KEYS = new Set<string>([
	...SENSITIVE_HEALTH_FIELDS,
	'snores',
	'hasMedication',
	'hasDietaryRestrictions',
	'password',
	'tokenHash',
	'token',
]);

const MAX_ARRAY = 200;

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
			if (STRIP_KEYS.has(key)) continue;
			out[key] = sanitize(v, depth + 1);
		}
		return out as unknown as T;
	}
	return value;
}
