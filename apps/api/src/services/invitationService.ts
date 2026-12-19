import { AppDataSource } from '../data-source';
import { In } from 'typeorm';
import { User } from '../entities/user.entity';
import { UserRetreat } from '../entities/userRetreat.entity';
import { UserRole } from '../entities/userRole.entity';
import { Retreat } from '../entities/retreat.entity';
import { Role } from '../entities/role.entity';
import { UserManagementMailer } from './userManagementMailer';
import { v4 as uuidv4 } from 'uuid';

interface InvitationRequest {
	email: string;
	roleId: number;
	retreatId: string;
}

interface InvitationResult {
	success: boolean;
	email: string;
	message?: string;
	userId?: string;
}

interface InvitationStatusResponse {
	valid: boolean;
	user?: {
		id: string;
		email: string;
		displayName: string;
	};
	retreats?: {
		id: string;
		parish: string;
		startDate: Date;
		endDate: Date;
	}[];
	community?: any;
	message?: string;
	/** The invitee already has an account: accepting needs no name or password. */
	existingUser?: boolean;
}

import { CommunityService } from './communityService';

export class InvitationService {
	private communityService = new CommunityService();
	private userRepository = AppDataSource.getRepository(User);
	private userRetreatRepository = AppDataSource.getRepository(UserRetreat);
	private userRoleRepository = AppDataSource.getRepository(UserRole);
	private retreatRepository = AppDataSource.getRepository(Retreat);
	private roleRepository = AppDataSource.getRepository(Role);
	private mailer = new UserManagementMailer();

	async inviteUsers(
		ownerId: string,
		invitations: InvitationRequest[],
	): Promise<{
		usersInvited: InvitationResult[];
		usersCreated: string[];
	}> {
		// ... existing implementation ...
		const usersInvited: InvitationResult[] = [];
		const usersCreated: string[] = [];
		const usersToInvite = new Map<string, { userId: string; isNew: boolean }>();

		// Separate new users from existing users
		const emails = invitations.map((inv) => inv.email.toLowerCase().trim());
		const existingUsers = emails.length > 0
			? await this.userRepository
				.createQueryBuilder('user')
				.where('LOWER(user.email) IN (:...emails)', { emails })
				.getMany()
			: [];

		const existingUserEmails = new Set(existingUsers.map((u) => u.email.toLowerCase()));
		const newEmails = emails.filter((email) => !existingUserEmails.has(email));

		// Create new users in transaction
		if (newEmails.length > 0) {
			await AppDataSource.transaction(async (transactionalEntityManager) => {
				const transactionalUserRepository = transactionalEntityManager.getRepository(User);

				for (const email of newEmails) {
					const invitationToken = uuidv4();
					const expiresAt = new Date();
					expiresAt.setDate(expiresAt.getDate() + 7); // 7 days expiration

					const normalizedEmail = email.toLowerCase().trim();
				const newUser = transactionalUserRepository.create({
						id: uuidv4(),
						email: normalizedEmail,
						displayName: normalizedEmail.split('@')[0], // Default display name
						isPending: true,
						invitationToken,
						invitationExpiresAt: expiresAt,
					});

					await transactionalUserRepository.save(newUser);
					usersToInvite.set(email, { userId: newUser.id, isNew: true });
					usersCreated.push(email);
				}
			});
		}

		// Add all existing users (both pending and active)
		for (const user of existingUsers) {
			usersToInvite.set(user.email.toLowerCase().trim(), { userId: user.id, isNew: false });
		}

		// Send invitation emails and create UserRetreat records
		const retreatIds = [...new Set(invitations.map((inv) => inv.retreatId))];
		const roleIds = [...new Set(invitations.map((inv) => inv.roleId))];

		const retreats = await this.retreatRepository.find({
			where: retreatIds.map((id) => ({ id })),
		});
		const roles = await this.roleRepository.find({
			where: roleIds.map((id) => ({ id })),
		});

		const retreatMap = new Map(retreats.map((r) => [r.id, r]));
		const roleMap = new Map(roles.map((r) => [r.id, r]));

		for (const invitation of invitations) {
			const normalizedInvEmail = invitation.email.toLowerCase().trim();
			if (!usersToInvite.has(normalizedInvEmail)) {
				usersInvited.push({
					success: false,
					email: invitation.email,
					message: 'User not found - please try again',
				});
				continue;
			}

			const { userId } = usersToInvite.get(normalizedInvEmail)!;
			const retreat = retreatMap.get(invitation.retreatId);
			const role = roleMap.get(invitation.roleId);

			if (!retreat) {
				usersInvited.push({
					success: false,
					email: invitation.email,
					message: 'Retreat not found',
				});
				continue;
			}

			if (!role) {
				usersInvited.push({
					success: false,
					email: invitation.email,
					message: 'Role not found',
				});
				continue;
			}

			// Check if user already has an active or pending UserRetreat record for this retreat
			const existingUserRetreat = await this.userRetreatRepository.findOne({
				where: {
					userId,
					retreatId: invitation.retreatId,
					status: In(['active', 'pending']),
				},
			});

			if (existingUserRetreat) {
				usersInvited.push({
					success: false,
					email: invitation.email,
					message: 'User already has access to this retreat',
				});
				continue;
			}

			const invitationToken = uuidv4();
			const expiresAt = new Date();
			expiresAt.setDate(expiresAt.getDate() + 7);

			const userRetreat = this.userRetreatRepository.create({
				userId,
				retreatId: invitation.retreatId,
				roleId: invitation.roleId,
				invitedBy: ownerId,
				invitedAt: new Date(),
				expiresAt,
				status: 'pending',
				invitationToken,
			});

			await this.userRetreatRepository.save(userRetreat);

			// Assign regular UserRole for administrative purposes
			const regularRole = await this.roleRepository.findOne({
				where: { name: 'regular' },
			});

			if (regularRole) {
				// Check if user already has this role
				const existingUserRole = await this.userRoleRepository.findOne({
					where: { userId, roleId: regularRole.id },
				});

				if (!existingUserRole) {
					const userRole = this.userRoleRepository.create({
						userId,
						roleId: regularRole.id,
					});

					await this.userRoleRepository.save(userRole);
				}
			}

			// Send invitation email
			const emailData = {
				user: {
					id: userId,
					email: invitation.email,
					displayName: invitation.email.split('@')[0],
				} as User,
				retreat,
				role,
				resetToken: invitationToken,
				inviterName:
					(await this.userRepository.findOne({ where: { id: ownerId } }))?.displayName ||
					'Equipo de Emaús',
				shareLink: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/accept-invitation/${invitationToken}`,
			};

			const emailSent = await this.mailer.sendUserInvitation(
				invitation.email,
				invitation.retreatId,
				emailData,
			);

			usersInvited.push({
				success: emailSent,
				email: invitation.email,
				message: emailSent ? 'Invitation sent successfully' : 'Failed to send invitation email',
				userId,
			});
		}

		return { usersInvited, usersCreated };
	}

	async acceptInvitation(
		userId: string,
		displayName: string,
		password: string,
		token: string,
		inviterId?: string,
	): Promise<{ success: boolean; message?: string; user?: any }> {
		const user = await this.userRepository.findOne({
			where: { id: userId },
			relations: ['userRetreats'],
		});

		if (!user) {
			return { success: false, message: 'User not found' };
		}

		// The token mailed to the invitee is the credential. A user id alone —
		// it leaks through any listing that serializes users — must never be
		// enough to set a password or to activate roles.
		if (!(await this.hasLiveInvitation(user, token))) {
			return { success: false, message: 'Invalid or expired invitation' };
		}

		const isNewUser = user.isPending;

		// Only a new account sets its name and password here; someone who already
		// has one (invited to a second retreat) just accepts.
		if (user.isPending && (!displayName || typeof password !== 'string' || password.length < 8)) {
			return { success: false, message: 'Display name and a password of at least 8 characters are required' };
		}

		if (user.isPending) {
			// Validate inviter if provided for new users
			if (inviterId) {
				const inviter = await this.userRepository.findOne({
					where: { id: inviterId },
					relations: ['userRetreats'],
				});

				if (!inviter) {
					return { success: false, message: 'Inviter not found' };
				}

				// Check if inviter and invitee share at least one retreat
				const inviterRetreatIds = inviter.userRetreats.map((ur) => ur.retreatId);
				const inviteeRetreatIds = user.userRetreats.map((ur) => ur.retreatId);
				const sharedRetreats = inviterRetreatIds.filter((id) => inviteeRetreatIds.includes(id));

				if (sharedRetreats.length === 0) {
					return { success: false, message: 'Invalid inviter - no shared retreats' };
				}
			}

			// Update user (password will be hashed automatically by User entity).
			// Accepting an invitation via the emailed link proves the user owns the
			// inbox — mark emailVerified=true so they bypass the verification banner
			// and the acceptCommunityInvitation guard.
			user.displayName = displayName;
			user.password = password;
			user.isPending = false;
			user.invitationToken = undefined;
			user.invitationExpiresAt = undefined;
			user.emailVerified = true;
			user.emailVerificationToken = null;
			user.emailVerificationExpiresAt = null;

			await this.userRepository.save(user);
		}

		// Update UserRetreat records to active (for both new and existing users).
		// Only rows still inside their validity window: an expired invitation
		// must not come back to life because another one was accepted.
		// expiresAt is cleared: on an invitation it is the deadline to accept,
		// and left on the active row the hourly cleanup took the access away
		// 7 days after the invite was sent (San Judas Tadeo and Veracruz XXIV,
		// 2026-12). Quick assign already did this; this path never did.
		await this.userRetreatRepository
			.createQueryBuilder()
			.update(UserRetreat)
			.set({ status: 'active', expiresAt: () => 'NULL' })
			.where('userId = :userId AND status = :pending AND (expiresAt IS NULL OR expiresAt > :now)')
			.setParameters({ userId, pending: 'pending', now: new Date() })
			.execute();

		return {
			success: true,
			message: isNewUser
				? 'Account created and invitation accepted'
				: 'Invitation accepted successfully',
			user: {
				id: user.id,
				email: user.email,
				displayName: user.displayName,
				photo: user.photo,
			},
		};
	}

	/**
	 * Whether the presented token unlocks a live invitation for this user: a
	 * pending `user_retreats` row that carries it, or —for invitations that
	 * predate per-row tokens— the token stamped on the user row. A missing,
	 * malformed or expired token unlocks nothing.
	 */
	private async hasLiveInvitation(user: User, token: unknown): Promise<boolean> {
		if (typeof token !== 'string') return false;
		const presented = token.trim();
		if (!presented) return false;

		const now = new Date();
		const row = await this.userRetreatRepository.findOne({
			where: { invitationToken: presented, userId: user.id, status: 'pending' },
		});
		if (row) {
			return !row.expiresAt || row.expiresAt > now;
		}

		return Boolean(
			user.isPending &&
				user.invitationToken === presented &&
				(!user.invitationExpiresAt || user.invitationExpiresAt > now),
		);
	}

	async validateInvitationToken(token: string): Promise<{
		valid: boolean;
		user?: User;
		message?: string;
		isCommunity?: boolean;
		existingUser?: boolean;
	}> {
		// First check user_retreats table for the token
		const userRetreat = await this.userRetreatRepository.findOne({
			where: { invitationToken: token, status: 'pending' },
			relations: ['user'],
		});

		if (userRetreat) {
			// Check if the invitation has expired
			if (userRetreat.expiresAt && userRetreat.expiresAt < new Date()) {
				return { valid: false, message: 'Invitation has expired' };
			}

			// What decides is this invitation, not the account: someone who already
			// accepted an earlier retreat used to be told "already accepted" here and
			// could never take the new one (Veracruz XXIV, 2026-12-18).
			return {
				valid: true,
				user: userRetreat.user,
				existingUser: !userRetreat.user.isPending,
			};
		}

		// The row keeps its token after acceptance: a second click on the link
		// gets the honest answer instead of "invalid".
		const acceptedRow = await this.userRetreatRepository.findOne({
			where: { invitationToken: token, status: 'active' },
		});
		if (acceptedRow) {
			return { valid: false, message: 'Invitation already accepted' };
		}

		// Check community invitations
		const communityStatus = await this.communityService.getInvitationStatus(token);
		if (communityStatus && communityStatus.valid) {
			return { valid: true, user: communityStatus.user, isCommunity: true };
		}

		// Fallback to checking users table for backward compatibility
		const user = await this.userRepository.findOne({
			where: { invitationToken: token },
		});

		if (!user) {
			return { valid: false, message: 'Invalid invitation token' };
		}

		if (!user.isPending) {
			return { valid: false, message: 'Invitation already accepted' };
		}

		if (user.invitationExpiresAt && user.invitationExpiresAt < new Date()) {
			return { valid: false, message: 'Invitation has expired' };
		}

		return { valid: true, user };
	}

	async getInvitationStatus(token: string): Promise<InvitationStatusResponse> {
		const validation = await this.validateInvitationToken(token);

		if (!validation.valid || !validation.user) {
			return { valid: false, message: validation.message };
		}

		const userRetreats = await this.userRetreatRepository.find({
			where: { userId: validation.user.id, status: 'pending' },
			relations: ['retreat'],
		});

		const retreats = userRetreats.map((ur) => ({
			id: ur.retreat.id,
			parish: ur.retreat.parish,
			startDate: ur.retreat.startDate,
			endDate: ur.retreat.endDate,
		}));

		// Handle community specific info if applicable
		let communityInfo = null;
		if ((validation as any).isCommunity) {
			const status = await this.communityService.getInvitationStatus(token);
			communityInfo = status?.community;
		}

		return {
			valid: true,
			user: {
				id: validation.user.id,
				email: validation.user.email,
				displayName: validation.user.displayName,
			},
			retreats,
			community: communityInfo,
			existingUser: validation.existingUser === true,
		};
	}
}
