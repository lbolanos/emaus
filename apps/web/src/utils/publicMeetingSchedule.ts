import { getCommunityTimezone } from '@repo/utils';

export interface PublicMeetingSchedule {
	/** Lowercase English weekday, the key used by `landing.detail.days.*`. */
	dayKey: string;
	/** 24-hour clock, like the community's default meeting time. */
	time: string;
}

/**
 * Weekday and time of a public meeting as its community sees them, whatever the
 * visitor's own timezone is: a meeting on Thursday at 20:00 in Mexico City is
 * stored as 02:00 UTC on Friday.
 */
export function publicMeetingSchedule(
	startDate: string | Date,
	community: { timezone?: string | null } | null | undefined,
): PublicMeetingSchedule | null {
	const instant = new Date(startDate);
	if (Number.isNaN(instant.getTime())) return null;

	const timeZone = getCommunityTimezone(community);
	return {
		dayKey: instant.toLocaleDateString('en-US', { timeZone, weekday: 'long' }).toLowerCase(),
		time: instant.toLocaleTimeString('en-GB', {
			timeZone,
			hourCycle: 'h23',
			hour: '2-digit',
			minute: '2-digit',
		}),
	};
}
