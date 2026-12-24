import { NextFunction, Request, Response } from 'express';

/**
 * Upper bound for the number of values (list items plus object properties, at any depth) a JSON
 * body may carry.
 *
 * express.json bounds the bytes; this bounds the work of validating them, which grows with the
 * number of values. A `.max()` in a schema does not replace it: zod visits every item anyway.
 * The largest legitimate request is a participant import: 50 rows per batch, about 3,600 values.
 */
export const MAX_BODY_VALUES = 10_000;

/** Iterative on purpose: a deeply nested body must not exhaust the call stack. */
export function exceedsValueLimit(root: unknown, limit: number = MAX_BODY_VALUES): boolean {
	let count = 0;
	const pending: unknown[] = [root];

	while (pending.length > 0) {
		const node = pending.pop();
		if (node === null || typeof node !== 'object') continue;

		if (Array.isArray(node)) {
			count += node.length;
			if (count > limit) return true;
			for (const item of node) {
				if (item !== null && typeof item === 'object') pending.push(item);
			}
			continue;
		}

		for (const key of Object.keys(node)) {
			count += 1;
			if (count > limit) return true;
			const value = (node as Record<string, unknown>)[key];
			if (value !== null && typeof value === 'object') pending.push(value);
		}
	}

	return false;
}

/** Must run right after the JSON parsers, before anything reads or validates the body. */
export const bodyValueLimit = (req: Request, _res: Response, next: NextFunction) => {
	if (!exceedsValueLimit(req.body)) return next();
	// Same shape body-parser uses, so errorHandler answers its usual 413.
	next(Object.assign(new Error('Request body has too many values'), {
		status: 413,
		type: 'entity.too.large',
	}));
};
