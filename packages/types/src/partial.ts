import { z } from 'zod';

/** What is left of a field once its `.default()` (and an outer `.optional()`) is taken off. */
type WithoutDefault<T> =
	T extends z.ZodDefault<infer Inner>
		? WithoutDefault<Inner>
		: T extends z.ZodPrefault<infer Inner>
			? WithoutDefault<Inner>
			: T extends z.ZodOptional<infer Inner>
				? WithoutDefault<Inner>
				: T;

type PartialUpdateShape<Shape extends z.ZodRawShape> = {
	-readonly [Key in keyof Shape]: z.ZodOptional<WithoutDefault<Shape[Key]>>;
};

function withoutDefault(field: z.core.$ZodType): z.ZodType {
	if (
		field instanceof z.ZodDefault ||
		field instanceof z.ZodPrefault ||
		field instanceof z.ZodOptional
	) {
		return withoutDefault(field.def.innerType);
	}
	if (field instanceof z.ZodNullable) return withoutDefault(field.def.innerType).nullable();
	return field as z.ZodType;
}

/**
 * Body of an update endpoint: every field optional, and an absent field stays absent.
 *
 * Use it instead of `.partial()`. Since zod 4 a `.default()` still fires inside
 * `.partial()`, so an update that only carries `notes` would come out of the parser with
 * `status: 'pending'` and `sortOrder: 0`, and a route that stores the parsed body
 * (`assignParsedBody`) would overwrite both columns without any error.
 */
export function partialForUpdate<Shape extends z.ZodRawShape>(
	schema: z.ZodObject<Shape>,
): z.ZodObject<PartialUpdateShape<Shape>> {
	const shape: Record<string, z.ZodType> = {};
	for (const [key, field] of Object.entries(schema.shape)) {
		shape[key] = withoutDefault(field).optional();
	}
	return z.object(shape) as unknown as z.ZodObject<PartialUpdateShape<Shape>>;
}
