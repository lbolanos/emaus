// Guards on the flyer_options schema: it is a free-form JSON column written straight
// through PUT /retreats/:id, so the schema is the only thing standing between a
// coordinator and everyone else's flyer.
import { flyerOptionsSchema, flyerTemplateSchema, uploadFlyerAssetSchema } from '@repo/types';

const V2 = {
	layoutVersion: 2,
	blocks: [{ id: 'intro', slot: 'left', order: 0, visible: true }],
	images: { bodyBackground: '/jesus2.png' },
};

describe('flyerOptionsSchema', () => {
	describe('backwards compatibility', () => {
		it('accepts a v1 row with only text overrides', () => {
			const parsed = flyerOptionsSchema.parse({
				titleOverride: '',
				hopeOverride: 'Encuentro',
				showQrCodes: true,
				showPickupInfo: false,
			});

			expect(parsed.hopeOverride).toBe('Encuentro');
			expect(parsed.showPickupInfo).toBe(false);
			expect(parsed.layoutVersion).toBeUndefined();
		});

		it('accepts an empty object, filling in the defaults', () => {
			const parsed = flyerOptionsSchema.parse({});
			expect(parsed.showQrCodesLocation).toBe(true);
			expect(parsed.showQrCodesRegistration).toBe(true);
		});

		// z.object() drops undeclared keys silently, which is how a field survives or
		// vanishes on save. This is the check that catches a forgotten declaration.
		it('keeps the v2 layout fields through a parse', () => {
			const parsed = flyerOptionsSchema.parse(V2);
			expect(parsed.blocks).toHaveLength(1);
			expect(parsed.images?.bodyBackground).toBe('/jesus2.png');
			expect(parsed.layoutVersion).toBe(2);
		});
	});

	describe('images', () => {
		it.each([
			['an app preset', '/jesus2.png'],
			['an https URL', 'https://bucket.s3.us-east-2.amazonaws.com/public-assets/x.webp'],
			['an inline data URI', 'data:image/webp;base64,UklGRg=='],
		])('accepts %s', (_label, url) => {
			expect(flyerOptionsSchema.parse({ images: { logo: url } }).images?.logo).toBe(url);
		});

		it('treats an empty string as "use the preset" instead of failing', () => {
			// The client clears an image by sending ''; a 400 here is the recurring bug
			expect(flyerOptionsSchema.parse({ images: { logo: '' } }).images?.logo).toBeUndefined();
		});

		it.each([
			['javascript:', 'javascript:alert(1)'],
			['plain http', 'http://example.com/x.png'],
			['a non-image data URI', 'data:text/html;base64,PHNjcmlwdD4='],
			['a quote that would break out of url()', "https://x/y.png');background:red;//"],
			// Protocol-relative: `//host/x.png` inherits the page's scheme, so it is a
			// remote fetch dressed as an app path. The flyer page is public and
			// unauthenticated — every visitor's IP would reach that host.
			['a protocol-relative URL', '//attacker.example/x.png'],
			['a protocol-relative URL with a port', '//attacker.example:8080/x.png'],
		])('rejects %s', (_label, url) => {
			expect(flyerOptionsSchema.safeParse({ images: { logo: url } }).success).toBe(false);
		});

		it('rejects an image string beyond the inline bound', () => {
			const huge = `data:image/webp;base64,${'A'.repeat(1_000_001)}`;
			expect(flyerOptionsSchema.safeParse({ images: { logo: huge } }).success).toBe(false);
		});

		it('keeps the picture blocks: their URLs and their place in the layout', () => {
			const url = 'https://bucket.s3.us-east-1.amazonaws.com/public-assets/flyer-assets/x-image1.webp';
			const parsed = flyerOptionsSchema.parse({
				layoutVersion: 2,
				blocks: [{ id: 'image1', slot: 'right', order: 0, visible: true, width: 70 }],
				images: { image1: url, image2: '' },
			});
			expect(parsed.images?.image1).toBe(url);
			expect(parsed.images?.image2).toBeUndefined();
			expect(parsed.blocks?.[0]).toMatchObject({ id: 'image1', width: 70 });
		});

		it('holds the picture blocks to the same scheme rules as every other image', () => {
			expect(
				flyerOptionsSchema.safeParse({ images: { image1: '//attacker.example/x.png' } }).success,
			).toBe(false);
		});
	});

	describe('theme and block styles', () => {
		it('accepts a full theme', () => {
			const parsed = flyerOptionsSchema.parse({
				theme: {
					backgroundColor: '#ffffff',
					backgroundOpacity: 80,
					textColor: '#111827',
					headingColor: '#1d4ed8',
					textShadow: true,
					scrim: 'dark',
					scrimOpacity: 40,
				},
			});
			expect(parsed.theme?.scrim).toBe('dark');
		});

		it('accepts per-block overrides keyed by block id', () => {
			const parsed = flyerOptionsSchema.parse({
				blockStyles: { payment: { textColor: '#000000' } },
			});
			expect(parsed.blockStyles?.payment?.textColor).toBe('#000000');
		});

		it('rejects a made-up block id', () => {
			expect(
				flyerOptionsSchema.safeParse({ blockStyles: { nope: { textColor: '#000000' } } }).success,
			).toBe(false);
		});

		it.each([
			['a colour name', 'red'],
			['a short hex', '#fff'],
			['a colour with alpha', '#ffffffcc'],
			['something that is not a colour', 'url(evil)'],
		])('rejects %s', (_label, colour) => {
			expect(flyerOptionsSchema.safeParse({ theme: { textColor: colour } }).success).toBe(false);
		});

		it('rejects an opacity outside 0-100', () => {
			expect(flyerOptionsSchema.safeParse({ theme: { backgroundOpacity: 120 } }).success).toBe(
				false,
			);
			expect(flyerOptionsSchema.safeParse({ theme: { scrimOpacity: -5 } }).success).toBe(false);
		});

		it('rejects an invented scrim mode', () => {
			expect(flyerOptionsSchema.safeParse({ theme: { scrim: 'rainbow' } }).success).toBe(false);
		});

		it('takes an alignment per block, and only the three that exist', () => {
			const parsed = flyerOptionsSchema.parse({
				theme: { textAlign: 'center' },
				blockStyles: { contact: { textAlign: 'right' } },
			});
			expect(parsed.theme?.textAlign).toBe('center');
			expect(parsed.blockStyles?.contact?.textAlign).toBe('right');

			expect(flyerOptionsSchema.safeParse({ theme: { textAlign: 'justify' } }).success).toBe(false);
			expect(
				flyerOptionsSchema.safeParse({ blockStyles: { intro: { textAlign: 'middle' } } }).success,
			).toBe(false);
		});
	});

	// The editor's per-role panel writes all of these: a field the schema does
	// not declare is stripped on save and the design silently loses it
	describe('per-role typography, width and column gap (editor v3)', () => {
		it('keeps every per-role field through a parse', () => {
			const title = {
				family: 'oswald',
				scale: 135,
				color: '#14524d',
				align: 'right',
				shadow: true,
				backgroundColor: '#ffffff',
				backgroundOpacity: 40,
				iconColor: '#b45309',
			} as const;
			const parsed = flyerOptionsSchema.parse({
				theme: { columnGap: 96, fonts: { body: { family: 'mono' } } },
				blockStyles: { contact: { fonts: { title } } },
				blocks: [{ id: 'contact', slot: 'right', order: 0, visible: true, width: 70 }],
			});

			expect(parsed.blockStyles?.contact?.fonts?.title).toEqual(title);
			expect(parsed.theme?.columnGap).toBe(96);
			expect(parsed.theme?.fonts?.body?.family).toBe('mono');
			expect(parsed.blocks?.[0]?.width).toBe(70);
		});

		it('rejects a size, colour, width or gap outside what the editor offers', () => {
			const bad = [
				{ blockStyles: { contact: { fonts: { title: { scale: 4 } } } } },
				{ blockStyles: { contact: { fonts: { title: { scale: 201 } } } } },
				{ blockStyles: { contact: { fonts: { title: { iconColor: 'red' } } } } },
				{ blockStyles: { contact: { fonts: { emphasis: { family: 'comic-sans' } } } } },
				{ blocks: [{ id: 'contact', slot: 'right', order: 0, visible: true, width: 40 }] },
				{ theme: { columnGap: 201 } },
				{ theme: { columnGap: -1 } },
			];
			for (const options of bad) {
				expect(flyerOptionsSchema.safeParse(options).success).toBe(false);
			}
		});
	});

	describe('bounds', () => {
		it('rejects an absurd number of blocks', () => {
			const blocks = Array.from({ length: 500 }, () => ({
				id: 'intro',
				slot: 'left',
				order: 0,
				visible: true,
			}));
			expect(flyerOptionsSchema.safeParse({ blocks }).success).toBe(false);
		});

		it('rejects an unknown block id or slot', () => {
			expect(
				flyerOptionsSchema.safeParse({
					blocks: [{ id: 'nope', slot: 'left', order: 0, visible: true }],
				}).success,
			).toBe(false);
			expect(
				flyerOptionsSchema.safeParse({
					blocks: [{ id: 'intro', slot: 'nowhere', order: 0, visible: true }],
				}).success,
			).toBe(false);
		});

		it('rejects a novel pasted into a text override', () => {
			expect(
				flyerOptionsSchema.safeParse({ hopeOverride: 'x'.repeat(2001) }).success,
			).toBe(false);
		});

		it('still accepts a long-but-reasonable description', () => {
			expect(
				flyerOptionsSchema.safeParse({ encounterDescriptionOverride: 'x'.repeat(1500) }).success,
			).toBe(true);
		});
	});
});

describe('flyerTemplateSchema', () => {
	const base = {
		id: '11111111-1111-4111-8111-111111111111',
		name: 'Diseño',
		layout: V2,
		createdAt: new Date(),
		updatedAt: new Date(),
	};

	it('accepts both scopes', () => {
		expect(flyerTemplateSchema.safeParse({ ...base, scope: 'personal' }).success).toBe(true);
		expect(
			flyerTemplateSchema.safeParse({
				...base,
				scope: 'community',
				communityId: '22222222-2222-4222-8222-222222222222',
			}).success,
		).toBe(true);
	});

	it('rejects an invented scope', () => {
		expect(flyerTemplateSchema.safeParse({ ...base, scope: 'global' }).success).toBe(false);
	});

	it('requires a name', () => {
		expect(flyerTemplateSchema.safeParse({ ...base, scope: 'personal', name: '  ' }).success).toBe(
			false,
		);
	});
});

describe('uploadFlyerAssetSchema', () => {
	const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';

	it.each(['image1', 'image2'])('accepts an upload for the %s picture block', (kind) => {
		expect(uploadFlyerAssetSchema.safeParse({ body: { kind, dataUrl } }).success).toBe(true);
	});

	it('rejects a kind no flyer slot uses', () => {
		expect(uploadFlyerAssetSchema.safeParse({ body: { kind: 'image3', dataUrl } }).success).toBe(false);
	});
});
