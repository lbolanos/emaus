import { describe, it, expect } from 'vitest';
import { publicMeetingSchedule } from '../publicMeetingSchedule';

// Zones on both sides of UTC: no runner timezone lets both pass if the helper
// goes back to the local getters or to the UTC digits.
describe('publicMeetingSchedule', () => {
	it('shows the weekday and time of the community, not the UTC ones', () => {
		expect(
			publicMeetingSchedule('2027-01-08T02:00:00.000Z', { timezone: 'America/Mexico_City' }),
		).toEqual({ dayKey: 'thursday', time: '20:00' });
		expect(publicMeetingSchedule('2027-01-07T18:30:00.000Z', { timezone: 'Asia/Tokyo' })).toEqual({
			dayKey: 'friday',
			time: '03:30',
		});
	});

	it('reads a community without a timezone in Mexico City', () => {
		for (const community of [{ timezone: null }, {}, null, undefined]) {
			expect(publicMeetingSchedule('2027-01-08T02:00:00.000Z', community)).toEqual({
				dayKey: 'thursday',
				time: '20:00',
			});
		}
	});

	it('prints midnight as 00:00', () => {
		expect(publicMeetingSchedule('2027-01-08T06:00:00.000Z', null)).toEqual({
			dayKey: 'friday',
			time: '00:00',
		});
	});

	it('gives nothing for an invalid date', () => {
		expect(publicMeetingSchedule('not a date', null)).toBeNull();
	});
});
