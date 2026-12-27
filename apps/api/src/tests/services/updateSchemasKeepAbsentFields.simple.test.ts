import * as types from '@repo/types';
import { z } from 'zod';

/**
 * Since zod 4 a `.default()` fires inside `.optional()` and `.partial()`. A body schema
 * built that way turns "change the notes" into "change the notes and reset everything
 * that has a default", and the routes with `assignParsedBody` store what the parser
 * returns. `partialForUpdate` (packages/types/src/partial.ts) is the way to write one.
 */

const exportedSchemas = Object.entries(types as Record<string, unknown>).filter(
	(entry): entry is [string, z.ZodType] => entry[1] instanceof z.ZodType,
);

/** Paths where an absent field would come out of the parser with a value. */
function defaultsInsideOptional(schema: z.core.$ZodType, path: string, seen: Set<unknown>): string[] {
	if (seen.has(schema)) return [];
	seen.add(schema);
	const inside = (inner: z.core.$ZodType, key = '') =>
		defaultsInsideOptional(inner, key ? `${path}.${key}` : path, seen);

	if (schema instanceof z.ZodOptional) {
		let inner: z.core.$ZodType = schema.def.innerType;
		while (inner instanceof z.ZodOptional || inner instanceof z.ZodNullable) inner = inner.def.innerType;
		if (inner instanceof z.ZodDefault || inner instanceof z.ZodPrefault) return [path];
		return inside(schema.def.innerType);
	}
	if (schema instanceof z.ZodObject) {
		return Object.entries(schema.shape).flatMap(([key, field]) => inside(field, key));
	}
	if (schema instanceof z.ZodArray) return inside(schema.def.element, '[]');
	if (schema instanceof z.ZodRecord) return inside(schema.def.valueType, '{}');
	if (schema instanceof z.ZodUnion) return schema.def.options.flatMap((option) => inside(option));
	if (schema instanceof z.ZodPipe) return [...inside(schema.def.in), ...inside(schema.def.out)];
	if (schema instanceof z.ZodLazy) return inside(schema.def.getter());
	if (
		schema instanceof z.ZodNullable ||
		schema instanceof z.ZodDefault ||
		schema instanceof z.ZodPrefault
	) {
		return inside(schema.def.innerType);
	}
	return [];
}

describe('shared schemas: an absent field stays absent', () => {
	it('finds a default inside an optional (control)', () => {
		const partial = z.object({ body: z.object({ a: z.string().default('x') }).partial() });
		expect(partial.parse({ body: {} })).toEqual({ body: { a: 'x' } });
		expect(defaultsInsideOptional(partial, 'S', new Set())).toEqual(['S.body.a']);
	});

	it('no exported schema has one', () => {
		expect(exportedSchemas.length).toBeGreaterThan(200);
		const found = exportedSchemas.flatMap(([name, schema]) =>
			defaultsInsideOptional(schema, name, new Set()),
		);
		expect(found).toEqual([]);
	});

	it('editing the notes of a pre-retreat task touches nothing else', () => {
		const { body } = types.UpdateRetreatPreRetreatTaskSchema.shape;
		expect(body.parse({ notes: 'Llamar al párroco' })).toEqual({ notes: 'Llamar al párroco' });
		expect(body.parse({ status: 'done', sortOrder: 4 })).toEqual({ status: 'done', sortOrder: 4 });
		expect(body.safeParse({ status: 'nope' }).success).toBe(false);
	});

	it('partialForUpdate keeps null, the other rules and nested defaults', () => {
		const schema = types.partialForUpdate(
			z.object({
				name: z.string().min(1).default('x'),
				note: z.string().default('y').nullable(),
				options: z.object({ visible: z.boolean().default(true) }).optional(),
			}),
		);
		expect(schema.parse({})).toEqual({});
		expect(schema.parse({ note: null })).toEqual({ note: null });
		expect(schema.safeParse({ name: '' }).success).toBe(false);
		// A default inside a nested object still applies once the object is sent.
		expect(schema.parse({ options: {} })).toEqual({ options: { visible: true } });
	});
});

describe('shared schemas: what zod 4 validates differently', () => {
	// Rows created by batch migrations have the shape of a UUID without its version and
	// variant bits; `z.uuid()` rejects them and every edit of those rows would answer 400.
	const LEGACY_ID = 'd3b07384-d9a0-0c9b-0f5a-9b1deb4d3b7d';

	it('accepts the ids that batch migrations wrote', () => {
		const result = types.UpdateMessageTemplateSchema.safeParse({
			params: { id: LEGACY_ID },
			body: { name: 'Bienvenida' },
		});
		expect(result.success).toBe(true);
		expect(types.UpdateMessageTemplateSchema.shape.params.safeParse({ id: 'x' }).success).toBe(false);
	});

	it('cloning a retreat without `sections` still selects none of them', () => {
		const { sections } = types.cloneRetreatFromSchema.shape.body.parse({
			sourceRetreatId: LEGACY_ID,
		});
		expect(Object.keys(sections).length).toBe(9);
		expect(Object.values(sections).every((value) => value === false)).toBe(true);
	});

	it('a flyer can style some blocks without listing all of them', () => {
		const options = types.flyerOptionsSchema.parse({ blockStyles: { location: {} } });
		expect(Object.keys(options.blockStyles ?? {})).toEqual(['location']);
		expect(types.flyerOptionsSchema.safeParse({ blockStyles: { nope: {} } }).success).toBe(false);
	});

	it('a link with a leading space is rejected, not stored as it came', () => {
		expect(types.httpUrlSchema.safeParse(' https://emaus.cc').success).toBe(false);
		expect(types.httpUrlSchema.parse('https://emaus.cc')).toBe('https://emaus.cc');
	});
});
