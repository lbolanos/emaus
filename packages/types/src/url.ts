import { z } from 'zod';

// SECURITY: `z.string().url()` also accepts `javascript:` and `data:`. Anything
// that ends up in an `:href` has to be http(s): a stored `javascript:` link is
// stored XSS on whichever page renders it, including public ones.
export const httpUrlSchema = z
	.string()
	.url()
	.refine((u) => /^https?:\/\//i.test(u), {
		message: 'La URL debe iniciar con http:// o https://',
	});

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
