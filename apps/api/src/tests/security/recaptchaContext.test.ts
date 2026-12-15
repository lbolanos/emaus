/**
 * Round 5 (M2): a reCAPTCHA token was accepted on any endpoint and from any
 * site — a token minted on the newsletter form passed for login — and with no
 * secret configured the check switched itself off, in production too.
 *
 * Now each check names the action it expects (`RECAPTCHA_ACTIONS`, shared with
 * the web) and the site the token must come from. The first deploy observes:
 * it logs a mismatch and accepts; `RECAPTCHA_ENFORCE_CONTEXT=true` refuses.
 */
import fs from 'fs';
import path from 'path';
import { RECAPTCHA_ACTIONS } from '@repo/types';
import { RecaptchaService, allowedRecaptchaHostnames } from '../../services/recaptchaService';

const ENV_KEYS = [
	'RECAPTCHA_SECRET_KEY',
	'RECAPTCHA_ENFORCE_CONTEXT',
	'RECAPTCHA_ALLOWED_HOSTNAMES',
	'FRONTEND_URL',
	'NODE_ENV',
] as const;

describe('reCAPTCHA: the form and the site a token was minted for (round 5, M2)', () => {
	const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
	const originalFetch = global.fetch;
	let warn: jest.SpyInstance;

	const googleSays = (body: Record<string, unknown>) => {
		global.fetch = jest.fn(async () => ({ json: async () => body })) as unknown as typeof fetch;
	};

	beforeEach(() => {
		for (const key of ENV_KEYS) saved[key] = process.env[key];
		process.env.RECAPTCHA_SECRET_KEY = ['test', 'only', 'secret'].join('-');
		process.env.FRONTEND_URL = 'https://emaus.cc';
		process.env.NODE_ENV = 'test';
		delete process.env.RECAPTCHA_ENFORCE_CONTEXT;
		delete process.env.RECAPTCHA_ALLOWED_HOSTNAMES;
		warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
		global.fetch = originalFetch;
		warn.mockRestore();
	});

	const verify = (action: string = RECAPTCHA_ACTIONS.LOGIN) =>
		new RecaptchaService().verifyToken('a-token', { action, minScore: 0.5 });

	it('accepts a token minted for this form on the site, with or without www', async () => {
		googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.LOGIN, hostname: 'emaus.cc' });
		expect((await verify()).valid).toBe(true);
		googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.LOGIN, hostname: 'www.emaus.cc' });
		expect((await verify()).valid).toBe(true);
		expect(warn).not.toHaveBeenCalled();
	});

	describe('enforcing', () => {
		beforeEach(() => {
			process.env.RECAPTCHA_ENFORCE_CONTEXT = 'true';
		});

		it('refuses a token minted for another form', async () => {
			googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.NEWSLETTER_SUBSCRIBE, hostname: 'emaus.cc' });
			const result = await verify(RECAPTCHA_ACTIONS.LOGIN);
			expect(result.valid).toBe(false);
			expect(result.error).toBe('reCAPTCHA token was not issued for this form');
		});

		it('refuses a token minted on another site', async () => {
			googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.LOGIN, hostname: 'copy-of-emaus.example' });
			expect((await verify()).valid).toBe(false);
		});

		it('takes RECAPTCHA_ALLOWED_HOSTNAMES over FRONTEND_URL', async () => {
			process.env.RECAPTCHA_ALLOWED_HOSTNAMES = 'staging.emaus.cc, emaus.cc';
			googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.LOGIN, hostname: 'staging.emaus.cc' });
			expect((await verify()).valid).toBe(true);
			googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.LOGIN, hostname: 'www.emaus.cc' });
			expect((await verify()).valid).toBe(false);
		});
	});

	it('only logs a mismatch until enforcing is switched on', async () => {
		googleSays({ success: true, score: 0.9, action: RECAPTCHA_ACTIONS.NEWSLETTER_SUBSCRIBE, hostname: 'emaus.cc' });
		expect((await verify(RECAPTCHA_ACTIONS.LOGIN)).valid).toBe(true);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('token context mismatch'));
		// What is logged names the forms and sites, never the token.
		expect(String(warn.mock.calls[0][0])).not.toContain('a-token');
	});

	it('derives the sites from FRONTEND_URL, and checks none when nothing is configured', () => {
		expect(allowedRecaptchaHostnames()).toEqual(['emaus.cc', 'www.emaus.cc']);
		process.env.FRONTEND_URL = 'https://www.emaus.cc/';
		expect(allowedRecaptchaHostnames()).toEqual(['emaus.cc', 'www.emaus.cc']);
		delete process.env.FRONTEND_URL;
		expect(allowedRecaptchaHostnames()).toEqual([]);
	});

	describe('without a secret key', () => {
		beforeEach(() => {
			delete process.env.RECAPTCHA_SECRET_KEY;
			global.fetch = jest.fn() as unknown as typeof fetch;
		});

		it('still lets tests and local runs through', async () => {
			expect((await verify()).valid).toBe(true);
		});

		it('refuses in production instead of switching the check off', async () => {
			process.env.NODE_ENV = 'production';
			const result = await verify();
			expect(result.valid).toBe(false);
			expect(result.error).toBe('reCAPTCHA configuration error');
			expect(global.fetch).not.toHaveBeenCalled();
		});
	});
});

describe('every public reCAPTCHA check names the action its form mints (round 5, M2)', () => {
	const controllers = path.join(process.cwd(), 'src', 'controllers');
	// Handler → the action the web mints for the request it sends there.
	// Traced from each getRecaptchaToken() call in apps/web to the endpoint it feeds.
	const EXPECTED: Array<[file: string, handler: string, action: keyof typeof RECAPTCHA_ACTIONS]> = [
		['authController.ts', 'register', 'USER_REGISTER'],
		['authController.ts', 'login', 'LOGIN'],
		['authController.ts', 'requestPasswordReset', 'PASSWORD_RESET_REQUEST'],
		['communityController.ts', 'recordPublicAttendance', 'PUBLIC_ATTENDANCE_TOGGLE'],
		['communityController.ts', 'acceptInvitation', 'COMMUNITY_INVITATION_ACCEPT'],
		['communityController.ts', 'publicJoinRequest', 'COMMUNITY_JOIN'],
		['communityController.ts', 'publicRegisterCommunity', 'COMMUNITY_REGISTER'],
		['invitationController.ts', 'acceptInvitation', 'INVITATION_ACCEPT'],
		['newsletterController.ts', 'subscribe', 'NEWSLETTER_SUBSCRIBE'],
		['participantController.ts', 'createParticipant', 'PARTICIPANT_REGISTER'],
		['participantController.ts', 'createCoupleParticipant', 'PARTICIPANT_REGISTER'],
		['participantController.ts', 'confirmExistingParticipantEmail', 'PARTICIPANT_REGISTER'],
		['participantController.ts', 'checkParticipantEmail', 'PARTICIPANT_EMAIL_CHECK'],
		['participantEmailProofController.ts', 'requestEmailProof', 'PARTICIPANT_EMAIL_PROOF_REQUEST'],
		['participantEmailProofController.ts', 'verifyEmailProof', 'PARTICIPANT_EMAIL_PROOF_VERIFY'],
		['santisimoController.ts', 'publicCreateSignup', 'SANTISIMO_SIGNUP'],
	];

	const handlerSource = (file: string, handler: string): string => {
		const source = fs.readFileSync(path.join(controllers, file), 'utf8');
		const declaration = new RegExp(
			`^\\s*(export\\s+const\\s+${handler}\\s*=|(static\\s+|public\\s+)?async\\s+${handler}\\s*\\()`,
			'm',
		);
		const match = declaration.exec(source);
		if (!match) throw new Error(`${file}: no handler ${handler}`);
		const from = match.index;
		const call = source.indexOf('.verifyToken(', from);
		return source.slice(call, source.indexOf(')', source.indexOf('}', call)) + 1);
	};

	it.each(EXPECTED)('%s · %s expects %s', (file, handler, action) => {
		expect(handlerSource(file, handler)).toContain(`action: RECAPTCHA_ACTIONS.${action}`);
	});

	it('leaves no reCAPTCHA check in a controller without an action', () => {
		const checks = fs
			.readdirSync(controllers)
			.filter((name) => name.endsWith('.ts'))
			.flatMap((name) => {
				const source = fs.readFileSync(path.join(controllers, name), 'utf8');
				return [...source.matchAll(/\.verifyToken\(/g)].map((m) => ({
					name,
					call: source.slice(m.index, source.indexOf('}', m.index) + 1),
				}));
			});
		expect(checks.length).toBe(EXPECTED.length);
		expect(checks.filter(({ call }) => !call.includes('action: RECAPTCHA_ACTIONS.'))).toEqual([]);
	});
});
