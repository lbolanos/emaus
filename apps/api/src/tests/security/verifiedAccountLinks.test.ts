/**
 * Round 5 (2026-12-14): registration used to tie every participant record that
 * shares the email to the new account on the spot. The account had not proved
 * it owns the inbox — anyone may type someone else's address — and with the
 * link came the self-service of that person's record (PUT /participants/self).
 *
 * The link now happens when the inbox is proved: the verification link, a
 * password reset, or Google. Real controllers and services on the test
 * database.
 */
// register() checks reCAPTCHA first and mails a verification link when SMTP is
// configured. Both are replaced: with a developer's .env present (real secret,
// real SMTP) the service would call Google and the test would reach a mailbox.
jest.mock('../../services/recaptchaService', () => ({
	RecaptchaService: jest.fn().mockImplementation(() => ({
		verifyToken: jest.fn().mockResolvedValue({ valid: true }),
	})),
}));

jest.mock('../../services/emailService', () => ({
	EmailService: jest.fn().mockImplementation(() => ({
		isSmtpConfigured: () => false,
		sendEmail: jest.fn().mockResolvedValue(true),
	})),
}));
import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { AppDataSource } from '@/data-source';
import { User } from '@/entities/user.entity';
import { Participant } from '@/entities/participant.entity';
import { RetreatParticipant } from '@/entities/retreatParticipant.entity';
import * as bcrypt from 'bcrypt';
import {
	register,
	verifyEmail,
	resetPassword,
} from '@/controllers/authController';
import { resolveGoogleUser, linkParticipantsToVerifiedUser } from '@/services/authService';

const stamp = Date.now();
const seq = { n: 0 };
const emailOf = (who: string) => `r5-link-${who}-${stamp}@example.com`;
const PASSWORD = 'a password chosen at registration';

const mockRes = () => {
	const res: any = {
		status: jest.fn().mockReturnThis(),
		json: jest.fn().mockReturnThis(),
		send: jest.fn().mockReturnThis(),
		setHeader: jest.fn().mockReturnThis(),
		clearCookie: jest.fn().mockReturnThis(),
		redirect: jest.fn(),
	};
	return res;
};
const mockReq = (overrides: any = {}) => ({
	params: {},
	body: {},
	query: {},
	user: null,
	headers: {},
	protocol: 'http',
	logIn: jest.fn((user: any, callback: any) => callback(null)),
	logout: jest.fn((callback: any) => callback(null)),
	session: {
		destroy: jest.fn((callback: any) => callback(null)),
		regenerate: jest.fn((callback: any) => callback(null)),
		csrfToken: 'x',
	},
	isAuthenticated: () => false,
	...overrides,
});
const mockNext = jest.fn();

let retreatId: string;

const userRepo = () => AppDataSource.getRepository(User);
const participantRepo = () => AppDataSource.getRepository(Participant);
const membershipRepo = () => AppDataSource.getRepository(RetreatParticipant);

const mkRecord = (email: string) => TestDataFactory.createTestParticipant(retreatId, { email });

const stateOf = async (user: User, email: string) => {
	const freshUser = await userRepo().findOneBy({ id: user.id });
	const record = await participantRepo().findOneBy({ email });
	const membership = record ? await membershipRepo().findOneBy({ participantId: record.id }) : null;
	return {
		emailVerified: freshUser?.emailVerified,
		participantId: freshUser?.participantId ?? null,
		recordOwner: record?.userId ?? null,
		membershipOwner: membership?.userId ?? null,
	};
};

// clearTestData() does not reach `participants` (it lists "participant"), and
// users.participantId / participants.userId point at each other: remove this
// suite's own rows first, in an order the foreign keys accept.
const removeOwnRows = async () => {
	await AppDataSource.query(`UPDATE users SET participantId = NULL WHERE id LIKE 'r5-link-${stamp}-%'`);
	const own = `(SELECT id FROM participants WHERE email LIKE 'r5-link-%${stamp}@example.com')`;
	await AppDataSource.query(`DELETE FROM retreat_participants WHERE participantId IN ${own}`);
	await AppDataSource.query(`DELETE FROM participants WHERE id IN ${own}`);
	await AppDataSource.query(`DELETE FROM users WHERE id LIKE 'r5-link-${stamp}-%'`);
};

describe('participant records are tied to an account only once it owns the inbox (round 5)', () => {
	beforeAll(async () => {
		await setupTestDatabase();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await removeOwnRows();
		await clearTestData();
		seq.n += 1;
		retreatId = (await TestDataFactory.createTestRetreat()).id;
	});

	const registerAccount = async (who: string) => {
		const email = emailOf(who);
		const res = mockRes();
		await register(mockReq({ body: { email, password: PASSWORD, displayName: 'Round Five' } }), res, mockNext);
		expect(res.status).toHaveBeenCalledWith(201);
		const user = await userRepo().findOneBy({ email });
		expect(user).toBeDefined();
		return user!;
	};

	const seedVerifiedAccount = async (who: string, overrides: Partial<User> = {}) => {
		const email = emailOf(who);
		return userRepo().save(
			userRepo().create({
				id: `r5-link-${stamp}-${seq.n}-${Math.random().toString(36).slice(2, 8)}`,
				email,
				displayName: 'Round Five',
				password: PASSWORD,
				isPending: false,
				...overrides,
			}),
		);
	};

	it('registration leaves the records that share the email alone', async () => {
		const email = emailOf('register');
		await mkRecord(email);

		const user = await registerAccount('register');

		expect(await stateOf(user, email)).toEqual({
			emailVerified: false,
			participantId: null,
			recordOwner: null,
			membershipOwner: null,
		});
	});

	it('verifying the email ties them to the account', async () => {
		const email = emailOf('verify');
		await mkRecord(email);
		const user = await seedVerifiedAccount('verify', {
			emailVerified: false,
			emailVerificationToken: 'r5-verification-token-0123456789abcdef',
			emailVerificationExpiresAt: new Date(Date.now() + 60_000),
		});

		const res = mockRes();
		await verifyEmail(mockReq({ body: { token: 'r5-verification-token-0123456789abcdef' } }), res, mockNext);

		expect(res.json).toHaveBeenCalledWith({ message: 'Correo verificado correctamente.' });
		const record = await participantRepo().findOneBy({ email });
		expect(await stateOf(user, email)).toEqual({
			emailVerified: true,
			participantId: record!.id,
			recordOwner: user.id,
			membershipOwner: user.id,
		});
	});

	it('a failed verification ties nothing', async () => {
		const email = emailOf('verify-fail');
		await mkRecord(email);
		const user = await seedVerifiedAccount('verify-fail', {
			emailVerified: false,
			emailVerificationToken: 'r5-verification-token-ffffffffffffffff',
			emailVerificationExpiresAt: new Date(Date.now() + 60_000),
		});

		const res = mockRes();
		await verifyEmail(mockReq({ body: { token: 'r5-verification-token-0000000000000000' } }), res, mockNext);

		expect(res.status).toHaveBeenCalledWith(400);
		expect((await stateOf(user, email)).recordOwner).toBeNull();
	});

	it('a password reset done from the inbox ties them too', async () => {
		const email = emailOf('reset');
		await mkRecord(email);
		const plainToken = 'r5-plain-reset-token-0123456789abcdef';
		const user = await seedVerifiedAccount('reset', {
			emailVerified: false,
			passwordResetToken: plainToken,
			passwordResetTokenExpiresAt: new Date(Date.now() + 60_000),
		});
		// The controller stores the SHA-256 of the token.
		await userRepo().update({ id: user.id }, { passwordResetToken: require('crypto').createHash('sha256').update(plainToken).digest('hex') });

		const res = mockRes();
		await resetPassword(mockReq({ body: { token: plainToken, password: 'the new password' } }), res, mockNext);

		expect(res.json).toHaveBeenCalledWith({ message: 'La contraseña ha sido restablecida exitosamente.' });
		const record = await participantRepo().findOneBy({ email });
		expect((await stateOf(user, email))).toMatchObject({
			emailVerified: true,
			participantId: record!.id,
			recordOwner: user.id,
			membershipOwner: user.id,
		});
	});

	it('the link refuses an account that has not verified its email', async () => {
		const email = emailOf('helper');
		await mkRecord(email);
		const user = await seedVerifiedAccount('helper', { emailVerified: false });

		await linkParticipantsToVerifiedUser(user);

		expect((await stateOf(user, email)).recordOwner).toBeNull();
	});

	it('Google signing into an unverified local account drops its password and ties the records', async () => {
		const email = emailOf('google');
		await mkRecord(email);
		const user = await seedVerifiedAccount('google', {
			emailVerified: false,
			password: await bcrypt.hash(PASSWORD, 10),
		});
		const record = await participantRepo().findOneBy({ email });

		const resolved = await resolveGoogleUser(AppDataSource, {
			id: `google-${stamp}`,
			displayName: 'Round Five',
			emails: [{ value: email }],
		});

		const fresh = await userRepo().findOneBy({ id: user.id });
		expect(fresh!.googleId).toBe(`google-${stamp}`);
		expect(fresh!.emailVerified).toBe(true);
		// Whoever opened the account before verifying chose that password: it no longer opens anything.
		expect(fresh!.password ?? null).toBeNull();
		expect(await bcrypt.compare(PASSWORD, fresh!.password ?? '')).toBe(false);
		expect((await participantRepo().findOneBy({ id: record!.id }))?.userId).toBe(user.id);
		expect(resolved.id).toBe(user.id);
	});

	it('Google signing into a verified local account leaves its password alone', async () => {
		const email = emailOf('google-ok');
		const hash = await bcrypt.hash(PASSWORD, 10);
		const user = await seedVerifiedAccount('google-ok', { emailVerified: true, password: hash });

		await resolveGoogleUser(AppDataSource, {
			id: `google-ok-${stamp}`,
			displayName: 'Round Five',
			emails: [{ value: email }],
		});

		const fresh = await userRepo().findOneBy({ id: user.id });
		expect(fresh!.password).toBe(hash);
		expect(await bcrypt.compare(PASSWORD, fresh!.password!)).toBe(true);
	});
});
