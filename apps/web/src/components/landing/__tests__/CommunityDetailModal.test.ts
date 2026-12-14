/**
 * Round 5 (2026-12-14): the links a community saves (map, website, Facebook,
 * Instagram) are painted as `href` in this public modal. A stored link is data:
 * only one with a safe scheme becomes a link, so a `javascript:` value saved
 * before the schema restricted it cannot run on the landing.
 *
 * Icons and the vue-i18n `t: key => key` mock come from setup.ts.
 */
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import CommunityDetailModal from '../CommunityDetailModal.vue';

const COMMUNITY = {
	id: 'community-1',
	name: 'Comunidad de Prueba',
	city: 'CDMX',
	state: 'CDMX',
	address1: 'Calle 1',
	zipCode: '06600',
	country: 'México',
} as any;

const mountModal = (community: Record<string, unknown>) =>
	mount(CommunityDetailModal, {
		props: { open: true, community },
		global: {
			stubs: { teleport: true, transition: true },
			attachTo: document.body,
		},
	});

const hrefs = (html: string) => Array.from(html.matchAll(/href="([^"]*)"/g), (m) => m[1]);

const SAFE = {
	googleMapsUrl: 'https://maps.google.com/?q=19.4,-99.1',
	website: 'https://comunidad.example.com',
	facebookUrl: 'https://facebook.com/comunidad',
	instagramUrl: 'https://instagram.com/comunidad',
};

const UNSAFE = [
	'javascript:alert(1)',
	'data:text/html,<script>alert(1)</script>',
	'vbscript:msgbox(1)',
];

describe('CommunityDetailModal — enlaces guardados', () => {
	it('renders the four links when they are safe URLs', () => {
		const wrapper = mountModal({ ...COMMUNITY, ...SAFE });

		const links = hrefs(wrapper.html());
		for (const value of Object.values(SAFE)) {
			expect(links).toContain(value);
		}
	});

	it.each(UNSAFE)('never turns a stored %p link into an href', (value) => {
		const wrapper = mountModal({
			...COMMUNITY,
			googleMapsUrl: value,
			website: value,
			facebookUrl: value,
			instagramUrl: value,
			latitude: 19.4,
			longitude: -99.1,
		});

		const html = wrapper.html();
		expect(hrefs(html).some((href) => href === value)).toBe(false);
		expect(html).not.toContain('javascript:');
		expect(html).not.toContain('data:text/html');
		expect(html).not.toContain('vbscript:');
		// The map link falls back to a coordinates search, still a safe URL.
		expect(hrefs(html).some((href) => href.startsWith('https://www.google.com/maps/search/'))).toBe(true);
	});
});
