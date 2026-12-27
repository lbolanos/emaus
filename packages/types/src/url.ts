import { z } from 'zod';

// SECURITY: `z.string().url()` also accepts `javascript:` and `data:`. Anything
// that ends up in an `:href` has to be http(s): a stored `javascript:` link is
// stored XSS on whichever page renders it, including public ones.
// The refine goes first: `.url()` trims since zod 4, and most routes store the raw
// body, so a link with a leading space would pass here and be saved with the space.
export const httpUrlSchema = z
	.string()
	.refine((u) => /^https?:\/\//i.test(u), {
		message: 'La URL debe iniciar con http:// o https://',
	})
	.url();

// A form clears a link by sending an empty string. It means "no link", not an
// invalid one — a bare `.optional()` would answer 400 for the empty case.
export const optionalHttpUrlSchema = z.preprocess(
	(val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
	httpUrlSchema.optional(),
);

export const nullableHttpUrlSchema = z.preprocess(
	(val) => (typeof val === 'string' && val.trim() === '' ? null : val),
	httpUrlSchema.nullable().optional(),
);
