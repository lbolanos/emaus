/**
 * Copies from a request body only the listed fields that are actually present.
 *
 * `validateRequest` checks a body against its schema but, unless asked with
 * `assignParsedBody`, hands the controller the body as it arrived. A service
 * that then does `repo.update(id, body)` or `Object.assign(entity, body)` lets
 * a client write columns no form edits: `retreatId` moves the row to another
 * retreat, and `id` followed by `save()` rewrites a DIFFERENT row. Services
 * that take a body name what they accept with this (round 6, 2026-12-24).
 */
export function pickFields<K extends string>(
	data: unknown,
	keys: readonly K[],
): Partial<Record<K, any>> {
	const picked: Partial<Record<K, any>> = {};
	if (!data || typeof data !== 'object') return picked;
	for (const key of keys) {
		if (Object.prototype.hasOwnProperty.call(data, key) && (data as any)[key] !== undefined) {
			picked[key] = (data as any)[key];
		}
	}
	return picked;
}
