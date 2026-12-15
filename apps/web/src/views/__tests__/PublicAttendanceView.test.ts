/**
 * Round 5, B2 (2026-12-14): the public attendance sheet answers only to a link
 * with a per-meeting token (`?t=`). The view sends it with every call, and an
 * old link without one says so instead of "not found".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
	getPublicAttendance: vi.fn(),
	togglePublicAttendance: vi.fn(),
	query: {} as Record<string, unknown>,
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({
		path: '/public/attendance/c1/m1',
		name: 'public-attendance',
		params: { communityId: 'c1', meetingId: 'm1' },
		query: mocks.query,
		fullPath: '/public/attendance/c1/m1',
		matched: [],
		meta: {},
	}),
	useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/services/api', () => ({
	getPublicAttendance: (...args: unknown[]) => mocks.getPublicAttendance(...args),
	togglePublicAttendance: (...args: unknown[]) => mocks.togglePublicAttendance(...args),
}));

vi.mock('@/services/recaptcha', () => ({
	getRecaptchaToken: vi.fn(async () => 'recaptcha-token'),
	warmRecaptcha: vi.fn(),
	RECAPTCHA_ACTIONS: { PUBLIC_ATTENDANCE_TOGGLE: 'toggle' },
}));

vi.mock('@/components/community/PublicJoinRequestModal.vue', () => ({
	default: { template: '<div class="join-modal-mock" />' },
}));

import PublicAttendanceView from '../PublicAttendanceView.vue';

enableAutoUnmount(afterEach);

const MEMBER = {
	id: 'member-1',
	state: 'active_member',
	participant: { firstName: 'Ana', lastName: 'Lopez', cellPhone: '5512345678', homePhone: '', workPhone: '' },
};

/** A fresh roster each time: the view writes `attended` on its members. */
const sheet = () => ({
	members: [{ ...MEMBER, participant: { ...MEMBER.participant } }],
	communityName: 'Comunidad de Prueba',
	meetingTitle: 'Reunión de Prueba',
	meetingStartDate: '2027-01-05T18:00:00.000Z',
	communityTimezone: 'America/Mexico_City',
});

describe('PublicAttendanceView — the link token (round 5, B2)', () => {
	const mountView = async () => {
		const wrapper = mount(PublicAttendanceView, {
			attachTo: document.body,
			global: { mocks: { $t: (key: string) => key } },
		});
		await flushPromises();
		return wrapper;
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.query = { t: 'token-abc' };
		mocks.getPublicAttendance.mockResolvedValue(sheet());
		mocks.togglePublicAttendance.mockResolvedValue(undefined);
	});

	it('opens the sheet with the token from the link', async () => {
		const wrapper = await mountView();

		expect(mocks.getPublicAttendance).toHaveBeenCalledWith('c1', 'm1', 'token-abc');
		expect(wrapper.text()).toContain('Comunidad de Prueba');
	});

	it('marks attendance with the same token', async () => {
		const wrapper = await mountView();

		await wrapper.find('.member-card').trigger('click');
		await flushPromises();

		expect(mocks.togglePublicAttendance).toHaveBeenCalledWith(
			'c1',
			'm1',
			'token-abc',
			expect.objectContaining({ memberId: 'member-1', attended: true }),
		);
	});

	it('sends no token when the link carries none, and says the link is no longer valid', async () => {
		mocks.query = {};
		const notFound = Object.assign(new Error('not found'), { response: { status: 404 } });
		mocks.getPublicAttendance.mockRejectedValue(notFound);

		const wrapper = await mountView();

		expect(mocks.getPublicAttendance).toHaveBeenCalledWith('c1', 'm1', '');
		expect(wrapper.text()).toContain('community.attendance.linkExpired');
	});

	it('a wrong token reads as not found', async () => {
		mocks.getPublicAttendance.mockRejectedValue(
			Object.assign(new Error('not found'), { response: { status: 404 } }),
		);

		const wrapper = await mountView();

		expect(wrapper.text()).toContain('community.attendance.notFound');
		expect(wrapper.text()).not.toContain('community.attendance.linkExpired');
	});

	it('a wrong token on a tap is reported, and the mark is not kept', async () => {
		mocks.togglePublicAttendance.mockRejectedValue(
			Object.assign(new Error('not found'), { response: { status: 404 } }),
		);
		const wrapper = await mountView();

		await wrapper.find('.member-card').trigger('click');
		await flushPromises();

		expect(mocks.togglePublicAttendance).toHaveBeenCalledWith('c1', 'm1', 'token-abc', expect.anything());
		expect(wrapper.text()).toContain('community.attendance.saveError');
		expect(wrapper.vm.members[0].attended).toBeUndefined();
	});
});
