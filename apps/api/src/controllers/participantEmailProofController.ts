import { RECAPTCHA_ACTIONS } from '@repo/types';
import { Request, Response, NextFunction } from 'express';
import { RecaptchaService } from '../services/recaptchaService';
import {
	EmailProofError,
	requestEmailProofCode,
	verifyEmailProofCode,
} from '../services/participantEmailProofService';

const recaptchaService = new RecaptchaService();

// Round 5, B1: the public registration over an existing record takes proof that
// the email is the person's own. These two endpoints hand out that proof: a code
// mailed to the address, then the ticket a verified code is exchanged for.

const answer = (error: unknown, res: Response, next: NextFunction) => {
	if (error instanceof EmailProofError) {
		return res.status(error.statusCode).json({ message: error.message, error: error.code });
	}
	next(error);
};

export const requestEmailProof = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const captcha = await recaptchaService.verifyToken(req.body?.recaptchaToken, { action: RECAPTCHA_ACTIONS.PARTICIPANT_EMAIL_PROOF_REQUEST, minScore: 0.5 });
		if (!captcha.valid) {
			return res.status(400).json({ message: captcha.error || 'reCAPTCHA verification failed' });
		}
		res.json(await requestEmailProofCode(req.body?.email));
	} catch (error) {
		answer(error, res, next);
	}
};

export const verifyEmailProof = async (req: Request, res: Response, next: NextFunction) => {
	try {
		const captcha = await recaptchaService.verifyToken(req.body?.recaptchaToken, { action: RECAPTCHA_ACTIONS.PARTICIPANT_EMAIL_PROOF_VERIFY, minScore: 0.5 });
		if (!captcha.valid) {
			return res.status(400).json({ message: captcha.error || 'reCAPTCHA verification failed' });
		}
		res.json(await verifyEmailProofCode(req.body?.email, req.body?.code));
	} catch (error) {
		answer(error, res, next);
	}
};
