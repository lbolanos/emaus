/**
 * Round 5, B2 (2026-12-14): the public attendance sheet's link carries a token
 * the API issues. "Confirmar" no longer points at a URL built from two ids: it
 * asks for the link and then opens it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
	getMyCommunities: vi.fn(),
	getAttendanceLink: vi.fn(),
	assign: vi.fn(),
}));

vi.mock('@/services/api', () => ({
	getMyCommunities: (...args: unknown[]) => mocks.getMyCommunities(...args),
	getAttendanceLink: (...args: unknown[]) => mocks.getAttendanceLink(...args),
}));

import MyCommunitiesView from '../MyCommunitiesView.vue';

enableAutoUnmount(afterEach);

const ENTRY = {
	community: { id: 'community-1', name: 'Comunidad de Prueba', city: 'CDMX', state: 'CDMX' },
	upcomingMeetings: [{ id: 'meeting-1', title: 'Reunión', startDate: '2027-01-05T18:00:00.000Z' }],
	_nextMeeting: null,
};

describe('MyCommunitiesView — the attendance link (round 5, B2)', () => {
	let originalLocation: PropertyDescriptor | undefined;

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getMyCommunities.mockResolvedValue([ENTRY]);
		mocks.getAttendanceLink.mockResolvedValue('https://emaus.cc/public/attendance/community-1/meeting-1?t=token');
		originalLocation = Object.getOwnPropertyDescriptor(window, 'location');
		Object.defineProperty(window, 'location', {
			configurable: true,
			writable: true,
			value: { ...window.location, assign: mocks.assign },
		});
	});

	afterEach(() => {
		if (originalLocation) Object.defineProperty(window, 'location', originalLocation);
	});

	it('asks the API for the link and opens it', async () => {
		const wrapper = mount(MyCommunitiesView, {
			attachTo: document.body,
			global: { mocks: { $t: (key: string) => key } },
		});
		await flushPromises();

		const button = wrapper.find('button');
		expect(button.exists()).toBe(true);
		expect(button.attributes('href')).toBeUndefined();

		await button.trigger('click');
		await flushPromises();

		expect(mocks.getAttendanceLink).toHaveBeenCalledWith('community-1', 'meeting-1');
		expect(mocks.assign).toHaveBeenCalledWith(
			'https://emaus.cc/public/attendance/community-1/meeting-1?t=token',
		);
	});

	it('says so when the link cannot be issued, and opens nothing', async () => {
		mocks.getAttendanceLink.mockRejectedValue(new Error('403'));
		const wrapper = mount(MyCommunitiesView, {
			attachTo: document.body,
			global: { mocks: { $t: (key: string) => key } },
		});
		await flushPromises();

		await wrapper.find('button').trigger('click');
		await flushPromises();

		expect(mocks.assign).not.toHaveBeenCalled();
		expect(wrapper.text()).toContain('community.attendance.linkError');
	});
});
