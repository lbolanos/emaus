import { RECAPTCHA_ACTIONS } from '@repo/types';
import { Request, Response } from 'express';
import {
	santisimoService,
	SantisimoCapacityError,
	SantisimoDisabledError,
	SantisimoNotFoundError,
	SantisimoPastError,
} from '../services/santisimoService';
import { retreatScheduleService } from '../services/retreatScheduleService';
import { checkRetreatPermission } from '../middleware/authorization';
import RecaptchaService from '../services/recaptchaService';
import { AppDataSource } from '../data-source';
import { SantisimoSignup } from '../entities/santisimoSignup.entity';
import { parseSantisimoInviteToken } from '../utils/santisimoInviteToken';

const recaptcha = new RecaptchaService();

const checkRetreatAccess = async (req: Request, retreatId: string): Promise<boolean> => {
	// Retreat-scoped crossing (fix 2026-12-08): access to THIS retreat plus
	// every permission required by the route's guards.
	return checkRetreatPermission(req, retreatId);
};

const mapError = (res: Response, err: unknown) => {
	if (err instanceof SantisimoNotFoundError) return res.status(404).json({ message: err.message });
	if (err instanceof SantisimoCapacityError)
		return res.status(409).json({ message: err.message, error: 'CAPACITY' });
	if (err instanceof SantisimoDisabledError)
		return res.status(409).json({ message: err.message, error: 'DISABLED' });
	if (err instanceof SantisimoPastError)
		return res.status(409).json({ message: err.message, error: 'PAST' });
	const msg = err instanceof Error ? err.message : 'Unexpected error';
	return res.status(500).json({ message: msg });
};

// -- Admin handlers --

export const listSlots = async (req: Request, res: Response) => {
	const { retreatId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	const slots = await santisimoService.listSlotsForRetreat(retreatId);
	res.json(slots);
};

export const createSlot = async (req: Request, res: Response) => {
	const { retreatId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	try {
		const slot = await santisimoService.createSlot(retreatId, req.body);
		res.status(201).json(slot);
	} catch (err) {
		mapError(res, err);
	}
};

export const updateSlot = async (req: Request, res: Response) => {
	const slot = await santisimoService.getSlot(req.params.id);
	if (!slot) return res.status(404).json({ message: 'Slot not found' });
	if (!(await checkRetreatAccess(req, slot.retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	const updated = await santisimoService.updateSlot(req.params.id, req.body);
	res.json(updated);
};

export const deleteSlot = async (req: Request, res: Response) => {
	const slot = await santisimoService.getSlot(req.params.id);
	if (!slot) return res.status(404).json({ message: 'Slot not found' });
	if (!(await checkRetreatAccess(req, slot.retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	await santisimoService.deleteSlot(req.params.id);
	res.status(204).send();
};

export const generateSlots = async (req: Request, res: Response) => {
	const { retreatId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	try {
		const slots = await santisimoService.generateSlots(retreatId, req.body);
		res.status(201).json(slots);
	} catch (err) {
		mapError(res, err);
	}
};

/**
 * Acción destructiva: borra todos los slots del Santísimo del retiro
 * (con sus inscripciones) y los regenera desde los items materializados
 * con type='santisimo'. Útil tras cambiar la timezone del retiro o editar
 * el template y querer empezar de cero.
 */
export const regenerateFromSchedule = async (req: Request, res: Response) => {
	const { retreatId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	try {
		const result = await retreatScheduleService.regenerateSantisimoSlotsFromSchedule(
			retreatId,
		);
		const slots = await santisimoService.listSlotsForRetreat(retreatId);
		res.status(200).json({ ...result, slots });
	} catch (err) {
		mapError(res, err);
	}
};

export const listSignupsForSlot = async (req: Request, res: Response) => {
	const slot = await santisimoService.getSlot(req.params.id);
	if (!slot) return res.status(404).json({ message: 'Slot not found' });
	if (!(await checkRetreatAccess(req, slot.retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	const signups = await santisimoService.listSignupsForSlot(req.params.id);
	res.json(signups);
};

export const adminCreateSignup = async (req: Request, res: Response) => {
	const { retreatId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	try {
		const signup = await santisimoService.adminCreateSignup(retreatId, req.body);
		res.status(201).json(signup);
	} catch (err) {
		mapError(res, err);
	}
};

export const deleteSignup = async (req: Request, res: Response) => {
	const { id } = req.params;
	const signup = await AppDataSource.getRepository(SantisimoSignup).findOne({
		where: { id },
		relations: ['slot'],
	});
	if (!signup) return res.status(404).json({ message: 'Signup not found' });
	if (!signup.slot) return res.status(404).json({ message: 'Signup slot missing' });
	if (!(await checkRetreatAccess(req, signup.slot.retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	await santisimoService.deleteSignup(id);
	res.status(204).send();
};

export const getParticipantAssignedSlots = async (req: Request, res: Response) => {
	const { retreatId, participantId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	const signups = await AppDataSource.getRepository(SantisimoSignup).find({
		where: { participantId },
		relations: ['slot'],
	});
	const filtered = signups.filter((s) => s.slot?.retreatId === retreatId);
	const result = filtered
		.sort((a, b) => new Date(a.slot!.startTime).getTime() - new Date(b.slot!.startTime).getTime())
		.map((s) => ({
			signupId: s.id,
			slotId: s.slotId,
			startTime: s.slot!.startTime,
			endTime: s.slot!.endTime,
			mealWindow: s.slot!.mealWindow,
			autoAssigned: s.autoAssigned,
		}));
	res.json(result);
};

// -- Public handlers --

export const publicGetSchedule = async (req: Request, res: Response) => {
	const { slug } = req.params;
	const data = await santisimoService.getPublicSchedule(slug);
	if (!data) return res.status(404).json({ message: 'Retreat not found' });
	res.json(data);
};

export const publicCreateSignup = async (req: Request, res: Response) => {
	const { slug } = req.params;
	const retreat = await santisimoService.getRetreatBySlug(slug);
	if (!retreat || !retreat.isPublic || !retreat.santisimoEnabled) {
		return res.status(404).json({ message: 'Retreat not found' });
	}

	const { recaptchaToken, slotIds, name, phone, email } = req.body ?? {};
	const captcha = await recaptcha.verifyToken(recaptchaToken, { action: RECAPTCHA_ACTIONS.SANTISIMO_SIGNUP, minScore: 0.5 });
	if (!captcha.valid) {
		return res.status(400).json({ message: captcha.error || 'reCAPTCHA failed' });
	}

	try {
		const signups = await santisimoService.publicSignup(retreat.id, {
			slotIds,
			name,
			phone,
			email,
			ipAddress: req.ip,
		});
		res.status(201).json({
			signups: signups.map((s) => ({
				id: s.id,
				slotId: s.slotId,
				cancelToken: s.cancelToken,
			})),
		});
	} catch (err) {
		mapError(res, err);
	}
};

export const publicCancelSignup = async (req: Request, res: Response) => {
	const { token } = req.params;
	const ok = await santisimoService.cancelByToken(token);
	if (!ok) return res.status(404).json({ message: 'Not found' });
	res.status(204).send();
};

// -- Public invite handlers (enlace personal cifrado del servidor) --
// Sin reCAPTCHA: el token AES-256-GCM es la capability (spec, decisión 6).
// 404 uniforme: token inválido, retiro sin santísimo o participante borrado
// no se distinguen para no filtrar información del enlace.

export const publicGetInvite = async (req: Request, res: Response) => {
	const payload = parseSantisimoInviteToken(req.params.token);
	if (!payload) return res.status(404).json({ message: 'Invite not found' });
	const data = await santisimoService.getInviteData(payload.retreatId, payload.participantId);
	if (!data) return res.status(404).json({ message: 'Invite not found' });
	res.json(data);
};

export const publicInviteSignup = async (req: Request, res: Response) => {
	const payload = parseSantisimoInviteToken(req.params.token);
	if (!payload) return res.status(404).json({ message: 'Invite not found' });
	try {
		const signup = await santisimoService.inviteSignup(
			payload.retreatId,
			payload.participantId,
			req.body.slotId,
			req.ip,
		);
		res.status(201).json({ signup });
	} catch (err) {
		mapError(res, err);
	}
};

export const publicInviteCancel = async (req: Request, res: Response) => {
	const payload = parseSantisimoInviteToken(req.params.token);
	if (!payload) return res.status(404).json({ message: 'Invite not found' });
	const ok = await santisimoService.inviteCancel(
		payload.retreatId,
		payload.participantId,
		req.ip,
	);
	if (!ok) return res.status(404).json({ message: 'No signup to cancel' });
	res.status(204).send();
};

/**
 * Mapa participantId → enlace personal de guardia (autenticado): lo consume
 * el cliente de envío para resolver `{participant.santisimoGuardiaLink}`.
 */
export const getGuardiaLinks = async (req: Request, res: Response) => {
	const { retreatId } = req.params;
	if (!(await checkRetreatAccess(req, retreatId))) {
		return res.status(403).json({ message: 'Forbidden' });
	}
	const links = await santisimoService.getGuardiaLinks(retreatId);
	res.json({ links });
};
