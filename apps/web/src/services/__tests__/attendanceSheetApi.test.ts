/**
 * Round 5, B2 (2026-12-14): the public attendance sheet answers only to a link
 * that carries a per-meeting token. The web obtains the link from the API and
 * sends the token with every call to the sheet.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('axios', () => {
	const instance = {
		get: mocks.get,
		post: mocks.post,
		put: vi.fn(),
		delete: vi.fn(),
		interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
	};
	const defaults = { baseURL: '', withCredentials: false };
	return {
		default: { ...instance, defaults, create: vi.fn(() => instance) },
		defaults,
		create: vi.fn(() => instance),
	};
});

vi.mock('@/utils/csrf', () => ({
	setupCsrfInterceptor: vi.fn(),
	getCsrfToken: vi.fn(async () => 'csrf-token'),
}));

vi.mock('@/config/runtimeConfig', () => ({
	getApiUrl: () => 'http://localhost:3001/api',
}));

import { getAttendanceLink, getPublicAttendance, togglePublicAttendance } from '@/services/api';

const SHEET = '/communities/public/attendance/c1/m1';

describe('public attendance sheet calls carry the link token (round 5, B2)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('asks the API for the link instead of building it from the ids', async () => {
		mocks.get.mockResolvedValue({
			data: { attendanceToken: 'a'.repeat(32), url: 'https://emaus.cc/public/attendance/c1/m1?t=aaaa' },
		});

		const link = await getAttendanceLink('c1', 'm1');

		expect(mocks.get).toHaveBeenCalledWith('/communities/c1/meetings/m1/attendance-link');
		expect(link).toBe('https://emaus.cc/public/attendance/c1/m1?t=aaaa');
	});

	it('opens the sheet with the token', async () => {
		mocks.get.mockResolvedValue({ data: { members: [] } });

		await getPublicAttendance('c1', 'm1', 'token-abc');

		expect(mocks.get).toHaveBeenCalledWith(SHEET, { params: { t: 'token-abc' } });
	});

	it('marks attendance with the same token', async () => {
		mocks.post.mockResolvedValue({ data: { success: true } });
		const data = { memberId: 'member-1', attended: true, recaptchaToken: 'rc' };

		await togglePublicAttendance('c1', 'm1', 'token-abc', data);

		expect(mocks.post).toHaveBeenCalledWith(SHEET, data, { params: { t: 'token-abc' } });
	});
});
