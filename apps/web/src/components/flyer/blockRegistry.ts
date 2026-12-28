import { defineComponent, h, type Component, type PropType } from 'vue';
import type {
	FlyerBlockId,
	FlyerBlockLayout,
	FlyerBlockStyle,
	FlyerFontSlot,
	FlyerSlot,
} from '@repo/types';

import FlyerBlockIntro from './blocks/FlyerBlockIntro.vue';
import FlyerBlockStartTime from './blocks/FlyerBlockStartTime.vue';
import FlyerBlockEndTime from './blocks/FlyerBlockEndTime.vue';
import FlyerBlockLocation from './blocks/FlyerBlockLocation.vue';
import FlyerBlockContact from './blocks/FlyerBlockContact.vue';
import FlyerBlockPayment from './blocks/FlyerBlockPayment.vue';
import FlyerBlockWhatToBring from './blocks/FlyerBlockWhatToBring.vue';
import FlyerBlockRegistrationQr from './blocks/FlyerBlockRegistrationQr.vue';
import FlyerBlockImage from './blocks/FlyerBlockImage.vue';
import type { FlyerContent } from '@/composables/useFlyerContent';

/** The column renders every block as `<component :is :content>`; this binds
 *  which picture an image block shows without the column knowing about it. */
function imageBlock(imageKey: 'image1' | 'image2'): Component {
	return defineComponent({
		name: `FlyerBlock_${imageKey}`,
		props: { content: { type: Object as PropType<FlyerContent>, required: true } },
		setup: (props) => () => h(FlyerBlockImage, { content: props.content, imageKey }),
	});
}

export const FLYER_BLOCK_COMPONENTS: Record<FlyerBlockId, Component> = {
	intro: FlyerBlockIntro,
	startTime: FlyerBlockStartTime,
	endTime: FlyerBlockEndTime,
	location: FlyerBlockLocation,
	contact: FlyerBlockContact,
	payment: FlyerBlockPayment,
	whatToBring: FlyerBlockWhatToBring,
	registrationQr: FlyerBlockRegistrationQr,
	image1: imageBlock('image1'),
	image2: imageBlock('image2'),
};

/**
 * Which typography slots each block actually mixes — what the editor offers, in
 * display order. A block with two kinds of lettering shows two rows, not three.
 */
export const FLYER_BLOCK_FONT_SLOTS: Record<FlyerBlockId, FlyerFontSlot[]> = {
	// The paragraph and the "¡Atrévete!" badge; no heading of its own
	intro: ['emphasis', 'body'],
	startTime: ['title', 'emphasis', 'body'],
	endTime: ['title', 'emphasis', 'body'],
	location: ['title', 'emphasis', 'body'],
	// emphasis = the phone numbers and emails, monospaced as designed
	contact: ['title', 'emphasis', 'body'],
	// emphasis = the price plate
	payment: ['title', 'emphasis', 'body'],
	whatToBring: ['title', 'body'],
	// emphasis = the registration domain under the code, monospaced as designed
	registrationQr: ['title', 'emphasis', 'body'],
	// Pictures only: no lettering to tune
	image1: [],
	image2: [],
};

export const FLYER_SLOTS: FlyerSlot[] = ['left', 'right', 'wide'];

/**
 * Default arrangement, mirroring where each card sat in the original
 * absolutely-positioned layout so existing retreats keep their look.
 */
export const FLYER_DEFAULT_LAYOUT: FlyerBlockLayout[] = [
	{ id: 'intro', slot: 'left', order: 0, visible: true },
	{ id: 'startTime', slot: 'left', order: 1, visible: true },
	{ id: 'location', slot: 'left', order: 2, visible: true },
	{ id: 'endTime', slot: 'left', order: 3, visible: true },
	{ id: 'registrationQr', slot: 'right', order: 0, visible: true },
	{ id: 'contact', slot: 'right', order: 1, visible: true },
	{ id: 'payment', slot: 'right', order: 2, visible: true },
	{ id: 'whatToBring', slot: 'wide', order: 0, visible: true },
	// Off until an image is picked, so existing flyers keep their look
	{ id: 'image1', slot: 'right', order: 3, visible: false },
	{ id: 'image2', slot: 'right', order: 4, visible: false },
];

/** Built-in images used when a retreat has no override. */
export const FLYER_PRESET_IMAGES = {
	bodyBackground: '/jesus2.png',
	headerBackground: '/header_bck.png',
	footerBackground: '/footer.png',
} as const;

/**
 * How each block looks before the theme or a per-block override touches it: the colours
 * of the original flyer, block by block — blue for times and cost, green for the venue,
 * light text where the artwork turns dark at the bottom.
 *
 * They assume each block's default position on the default artwork, which is where the
 * original design put them. Move a light-text block up onto the pale half, or swap the
 * background image, and it will need its own colour — that is what the theme and the
 * per-block overrides in the editor are for.
 */
export const FLYER_BLOCK_STYLE_DEFAULTS: Record<FlyerBlockId, FlyerBlockStyle> = {
	// The intro was born in Playfair: kept as its default (used to be a hard-coded
	// inline style no editor control could reach) so the look is unchanged until
	// someone picks another typeface for it.
	intro: {
		textColor: '#111827',
		headingColor: '#1e40af',
		textShadow: false,
		textAlign: 'center',
		fonts: { emphasis: { family: 'playfair' }, body: { family: 'playfair' } },
	},
	startTime: { textColor: '#111827', headingColor: '#1d4ed8', textShadow: false, textAlign: 'left' },
	location: {
		textColor: '#000000',
		headingColor: '#15803d',
		textShadow: false,
		textAlign: 'left',
		// The house name was born --fb-text black; the emphasis slot's colour
		// default keeps it exactly that instead of inheriting the green heading
		fonts: { emphasis: { color: '#000000' } },
	},
	// Sits over the dark lower half of the original artwork, so it defaults to white
	// on white. The date reads headingColor too — it used to be a hard-coded amber
	// that no theme or block colour could reach.
	endTime: { textColor: '#ffffff', headingColor: '#ffffff', textShadow: true, textAlign: 'left' },
	registrationQr: {
		textColor: '#4b5563',
		headingColor: '#1d4ed8',
		textShadow: false,
		textAlign: 'center',
		// The domain plate under the code was born monospaced blue on its white
		// plate (font-mono + text-blue-700); now it is the emphasis slot's default
		fonts: { emphasis: { family: 'mono' } },
	},
	// The original hung contact off the right edge; now that is a default, not a
	// hard-coded class. Its numbers keep their designed monospaced look as the
	// emphasis slot's default (the font-mono class is gone from the block).
	contact: {
		textColor: '#111827',
		headingColor: '#374151',
		textShadow: false,
		textAlign: 'right',
		// Numbers and emails keep their born near-black (they were --fb-text)
		fonts: { emphasis: { family: 'mono', color: '#111827' } },
	},
	// The price plate was born Oswald on near-black (font-header + text-gray-900);
	// both stay as the emphasis slot's defaults so saved flyers render exactly as
	// they did, now reachable from the editor.
	payment: {
		textColor: '#374151',
		headingColor: '#1d4ed8',
		textShadow: false,
		textAlign: 'center',
		fonts: { emphasis: { family: 'oswald', color: '#111827' } },
	},
	whatToBring: {
		textColor: '#f3f4f6',
		headingColor: '#ffffff',
		textShadow: true,
		textAlign: 'left',
	},
	// Centred so a block narrowed with the resize edge sits in the middle
	image1: { textShadow: false, textAlign: 'center' },
	image2: { textShadow: false, textAlign: 'center' },
};

/**
 * Parts that deliberately ignore the theme, because their colour carries meaning
 * rather than decoration. Documented here so nobody "fixes" them by mistake:
 *
 * 1. The white plates behind both QR codes — scannability.
 * 2. The price pill in `payment` — the single most important figure on the flyer keeps
 *    guaranteed contrast even when its block has no box.
 * 3. The amber notice in `endTime` ("importante que tu familia asista") — a warning,
 *    not decoration; blending it into the palette loses its job.
 * 4. The green/blue chips in `contact` — green means phone and blue means email, which
 *    is the only cue before actually reading the value.
 */
export const FLYER_FIXED_COLOUR_PARTS = [
	'qr-plate',
	'payment-price-pill',
	'endtime-notice',
	'contact-channel-chips',
] as const;
