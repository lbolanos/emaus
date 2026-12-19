import { Strategy as GoogleStrategy, type StrategyOptions } from 'passport-google-oauth20';
import { Strategy as LocalStrategy } from 'passport-local';
import passport from 'passport';
import { DataSource } from 'typeorm';
import { AppDataSource } from '../data-source';
import { oauthStateStore } from '../middleware/oauthStateStore';
import { User } from '../entities/user.entity';
import { UserRole } from '../entities/userRole.entity';
import { Role } from '../entities/role.entity';
import { Participant } from '../entities/participant.entity';
import { RetreatParticipant } from '../entities/retreatParticipant.entity';
import { UserRetreat } from '../entities/userRetreat.entity';
import { getRepositories } from '../utils/repositoryHelpers';
import { config } from '../config';
import { v4 as uuidv4 } from 'uuid';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import { createHistoryEntry, autoSetPrimaryRetreat } from './retreatParticipantService';

/**
 * Minimal subset of `passport-google-oauth20`'s Profile shape that we read.
 * Extracted so unit tests can construct mock profiles without pulling the
 * passport dependency.
 */
export interface MinimalGoogleProfile {
	id: string;
	displayName?: string;
	emails?: { value?: string }[];
	photos?: { value?: string }[];
}

/**
 * Resolve (or create) the User backed by a Google OAuth profile.
 *
 * Extracted from the GoogleStrategy verify callback so it can be unit-tested
 * without going through passport. The strategy delegates here; behavior is
 * identical to the previous inline implementation.
 *
 * Trust model: Google has just authenticated the user via OAuth, so the email
 * on the profile is treated as verified end-to-end. All three code paths
 * (existing googleId, link to local user, new account) flip emailVerified=true.
 */
export async function resolveGoogleUser(
	dataSource: DataSource | undefined,
	profile: MinimalGoogleProfile,
): Promise<User> {
	const repos = getRepositories(dataSource);

	// 1) Existing Google user — defense-in-depth flip in case they predate the column.
	const userByGoogleId = await repos.user.findOne({ where: { googleId: profile.id } });
	if (userByGoogleId) {
		if (!userByGoogleId.emailVerified) {
			userByGoogleId.emailVerified = true;
			userByGoogleId.emailVerificationToken = null;
			userByGoogleId.emailVerificationExpiresAt = null;
			await repos.user.save(userByGoogleId);
		}
		return userByGoogleId;
	}

	const userEmail = profile.emails?.[0]?.value?.toLowerCase().trim();

	// 2) Existing local user with the same email — link Google + promote to verified.
	if (userEmail) {
		const userByEmail = await repos.user
			.createQueryBuilder('user')
			.where('LOWER(user.email) = :email', { email: userEmail })
			.getOne();

		if (userByEmail) {
			// A local account that never verified its email may have been opened
			// by anyone who typed this address at registration, and whoever did
			// chose its password. Google just proved the inbox belongs to the
			// person signing in, so that password stops working here; a new one
			// can be set afterwards (password change asks for none).
			const wasUnverified = !userByEmail.emailVerified;
			userByEmail.googleId = profile.id;
			userByEmail.photo = profile.photos?.[0]?.value || userByEmail.photo;
			userByEmail.emailVerified = true;
			userByEmail.emailVerificationToken = null;
			userByEmail.emailVerificationExpiresAt = null;
			if (profile.displayName && profile.displayName !== userByEmail.displayName) {
				userByEmail.displayName = profile.displayName;
			}
			if (wasUnverified) {
				userByEmail.password = null;
			}
			await repos.user.save(userByEmail);
			if (wasUnverified) {
				await linkParticipantsToVerifiedUser(userByEmail, dataSource).catch((error) =>
					console.error('Error linking participants after Google sign-in:', error),
				);
			}
			return userByEmail;
		}
	}

	// 3) New user — born verified because Google attests the email.
	const newUser = repos.user.create({
		id: uuidv4(),
		googleId: profile.id,
		displayName: profile.displayName,
		email: userEmail || '',
		photo: profile.photos?.[0]?.value,
		emailVerified: true,
	});
	await repos.user.save(newUser);

	// Assign default role
	const defaultRole = await repos.role.findOne({ where: { name: 'regular' } });
	if (defaultRole) {
		const userRole = repos.userRole.create({
			userId: newUser.id,
			roleId: defaultRole.id,
		});
		await repos.userRole.save(userRole);
	}

	// Link any existing participants that share this email so retreat history
	// shows up immediately for the new user.
	if (userEmail) {
		try {
			const participantRepo = dataSource
				? dataSource.getRepository(Participant)
				: AppDataSource.getRepository(Participant);
			const existingParticipants = await participantRepo
				.createQueryBuilder('participant')
				.leftJoinAndSelect('participant.retreat', 'retreat')
				.where('LOWER(participant.email) = :email', { email: userEmail })
				.getMany();

			if (existingParticipants.length > 0) {
				console.warn(
					`Found ${existingParticipants.length} existing participant(s) for new user ${userEmail}, linking accounts...`,
				);

				// Overlay virtual `type` from retreat_participants so the
				// roleInRetreat below doesn't always default to 'server'.
				const rpRepoType = dataSource
					? dataSource.getRepository(RetreatParticipant)
					: AppDataSource.getRepository(RetreatParticipant);
				const rpRowsForType = await rpRepoType.find({
					where: existingParticipants
						.filter((p) => p.retreatId)
						.map((p) => ({
							participantId: p.id,
							retreatId: p.retreatId!,
						})),
					select: ['participantId', 'retreatId', 'type'],
				});
				const typeByKey = new Map<string, string>();
				for (const row of rpRowsForType) {
					if (row.type) {
						typeByKey.set(`${row.participantId}:${row.retreatId}`, row.type);
					}
				}
				for (const p of existingParticipants) {
					if (p.retreatId) {
						const t = typeByKey.get(`${p.id}:${p.retreatId}`);
						if (t) p.type = t as Participant['type'];
					}
				}

				const mostRecentParticipant = existingParticipants.sort(
					(a, b) => b.registrationDate.getTime() - a.registrationDate.getTime(),
				)[0];

				newUser.participantId = mostRecentParticipant.id;
				await repos.user.save(newUser);

				for (const p of existingParticipants) {
					if (!p.userId) {
						p.userId = newUser.id;
						await participantRepo.save(p);
					}
				}

				const rpRepoLink = dataSource
					? dataSource.getRepository(RetreatParticipant)
					: AppDataSource.getRepository(RetreatParticipant);
				await rpRepoLink
					.createQueryBuilder()
					.update(RetreatParticipant)
					.set({ userId: newUser.id })
					.where('userId IS NULL AND participantId IN (:...ids)', {
						ids: existingParticipants.map((p) => p.id),
					})
					.execute();

				for (const participant of existingParticipants) {
					if (participant.retreatId) {
						try {
							await createHistoryEntry({
								userId: newUser.id,
								participantId: participant.id,
								retreatId: participant.retreatId,
								roleInRetreat:
									participant.type === 'walker'
										? 'walker'
										: participant.type === 'server' || participant.type === 'partial_server'
											? 'server'
											: 'server',
								isPrimaryRetreat: false,
							});
							console.warn(
								`Created history entry for participant ${participant.id} in retreat ${participant.retreatId}`,
							);
						} catch (historyError) {
							console.error('Error creating history entry:', historyError);
						}
					}
				}

				await autoSetPrimaryRetreat(newUser.id);

				console.warn(
					`Linked new user ${newUser.id} to ${existingParticipants.length} existing participant(s)`,
				);
			}
		} catch (linkError) {
			console.error('Error linking existing participants to new user:', linkError);
			// Don't fail user creation if linking fails
		}
	}

	return newUser;
}

/**
 * Turns the retreat invitations waiting on this account into access, once the
 * account has proved it owns the inbox (Google, or a verified email + password).
 *
 * An invitation is mailed to an address; proving that address is exactly what
 * clicking the mailed link proves. Without this, everyone who signed in by the
 * normal door instead of the link landed on "no retreats": the invitation stayed
 * pending until an admin activated it by hand (Veracruz XXIV, 2026-12-18). An
 * invited account that was never activated (`isPending`) is activated too.
 *
 * Only retreat roles, and only invitations still inside their validity window.
 * Community admin link requests keep their own stricter acceptance on purpose.
 * Never blocks a login: callers swallow its errors.
 */
export async function activatePendingRetreatInvitations(
	user: User,
	dataSource?: DataSource,
): Promise<number> {
	if (!user?.id || !user.emailVerified) return 0;
	const ds = dataSource ?? AppDataSource;

	if (user.isPending) {
		user.isPending = false;
		user.invitationToken = null as any;
		user.invitationExpiresAt = null as any;
		await ds.getRepository(User).save(user);
	}

	const userRetreats = ds.getRepository(UserRetreat);
	const now = new Date();
	const live = await userRetreats
		.createQueryBuilder('ur')
		.where('ur.userId = :userId AND ur.status = :pending', { userId: user.id, pending: 'pending' })
		.andWhere('(ur.expiresAt IS NULL OR ur.expiresAt > :now)', { now })
		.getMany();
	if (live.length === 0) return 0;

	for (const row of live) {
		row.status = 'active';
		// The deadline to accept, not an end date for the access (see acceptInvitation)
		row.expiresAt = null as any;
	}
	await userRetreats.save(live);

	// Permissions are cached per user; without this the retreat shows up minutes later
	const { performanceOptimizationService } = await import('./performanceOptimizationService');
	performanceOptimizationService.invalidateUserPermissionCache(user.id);
	performanceOptimizationService.invalidateUserRetreatCache(user.id);
	performanceOptimizationService.invalidateUserPermissionsResultCache(user.id);
	return live.length;
}

/**
 * Ties the participant records that carry this account's email to the account,
 * so the person sees their retreat history and can manage their own record.
 *
 * Runs only once the account has proved it owns the inbox — the verification
 * link, a password reset or Google. At registration it handed a stranger who
 * typed someone else's email the self-service of that person's record.
 */
export async function linkParticipantsToVerifiedUser(
	user: User,
	dataSource?: DataSource,
): Promise<void> {
	const email = user.email?.toLowerCase().trim();
	if (!email || !user.emailVerified) return;

	const source = dataSource ?? AppDataSource;
	const participantRepo = source.getRepository(Participant);
	const retreatParticipantRepo = source.getRepository(RetreatParticipant);
	const existing = await participantRepo
		.createQueryBuilder('participant')
		.where('LOWER(participant.email) = :email', { email })
		.getMany();
	if (existing.length === 0) return;

	if (!user.participantId) {
		const mostRecent = [...existing].sort(
			(a, b) => b.registrationDate.getTime() - a.registrationDate.getTime(),
		)[0];
		user.participantId = mostRecent.id;
		await getRepositories(dataSource).user.save(user);
	}

	for (const participant of existing) {
		if (!participant.userId) {
			participant.userId = user.id;
			await participantRepo.save(participant);
		}
	}

	// Also stamp userId on any retreat_participants rows linked to these
	// participants so /history/my-retreats picks them up.
	await retreatParticipantRepo
		.createQueryBuilder()
		.update(RetreatParticipant)
		.set({ userId: user.id })
		.where('userId IS NULL AND participantId IN (:...ids)', { ids: existing.map((p) => p.id) })
		.execute();
}

// A throwaway hash to compare against when there is no account (or no
// password) to check. Generated once per process at the cost User hashes with,
// so no credential-shaped literal lives in the repository.
const BCRYPT_ROUNDS = 10;
let throwawayHash: Promise<string> | null = null;
const burnPasswordComparison = async (password: string): Promise<void> => {
	throwawayHash ??= bcrypt.hash(randomBytes(16).toString('hex'), BCRYPT_ROUNDS);
	await bcrypt.compare(password, await throwawayHash).catch(() => false);
};

/**
 * Configure passport strategies with a custom DataSource.
 * This allows tests to use a test database while production uses AppDataSource.
 */
export function configurePassportStrategies(
	passportInstance: typeof passport,
	dataSource?: DataSource,
) {
	const repos = getRepositories(dataSource);

	// Google OAuth2 Strategy - only register if credentials are configured
	if (config.google.clientId && config.google.clientSecret) {
		// State + PKCE, kept in a dedicated cookie: the session cookie is
		// SameSite=Strict and the browser withholds it on the provider's
		// redirect back. Without state, a victim's browser can be walked
		// through the attacker's own sign-in.
		//
		// The cast: passport-oauth2 dispatches on arity and, with PKCE on, calls
		// `store` with the verifier as its second argument; the bundled
		// declarations only list the shapes without it.
		const googleOptions: StrategyOptions = {
			clientID: config.google.clientId,
			clientSecret: config.google.clientSecret,
			callbackURL: config.google.callbackUrl,
			pkce: true,
			store: oauthStateStore as unknown as StrategyOptions['store'],
		};

		passportInstance.use(
			new GoogleStrategy(
				googleOptions,
				async (accessToken, refreshToken, profile, done) => {
					try {
						const user = await resolveGoogleUser(dataSource, profile);
						await activatePendingRetreatInvitations(user, dataSource).catch((error) =>
							console.error('Error activating retreat invitations on Google sign-in:', error),
						);
						return done(null, user);
					} catch (error) {
						return done(error, undefined);
					}
				},
			),
		);
	}

	// Local Email/Password Strategy
	passportInstance.use(
		new LocalStrategy({ usernameField: 'email' }, async (email, password, done) => {
			try {
				const normalizedEmail = email.toLowerCase().trim();
				// Use case-insensitive query to handle pre-migration data
				const user = await repos.user
					.createQueryBuilder('user')
					.where('LOWER(user.email) = :email', { email: normalizedEmail })
					.getOne();

				if (!user || !user.password) {
					// An unknown account (or one without a password) has to cost
					// the same as a wrong password; otherwise the response time
					// says whether an email is registered.
					await burnPasswordComparison(password);
					return done(null, false, {
						message: user ? 'Esta cuenta no tiene contraseña: entra con Google o abre el enlace de tu invitación.' : 'Correo o contraseña incorrectos.',
					});
				}

				const isMatch = await bcrypt.compare(password, user.password);
				if (!isMatch) {
					return done(null, false, { message: 'Correo o contraseña incorrectos.' });
				}

				// Only a verified email counts as proof of the inbox (checked inside)
				await activatePendingRetreatInvitations(user, dataSource).catch((error) =>
					console.error('Error activating retreat invitations on sign-in:', error),
				);
				return done(null, user);
			} catch (error) {
				return done(error);
			}
		}),
	);

	passportInstance.serializeUser((user: any, done) => {
		done(null, user.id);
	});

	passportInstance.deserializeUser(async (id: string, done) => {
		try {
			const user = await repos.user.findOneBy({ id });
			done(null, user);
		} catch (error) {
			done(error, null);
		}
	});
}

// Configure passport with default AppDataSource for production use
// Skip auto-configuration in tests to allow test database configuration
if (process.env.NODE_ENV !== 'test') {
	configurePassportStrategies(passport);
}

export { passport };
