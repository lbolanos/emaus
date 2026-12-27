import { z } from 'zod';
import { partialForUpdate } from './partial';

// Testimonial visibility enum
export const TestimonialVisibilityEnum = z.enum([
	'public',
	'friends',
	'retreat_participants',
	'private',
]);
export type TestimonialVisibility = z.infer<typeof TestimonialVisibilityEnum>;

// Testimonial schema
export const testimonialSchema = z.object({
	id: z.number(),
	userId: z.guid(),
	retreatId: z.guid().nullable(),
	content: z.string().min(10).max(2000),
	visibility: TestimonialVisibilityEnum.default('private'),
	allowLandingPage: z.boolean().default(false),
	approvedForLanding: z.boolean().default(false),
	createdAt: z.coerce.date(),
	updatedAt: z.coerce.date(),
	// Join relations
	user: z
		.object({
			id: z.guid(),
			displayName: z.string(),
			photo: z.string().nullable().optional(),
		})
		.optional(),
	retreat: z
		.object({
			id: z.guid(),
			parish: z.string(),
		})
		.optional(),
});
export type Testimonial = z.infer<typeof testimonialSchema>;

// --- API Request Schemas ---

export const createTestimonialSchema = z.object({
	body: z.object({
		content: z.string().min(10).max(2000),
		retreatId: z.guid().nullable(),
		visibility: TestimonialVisibilityEnum.default('private'),
		allowLandingPage: z.boolean().default(false),
	}),
});

export const updateTestimonialSchema = z.object({
	body: partialForUpdate(
		z.object({
			content: z.string().min(10).max(2000).optional(),
			visibility: TestimonialVisibilityEnum.optional(),
			allowLandingPage: z.boolean().optional(),
		}),
	),
	params: z.object({ id: z.coerce.number() }),
});

export const getUserTestimonialsSchema = z.object({
	params: z.object({ userId: z.guid() }),
});

export const getRetreatTestimonialsSchema = z.object({
	params: z.object({ retreatId: z.guid() }),
});

export const approveLandingSchema = z.object({
	params: z.object({ id: z.coerce.number() }),
});

export const setDefaultVisibilitySchema = z.object({
	body: z.object({
		testimonialVisibilityDefault: TestimonialVisibilityEnum,
	}),
});
