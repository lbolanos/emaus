import { AppDataSource } from '../data-source';
import { User } from '../entities/user.entity';
import { UserProfile } from '../entities/userProfile.entity';
import { Participant } from '../entities/participant.entity';
import { In } from 'typeorm';
import {
	MENU_ROUTE_NAMES,
	DEFAULT_FAVORITE_MENU_ITEMS,
	FAVORITE_MENU_ITEMS_LIMIT,
} from '@repo/types';

const userRepository = AppDataSource.getRepository(User);
const userProfileRepository = AppDataSource.getRepository(UserProfile);
const participantRepository = AppDataSource.getRepository(Participant);

// favoriteMenuItems is a private sidebar preference and must never leave the
// owner's own GET /social/profile.
const toPublicProfile = (profile: UserProfile | null): UserProfile => {
	if (!profile) return {} as UserProfile;
	// `user` is the back-reference of the relation: if it ever comes loaded,
	// it carries the whole account.
	const { favoriteMenuItems, user, ...publicProfile } = profile as any;
	return publicProfile;
};

export interface UserProfileData {
	bio?: string | null;
	location?: string | null;
	website?: string | null;
	showEmail?: boolean;
	showPhone?: boolean;
	showRetreats?: boolean;
	interests?: string[];
	skills?: string[];
	favoriteMenuItems?: string[] | null;
}

// The menu routes the user visits most according to their own page_view
// telemetry, filtered to routes that actually have a menu item (page names
// like `community-dashboard` have no item and would waste a slot). Carries
// the view count so the suggestions popover can show WHY a route is offered.
const getTopViewedMenuRoutes = async (
	userId: string,
	limit: number,
): Promise<Array<{ route: string; views: number }>> => {
	const knownRoutes = new Set<string>(MENU_ROUTE_NAMES);
	const rows: Array<{ page: string | null; views: number }> = await AppDataSource.query(
		`SELECT json_extract(eventData, '$.page') AS page, COUNT(*) AS views
		 FROM telemetry_events
		 WHERE userId = ? AND eventType = 'page_view'
		 GROUP BY page
		 ORDER BY views DESC
		 LIMIT 50`,
		[userId],
	);
	return rows
		.filter((row) => !!row.page && knownRoutes.has(row.page))
		.map((row) => ({ route: row.page as string, views: Number(row.views) }))
		.slice(0, limit);
};

// First-use seed for sidebar favorites (specs/menu-favorites D5): the 5 menu
// items the user visits most, falling back to the aggregate default for users
// with no useful history.
export const seedFavoriteMenuItems = async (
	userId: string,
	profile: UserProfile,
): Promise<UserProfile> => {
	const seeded = await getTopViewedMenuRoutes(userId, 5);
	profile.favoriteMenuItems =
		seeded.length > 0
			? [...new Set(seeded.map((entry) => entry.route))]
			: [...DEFAULT_FAVORITE_MENU_ITEMS];
	return await userProfileRepository.save(profile);
};

// Suggestions for the favorites popover (specs/menu-favorites D10): the menu
// routes the user visits most that are NOT pinned yet — telemetry first, then
// the aggregate defaults, so the list degrades gracefully for users with no
// history. Computed on every read; never persisted. `views` is 0 for default
// entries with no telemetry of their own (the popover hides the count then).
export const getFavoriteSuggestions = async (
	userId: string,
	currentFavorites: string[],
): Promise<Array<{ route: string; views: number }>> => {
	const pinned = new Set(currentFavorites);
	const topViewed = await getTopViewedMenuRoutes(userId, 12);
	const byRoute = new Map<string, number>(
		topViewed.map((entry) => [entry.route, entry.views]),
	);
	const candidates = [
		...topViewed.map((entry) => entry.route),
		...DEFAULT_FAVORITE_MENU_ITEMS,
	];
	return [...new Set(candidates)]
		.filter((route) => !pinned.has(route))
		.map((route) => ({ route, views: byRoute.get(route) ?? 0 }))
		.slice(0, 5);
};

export const getUserProfile = async (userId: string): Promise<UserProfile | null> => {
	const profile = await userProfileRepository.findOne({
		where: { userId },
	});

	if (!profile) {
		// Create default profile if it doesn't exist (and seed its favorites —
		// the column would otherwise stay null until the next load).
		const newProfile = userProfileRepository.create({ userId });
		const saved = await userProfileRepository.save(newProfile);
		return await seedFavoriteMenuItems(userId, saved);
	}

	// null = favorites never initialized (column just added or fresh profile):
	// seed once. `[]` is a deliberate empty list and is left untouched.
	if (profile.favoriteMenuItems === null) {
		return await seedFavoriteMenuItems(userId, profile);
	}

	return profile;
};

export const updateUserProfile = async (
	userId: string,
	data: UserProfileData,
): Promise<UserProfile> => {
	const profile = await getUserProfile(userId);

	if (!profile) {
		throw new Error('Profile not found');
	}

	const dataToAssign = { ...data };
	// Private UI preference: dedupe and cap so a buggy client cannot grow it
	// unbounded (the zod schema caps it too — this is defense in depth).
	if (Array.isArray(dataToAssign.favoriteMenuItems)) {
		dataToAssign.favoriteMenuItems = [...new Set(dataToAssign.favoriteMenuItems)].slice(
			0,
			FAVORITE_MENU_ITEMS_LIMIT,
		);
	}

	Object.assign(profile, dataToAssign);
	return await userProfileRepository.save(profile);
};

/**
 * What another user may learn about someone's participant record: that it
 * exists. The record itself (id, phones, health, emergency contacts) is not
 * social data and never leaves through these endpoints.
 */
export interface ParticipantPresence {
	present: true;
}

const PARTICIPANT_PRESENT: ParticipantPresence = { present: true };

const normalizeEmail = (value?: string | null) => (value ?? '').trim().toLowerCase();

const toParticipantPresence = (linked: boolean): ParticipantPresence | undefined =>
	linked ? PARTICIPANT_PRESENT : undefined;

export const getPublicProfile = async (
	userId: string,
	viewerId?: string,
): Promise<{
	user: Record<string, unknown>;
	profile: UserProfile;
	participant?: ParticipantPresence;
	isFriend?: boolean;
	isFollowing?: boolean;
} | null> => {
	const user = await userRepository.findOne({
		where: { id: userId },
		relations: ['profile'],
	});

	if (!user) {
		return null;
	}

	let profile = user.profile;
	if (!profile) {
		profile = await getUserProfile(userId);
	}

	// The profile as its owner let it be seen: without the private UI
	// preference and without the relation back to the account.
	const filteredProfile = toPublicProfile(profile ?? null);

	// Check friendship and follow status
	let isFriend = false;
	let isFollowing = false;

	if (viewerId && viewerId !== userId) {
		const { Friend } = await import('../entities/friend.entity');
		const { Follow } = await import('../entities/follow.entity');
		const friendRepository = AppDataSource.getRepository(Friend);
		const followRepository = AppDataSource.getRepository(Follow);

		const friend = await friendRepository.findOne({
			where: [
				{ userId: viewerId, friendId: userId, status: 'accepted' },
				{ userId: userId, friendId: viewerId, status: 'accepted' },
			],
		});
		isFriend = !!friend;

		const follow = await followRepository.findOne({
			where: { followerId: viewerId, followingId: userId },
		});
		isFollowing = !!follow;
	}

	// The record is looked up only to answer "does this person have one?".
	const isParticipant = await participantRepository.exists({ where: { userId } });

	// An explicit object, not the entity: the profile view reads the name, the
	// photo and (when the owner allows it) the email. Nothing else of the
	// account —credentials, Google id, pending and verification state, the
	// unfiltered profile relation— belongs in another user's answer.
	const publicUser: Record<string, unknown> = {
		id: user.id,
		displayName: user.displayName,
		photo: user.photo,
		createdAt: user.createdAt,
	};
	if (profile.showEmail) {
		publicUser.email = user.email;
	}

	return {
		user: publicUser,
		profile: filteredProfile,
		participant: toParticipantPresence(isParticipant),
		isFriend,
		isFollowing,
	};
};

export const USER_SEARCH_LIMIT = 50;

export interface UserSearchResult {
	user: {
		id: string;
		displayName: string;
		photo?: string | null;
		createdAt?: Date;
		email?: string;
	};
	profile: UserProfile;
	participant?: ParticipantPresence;
}

export const searchUsers = async (
	query: string,
	filters: {
		interests?: string[];
		skills?: string[];
		location?: string;
		retreatId?: string;
	} = {},
): Promise<UserSearchResult[]> => {
	const { interests, skills, location, retreatId } = filters;

	// Escape LIKE wildcard characters to prevent injection
	const escapedQuery = query.replace(/[%_\\]/g, '\\$&');
	const queryBuilder = userRepository
		.createQueryBuilder('user')
		.select([
			'user.id',
			'user.email',
			'user.displayName',
			'user.photo',
			'user.createdAt',
		])
		.leftJoinAndSelect('user.profile', 'profile')
		// An invited account that was never activated is not a person you can
		// look up yet (NULL counts as "not pending" for rows older than the column).
		.where('COALESCE(user.isPending, 0) = :isPending', { isPending: false })
		// Searching by email is a membership oracle ("is this address
		// registered?"), so it only reaches people who chose to show it.
		.andWhere(
			"(user.displayName LIKE :query ESCAPE '\\' OR (user.email LIKE :query ESCAPE '\\' AND profile.showEmail = :shown))",
			{ query: `%${escapedQuery}%`, shown: true },
		)
		.orderBy('user.displayName', 'ASC')
		.take(USER_SEARCH_LIMIT);

	// Apply profile filters
	if (interests && interests.length > 0) {
		queryBuilder.andWhere('profile.interests LIKE :interests', {
			interests: `%${interests[0]}%`,
		});
	}

	if (skills && skills.length > 0) {
		queryBuilder.andWhere('profile.skills LIKE :skills', {
			skills: `%${skills[0]}%`,
		});
	}

	if (location) {
		queryBuilder.andWhere('profile.location LIKE :location', {
			location: `%${location}%`,
		});
	}

	// With a retreat filter, only people registered in that retreat count. It
	// has to be part of the query: filtering after the limit would hide anyone
	// who sorts past the first page.
	if (retreatId) {
		queryBuilder.andWhere(
			'EXISTS (SELECT 1 FROM participants registered WHERE registered.userId = user.id AND registered.retreatId = :retreatId)',
			{ retreatId },
		);
	}

	const users = await queryBuilder.getMany();
	const linkedUserIds = new Set<string>();
	if (users.length > 0) {
		const links = await participantRepository.find({
			where: retreatId
				? users.map((user) => ({ userId: user.id, retreatId }))
				: { userId: In(users.map((user) => user.id)) },
			select: ['userId'],
		});
		for (const link of links) linkedUserIds.add(link.userId!);
	}

	const results: UserSearchResult[] = [];

	for (const user of users) {
		const profile = user.profile || (await getUserProfile(user.id));
		results.push({
			user: {
				id: user.id,
				displayName: user.displayName,
				photo: user.photo,
				createdAt: user.createdAt,
				...(profile?.showEmail ? { email: user.email } : {}),
			},
			// Strip the private UI preference from search results too.
			profile: toPublicProfile(profile),
			participant: toParticipantPresence(linkedUserIds.has(user.id)),
		});
	}

	return results;
};

export type LinkErrorCode =
	| 'EMAIL_NOT_VERIFIED'
	| 'EMAIL_MISMATCH'
	| 'PARTICIPANT_ALREADY_LINKED'
	| 'USER_ALREADY_LINKED';

export class LinkUserError extends Error {
	constructor(
		public readonly code: LinkErrorCode,
		message: string,
	) {
		super(message);
		this.name = 'LinkUserError';
	}
}

/**
 * Links the signed-in user to a participant record. The only record a user
 * may claim is the one that already carries their own verified email: the
 * participant id alone (it travels in every retreat listing) is no proof.
 */
export const linkUserToParticipant = async (
	userId: string,
	participantId: string,
): Promise<{
	user: { id: string; displayName: string; participantId: string };
	participant: { firstName: string; lastName: string };
}> => {
	const user = await userRepository.findOneBy({ id: userId });

	if (!user) {
		throw new Error('User not found');
	}

	if (!user.emailVerified) {
		throw new LinkUserError(
			'EMAIL_NOT_VERIFIED',
			'Verifica tu correo antes de vincular un registro de participante',
		);
	}

	const participant = await participantRepository.findOneBy({ id: participantId });

	if (!participant) {
		throw new Error('Participant not found');
	}

	if (!normalizeEmail(participant.email) || normalizeEmail(participant.email) !== normalizeEmail(user.email)) {
		throw new LinkUserError(
			'EMAIL_MISMATCH',
			'Solo puedes vincular el registro que lleva tu propio correo',
		);
	}

	if (participant.userId && participant.userId !== user.id) {
		throw new LinkUserError(
			'PARTICIPANT_ALREADY_LINKED',
			'Este registro ya pertenece a otra cuenta',
		);
	}

	if (user.participantId && user.participantId !== participant.id) {
		throw new LinkUserError(
			'USER_ALREADY_LINKED',
			'Tu cuenta ya está vinculada a otro registro de participante',
		);
	}

	// Update both sides of the relationship
	user.participantId = participantId;
	participant.userId = userId;

	await userRepository.save(user);
	await participantRepository.save(participant);

	return {
		user: { id: user.id, displayName: user.displayName, participantId },
		// Names only: the caller already owns the record, the answer just
		// confirms which one was linked.
		participant: {
			firstName: participant.firstName,
			lastName: participant.lastName,
		},
	};
};

export const unlinkUserFromParticipant = async (userId: string): Promise<void> => {
	const user = await userRepository.findOneBy({ id: userId });

	if (!user || !user.participantId) {
		throw new Error('User not linked to any participant');
	}

	const participant = await participantRepository.findOneBy({
		id: user.participantId,
	});

	if (participant) {
		participant.userId = null;
		await participantRepository.save(participant);
	}

	user.participantId = null;
	await userRepository.save(user);
};

/**
 * Who among these accounts chose to show their email (the default is to hide it).
 */
export async function emailsShownBy(userIds: string[]): Promise<Set<string>> {
	if (userIds.length === 0) return new Set();
	const profiles = await userProfileRepository.find({
		where: { userId: In(userIds), showEmail: true },
		select: ['userId'],
	});
	return new Set(profiles.map((profile) => profile.userId));
}

/**
 * The rows of a social list (friends, requests, followers, blocked) with each
 * account reduced to what the other person may see: name and photo, plus the
 * email only when its owner chose to show it. Handing out the whole account
 * leaked every friend's email —and pending and verification state— whatever
 * the owner had decided (round 5, §9.5b).
 */
export async function toPublicSocialUsers<T extends { user: User }>(
	rows: T[],
): Promise<Array<Omit<T, 'user'> & { user: Record<string, unknown> }>> {
	const shown = await emailsShownBy(rows.map((row) => row.user.id));
	return rows.map(({ user, ...row }) => ({
		...row,
		user: {
			id: user.id,
			displayName: user.displayName,
			photo: user.photo,
			createdAt: user.createdAt,
			...(shown.has(user.id) ? { email: user.email } : {}),
		},
	}));
}
