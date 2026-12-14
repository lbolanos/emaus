import { Request, Response } from 'express';
import {
	getUserProfile,
	updateUserProfile,
	getPublicProfile,
	searchUsers,
	linkUserToParticipant,
	unlinkUserFromParticipant,
	getFavoriteSuggestions,
	LinkUserError,
} from '../services/userProfileService';
import { getUserFromRequest } from '../utils/auth';
import { avatarStorageService } from '../services/avatarStorageService';

export const getMyProfile = async (req: Request, res: Response): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		if (!user) {
			res.status(401).json({ message: 'Usuario no autenticado' });
			return;
		}

		const profile = await getUserProfile(user.id);
		// Suggestions ride along on the owner's GET only (private, computed on
		// read — never persisted, never in public profiles or search).
		const favoriteSuggestions = await getFavoriteSuggestions(
			user.id,
			profile?.favoriteMenuItems ?? [],
		);
		res.json({ ...profile, favoriteSuggestions });
	} catch (error: any) {
		res.status(500).json({ message: error.message });
	}
};

export const updateMyProfile = async (req: Request, res: Response): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		if (!user) {
			res.status(401).json({ message: 'Usuario no autenticado' });
			return;
		}

		const {
			bio,
			location,
			website,
			showEmail,
			showPhone,
			showRetreats,
			interests,
			skills,
			avatarUrl,
			favoriteMenuItems,
		} = req.body;

		const profile = await updateUserProfile(user.id, {
			bio,
			location,
			website,
			showEmail,
			showPhone,
			showRetreats,
			interests,
			skills,
			avatarUrl,
			favoriteMenuItems,
		});

		res.json(profile);
	} catch (error: any) {
		res.status(500).json({ message: error.message });
	}
};

export const updateAvatar = async (req: Request, res: Response): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		if (!user) {
			res.status(401).json({ message: 'Usuario no autenticado' });
			return;
		}

		const { avatarUrl } = req.body;

		if (!avatarUrl) {
			res.status(400).json({ message: 'avatarUrl es requerido' });
			return;
		}

		// Get current profile to delete old avatar if using S3
		const currentProfile = await getUserProfile(user.id);

		// Delete old avatar from S3 if needed
		if (currentProfile?.avatarUrl) {
			await avatarStorageService.deleteAvatar(user.id, currentProfile.avatarUrl);
		}

		// Upload new avatar (chooses base64 or S3 based on flag)
		const result = await avatarStorageService.uploadAvatar(user.id, avatarUrl);

		// Update profile with new URL
		const profile = await updateUserProfile(user.id, { avatarUrl: result.url });

		res.json(profile);
	} catch (error: any) {
		res.status(500).json({ message: error.message });
	}
};

export const removeAvatar = async (req: Request, res: Response): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		if (!user) {
			res.status(401).json({ message: 'Usuario no autenticado' });
			return;
		}

		// Get current profile to delete avatar from S3 if needed
		const currentProfile = await getUserProfile(user.id);

		// Delete avatar from S3 if needed
		if (currentProfile?.avatarUrl) {
			await avatarStorageService.deleteAvatar(user.id, currentProfile.avatarUrl);
		}

		// Update profile to remove avatar
		const profile = await updateUserProfile(user.id, { avatarUrl: null });
		res.json(profile);
	} catch (error: any) {
		res.status(500).json({ message: error.message });
	}
};

export const getPublicProfileById = async (req: Request, res: Response): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		const { userId } = req.params;

		const profile = await getPublicProfile(userId, user?.id);

		if (!profile) {
			res.status(404).json({ message: 'Perfil no encontrado' });
			return;
		}

		res.json(profile);
	} catch (error) {
		console.error('Error getting public profile:', error);
		res.status(500).json({ message: 'No se pudo cargar el perfil' });
	}
};

export const searchUsersController = async (req: Request, res: Response): Promise<void> => {
	try {
		const { q, interests, skills, location, retreatId } = req.query;

		if (!q || typeof q !== 'string') {
			res.status(400).json({ message: 'Query parameter "q" is required' });
			return;
		}

		if (q.length > 100) {
			res.status(400).json({ message: 'La búsqueda es demasiado larga' });
			return;
		}

		const results = await searchUsers(q, {
			interests: interests
				? Array.isArray(interests)
					? (interests as string[])
					: [interests as string]
				: undefined,
			skills: skills ? (Array.isArray(skills) ? (skills as string[]) : [skills as string]) : undefined,
			location: typeof location === 'string' ? location : undefined,
			retreatId: typeof retreatId === 'string' ? retreatId : undefined,
		});

		res.json(results);
	} catch (error) {
		console.error('Error searching users:', error);
		res.status(500).json({ message: 'No se pudo completar la búsqueda' });
	}
};

export const linkUserToParticipantController = async (
	req: Request,
	res: Response,
): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		if (!user) {
			res.status(401).json({ message: 'Usuario no autenticado' });
			return;
		}

		const { participantId } = req.params;

		const result = await linkUserToParticipant(user.id, participantId);
		res.json(result);
	} catch (error: any) {
		const statusByCode: Record<string, number> = {
			EMAIL_NOT_VERIFIED: 403,
			EMAIL_MISMATCH: 403,
			PARTICIPANT_ALREADY_LINKED: 409,
			USER_ALREADY_LINKED: 409,
		};
		if (error instanceof LinkUserError) {
			res.status(statusByCode[error.code]).json({ message: error.message, error: error.code });
			return;
		}
		if (error?.message === 'User not found') {
			res.status(404).json({ message: 'Usuario no encontrado' });
			return;
		}
		if (error?.message === 'Participant not found') {
			res.status(404).json({ message: 'Participante no encontrado' });
			return;
		}
		console.error('Error linking user to participant:', error);
		res.status(500).json({ message: 'No se pudo vincular el registro' });
	}
};

export const unlinkUserFromParticipantController = async (
	req: Request,
	res: Response,
): Promise<void> => {
	try {
		const user = getUserFromRequest(req);
		if (!user) {
			res.status(401).json({ message: 'Usuario no autenticado' });
			return;
		}

		await unlinkUserFromParticipant(user.id);
		res.json({ message: 'Vínculo eliminado exitosamente' });
	} catch (error: any) {
		if (error?.message === 'User not linked to any participant') {
			res.status(404).json({ message: 'Tu cuenta no está vinculada a ningún registro' });
			return;
		}
		console.error('Error unlinking user from participant:', error);
		res.status(500).json({ message: 'No se pudo eliminar el vínculo' });
	}
};
