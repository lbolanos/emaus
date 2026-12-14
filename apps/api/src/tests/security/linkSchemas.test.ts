/**
 * Round 5 (2026-12-14): the links a community, a house or a profile can store
 * end up in `:href` on public pages (landing, flyer) and on profiles. They were
 * plain strings or `z.string().url()`, which admits `javascript:` and `data:`
 * — a stored XSS for whoever saves one.
 *
 * Schema-level: the API rejects them at the door; the web also refuses to turn
 * a stored unsafe value into an href.
 */
import {
	houseSchema,
	communitySchema,
	createCommunitySchema,
	updateCommunitySchema,
	publicRegisterCommunitySchema,
	UpdateSocialProfileSchema,
	httpUrlSchema,
	optionalHttpUrlSchema,
	nullableHttpUrlSchema,
} from '@repo/types';

const UNSAFE = [
	'javascript:alert(1)',
	'JavaScript:alert(1)',
	' javascript:alert(1)',
	'data:text/html,<script>alert(1)</script>',
	'vbscript:msgbox(1)',
	'file:///etc/passwd',
];

const house = (googleMapsUrl: unknown) => ({
	id: '00000000-0000-4000-8000-000000000001',
	name: 'Casa',
	address1: 'Calle 1',
	city: 'CDMX',
	state: 'CDMX',
	zipCode: '06600',
	country: 'México',
	capacity: 10,
	googleMapsUrl,
});

describe('stored links are http(s) only (round 5)', () => {
	it.each(UNSAFE)('httpUrlSchema rejects %p', (value) => {
		expect(httpUrlSchema.safeParse(value).success).toBe(false);
	});

	it.each(['https://example.com/ruta?a=1', 'http://example.com', 'https://maps.app.goo.gl/abc'])(
		'httpUrlSchema accepts %p',
		(value) => {
			expect(httpUrlSchema.safeParse(value).success).toBe(true);
		},
	);

	it('an empty link means "no link", not an invalid one', () => {
		expect(optionalHttpUrlSchema.parse('')).toBeUndefined();
		expect(optionalHttpUrlSchema.parse('   ')).toBeUndefined();
		expect(optionalHttpUrlSchema.parse(undefined)).toBeUndefined();
		expect(optionalHttpUrlSchema.parse('https://example.com')).toBe('https://example.com');
		expect(optionalHttpUrlSchema.safeParse(null).success).toBe(false);
		expect(nullableHttpUrlSchema.parse('')).toBeNull();
		expect(nullableHttpUrlSchema.parse(null)).toBeNull();
		expect(nullableHttpUrlSchema.parse(undefined)).toBeUndefined();
	});

	it.each(UNSAFE)('a house cannot be saved with googleMapsUrl = %p', (value) => {
		const result = houseSchema.safeParse(house(value));
		expect(result.success).toBe(false);
		if (!result.success) {
			// Fails for the link, not for something else in the fixture.
			expect(result.error.issues.map((issue) => issue.path[0])).toEqual(['googleMapsUrl']);
		}
	});

	it('a house can be saved with a valid map link or with the field cleared', () => {
		expect(houseSchema.safeParse(house('https://maps.google.com/?q=19.4,-99.1')).success).toBe(true);
		expect(houseSchema.parse(house('')).googleMapsUrl).toBeUndefined();
	});

	describe.each(['website', 'facebookUrl', 'instagramUrl', 'googleMapsUrl'] as const)(
		'community.%s',
		(field) => {
			const community = (value: unknown) => ({
				name: 'Comunidad',
				address1: 'Calle 1',
				city: 'CDMX',
				state: 'CDMX',
				zipCode: '06600',
				country: 'México',
				[field]: value,
			});

			it.each(UNSAFE)('create and update reject %p', (value) => {
				const created = createCommunitySchema.shape.body.safeParse(community(value));
				const updated = updateCommunitySchema.shape.body.safeParse(community(value));
				expect(created.success).toBe(false);
				expect(updated.success).toBe(false);
				if (!updated.success) {
					expect(updated.error.issues.map((issue) => issue.path[0])).toEqual([field]);
				}
			});

			it('the public registration form rejects it too', () => {
				const base = {
					name: 'Comunidad',
					address1: 'Calle 1',
					city: 'CDMX',
					state: 'CDMX',
					zipCode: '06600',
					country: 'México',
					latitude: 19.4,
					longitude: -99.1,
					contactName: 'Líder',
					contactEmail: 'lead@example.com',
				};
				expect(
					publicRegisterCommunitySchema.shape.body.safeParse({ ...base, [field]: 'javascript:alert(1)' })
						.success,
				).toBe(false);
			});

			it('a valid link passes and a cleared one is stored as no link', () => {
				const valid = communitySchema.shape[field].parse('https://example.com/pagina');
				expect(valid).toBe('https://example.com/pagina');
				expect(updateCommunitySchema.shape.body.safeParse(community('https://example.com')).success).toBe(
					true,
				);
				expect(communitySchema.shape[field].parse('')).toBe(
					field === 'googleMapsUrl' ? undefined : null,
				);
			});
		},
	);

	it('a profile website is a link, not any string', () => {
		const body = UpdateSocialProfileSchema.shape.body;
		for (const value of UNSAFE) {
			const result = body.safeParse({ website: value });
			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error.issues.map((issue) => issue.path[0])).toEqual(['website']);
			}
		}
		expect(body.safeParse({ website: 'https://example.com/yo' }).success).toBe(true);
		expect(body.parse({ website: '' }).website).toBeNull();
	});
});
