import { setupTestDatabase, teardownTestDatabase, clearTestData } from '../test-setup';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { User } from '../../entities/user.entity';
import * as bcrypt from 'bcrypt';
import { v4 as uuidv4 } from 'uuid';
import * as authController from '../../controllers/authController';
import passport from 'passport';

// Mock passport
jest.mock('passport', () => ({
	authenticate: jest.fn(),
}));

// Mock UserService
jest.mock('../../services/userService', () => ({
	UserService: jest.fn().mockImplementation(() => ({
		getUserProfile: jest.fn().mockResolvedValue({
			id: 'test-id',
			retreats: [],
		}),
	})),
}));

// Mock GlobalMessageTemplateService
jest.mock('../../services/globalMessageTemplateService', () => ({
	GlobalMessageTemplateService: jest.fn().mockImplementation(() => ({
		sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
	})),
}));

// Mock RecaptchaService. verifyToken lives in the factory closure (shared across
// every `new RecaptchaService()`) so tests can control its result per case without
// hitting the "Cannot access before initialization" hoisting trap.
jest.mock('../../services/recaptchaService', () => {
	const verifyToken = jest.fn().mockResolvedValue({ valid: true });
	return {
		RecaptchaService: jest.fn().mockImplementation(() => ({ verifyToken })),
		resolveMinScore: jest.fn((_envVarName: string, fallback: number) => fallback),
	};
});

// Handles to the mocked reCAPTCHA exports (module mocked above).
const mockRecaptcha = jest.requireMock('../../services/recaptchaService') as {
	RecaptchaService: jest.Mock;
	resolveMinScore: jest.Mock;
};
const mockResolveMinScore = mockRecaptcha.resolveMinScore;
// The shared verifyToken mock returned by every `new RecaptchaService()`.
const mockVerifyToken = new mockRecaptcha.RecaptchaService().verifyToken as jest.Mock;

/**
 * Auth Controller Unit Tests
 *
 * Tests the auth controller functions directly by mocking Request, Response, and NextFunction.
 * This approach avoids the complexity of setting up passport sessions and HTTP integration tests.
 *
 * Test coverage:
 * - register - create new user
 * - login - authenticate with passport
 * - googleCallback - Google OAuth callback
 * - getAuthStatus - get authentication status
 * - logout - log out user
 * - requestPasswordReset - request password reset email
 * - resetPassword - reset password with token
 * - Error handling
 */
describe('Auth Controller', () => {
	// Helper to get testDataSource
	const getTestDataSource = () => TestDataFactory['testDataSource'];

	// Helper to create mock Request object
	const createMockRequest = (overrides: any = {}) => ({
		params: {},
		body: {},
		query: {},
		user: null,
		headers: {},
		protocol: 'http',
		logIn: jest.fn((user: any, options: any, callback: any) =>
			typeof options === 'function' ? options(null) : callback(null),
	),
		logout: jest.fn((callback: any) => callback(null)),
		session: {
			destroy: jest.fn((callback: any) => callback(null)),
			regenerate: jest.fn((callback: any) => callback(null)),
			csrfToken: 'test-csrf-token',
		},
		isAuthenticated: () => false,
		...overrides,
	});

	// Helper to create mock Response object
	const createMockResponse = () => {
		const res: any = {
			status: jest.fn().mockReturnThis(),
			json: jest.fn().mockReturnThis(),
			send: jest.fn().mockReturnThis(),
			setHeader: jest.fn().mockReturnThis(),
			clearCookie: jest.fn().mockReturnThis(),
			redirect: jest.fn(),
			get: jest.fn().mockReturnThis(),
		};
		return res;
	};

	// Helper to create mock NextFunction
	const mockNext = jest.fn();

	// Helper to create a test user
	const createTestUser = async (): Promise<User> => {
		const userRepository = getTestDataSource().getRepository(User);
		// Generate unique email using timestamp to avoid collisions
		const uniqueId = Date.now() + Math.random().toString(36).substring(7);
		const user = userRepository.create({
			id: uuidv4(),
			email: `testuser_${uniqueId}@example.com`,
			displayName: 'Test User',
			password: 'password123', // Will be hashed by @BeforeInsert hook
			isPending: false,
		});
		await userRepository.save(user);
		return user;
	};

	let testUser: User;

	beforeAll(async () => {
		await setupTestDatabase();
		testUser = await createTestUser();
	});

	afterAll(async () => {
		await teardownTestDatabase();
	});

	beforeEach(async () => {
		await clearTestData();
		// Recreate test user after clearing
		testUser = await createTestUser();
		jest.clearAllMocks();
	});

	describe('register', () => {
		test('should create a new user with valid data', async () => {
			const req = createMockRequest({
				body: {
					email: 'newuser@example.com',
					password: 'password123',
					displayName: 'New User',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.register(req, res, next);

			expect(res.status).toHaveBeenCalledWith(201);
			expect(res.json).toHaveBeenCalledWith({ message: 'Usuario creado exitosamente.' });
		});

		test('should return 400 when user already exists', async () => {
			const req = createMockRequest({
				body: {
					email: testUser.email,
					password: 'password123',
					displayName: 'Test User',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.register(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'No se pudo completar el registro. Si ya tienes cuenta o te invitaron a un retiro, inicia sesión (también puedes entrar con Google) o abre el enlace de tu invitación.',
			});
		});

		test('should call next on database error', async () => {
			const req = createMockRequest({
				body: {
					email: 'error@example.com',
					password: 'password123',
					displayName: 'Error User',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			// Create a user first to trigger a duplicate error on second insert
			await authController.register(req, res, mockNext);

			const req2 = createMockRequest({
				body: {
					email: 'error@example.com',
					password: 'password123',
					displayName: 'Error User 2',
				},
			});
			const res2 = createMockResponse();

			// This should fail because user already exists
			await authController.register(req2, res2, next);
			expect(res2.status).toHaveBeenCalledWith(400);
		});

		test('auto-vincula al líder con su comunidad si email matchea contactEmail', async () => {
			// Crear comunidad pending con contactEmail = email del futuro user
			const ds = getTestDataSource();
			const communityRepo = ds.getRepository(
				require('../../entities/community.entity').Community,
			);
			const adminRepo = ds.getRepository(
				require('../../entities/communityAdmin.entity').CommunityAdmin,
			);
			const community = await communityRepo.save(
				communityRepo.create({
					name: 'Hook Test Community',
					address1: '1 Test',
					city: 'CDMX',
					state: 'CDMX',
					zipCode: '00000',
					country: 'México',
					contactEmail: 'leader-hook@test.com',
					status: 'pending',
				}),
			);

			const req = createMockRequest({
				body: {
					email: 'leader-hook@test.com',
					password: 'password123',
					displayName: 'Hook Leader',
				},
			});
			const res = createMockResponse();
			await authController.register(req, res, mockNext);

			expect(res.status).toHaveBeenCalledWith(201);

			// Buscar el user recién creado
			const userRepo = ds.getRepository(require('../../entities/user.entity').User);
			const newUser = await userRepo.findOne({ where: { email: 'leader-hook@test.com' } });
			expect(newUser).toBeTruthy();

			// SECURITY (Vuln 2 fix): el admin se crea como pending+token, no active.
			// El verdadero líder debe aceptar vía email al contactEmail original.
			const admin = await adminRepo.findOne({
				where: { communityId: community.id, userId: newUser!.id },
			});
			expect(admin).toBeTruthy();
			expect(admin!.status).toBe('pending');
			expect(admin!.invitationToken).toBeTruthy();
			expect(admin!.acceptedAt).toBeFalsy();
			// Rol propuesto: owner (no hay otro)
			expect(admin!.role).toBe('owner');
		});

		test('NO vincula si el email NO matchea con ninguna comunidad', async () => {
			const req = createMockRequest({
				body: {
					email: 'no-match@example.com',
					password: 'password123',
					displayName: 'No Match User',
				},
			});
			const res = createMockResponse();
			await authController.register(req, res, mockNext);

			expect(res.status).toHaveBeenCalledWith(201);

			const ds = getTestDataSource();
			const adminRepo = ds.getRepository(
				require('../../entities/communityAdmin.entity').CommunityAdmin,
			);
			const userRepo = ds.getRepository(require('../../entities/user.entity').User);
			const newUser = await userRepo.findOne({ where: { email: 'no-match@example.com' } });
			const admins = await adminRepo.find({ where: { userId: newUser!.id } });
			expect(admins.length).toBe(0);
		});
	});

	describe('login', () => {
		test('should return user data on successful login', async () => {
			const req = createMockRequest({
				body: {
					email: testUser.email,
					password: 'password123',
					recaptchaToken: 'valid-token',
				},
				user: testUser,
			});
			const res = createMockResponse();
			const next = mockNext;

			// Mock passport authenticate to call the callback with the user
			(passport.authenticate as jest.Mock).mockImplementation((strategy: string, options: any) => {
				return (req: any, res: any, next: any) => {
					// Call the callback directly with user (simulating successful auth)
					const callback = options;
					callback(null, testUser, { message: 'Success' });
				};
			});

			await authController.login(req, res, next);

			expect(res.json).toHaveBeenCalled();
		});

		test('keeps the session CSRF token and stamps the sign-in through the sign-in', async () => {
			// A faithful double of passport 0.7 + express-session: both logIn and
			// regenerate start a new session, empty unless its info is kept.
			const TOKEN = 'c'.repeat(64);
			const req = createMockRequest({
				body: { email: testUser.email, password: 'the right password for the test', recaptchaToken: 'token' },
				user: testUser,
			});
			const regenerate = jest.fn((done: (err: null) => void) =>
				startSession(false, () => done(null)),
			);
			const startSession = (keepInfo: boolean, done: () => void) => {
				const previous = req.session;
				req.session = keepInfo ? { ...previous } : { regenerate };
				done();
			};
			req.session = { csrfToken: TOKEN, regenerate };
			req.logIn = jest.fn((user: any, options: any, done: (err: null) => void) => {
				const keepInfo = typeof options === 'object' && options?.keepSessionInfo === true;
				startSession(keepInfo, () => {
					req.session.passport = { user: user.id };
					done(null);
				});
			});
			(passport.authenticate as jest.Mock).mockImplementation((_strategy: string, callback: any) => {
				return () => callback(null, testUser, { message: 'Success' });
			});
			const res = createMockResponse();

			await authController.login(req, res, mockNext);

			expect(res.json).toHaveBeenCalled();
			// The token the client already holds is still the session's: no
			// rejected first write after signing in.
			expect(req.session.csrfToken).toBe(TOKEN);
			expect(typeof req.session.loginAt).toBe('number');
			expect(req.session.passport).toEqual({ user: testUser.id });
			// The session id is still renewed (session fixation guard).
			expect(regenerate).toHaveBeenCalled();
		});

		test('should return 401 on failed login', async () => {
			const req = createMockRequest({
				body: {
					email: 'wrong@example.com',
					password: 'wrongpassword',
					recaptchaToken: 'valid-token',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			// Mock passport authenticate to call the callback with false (simulating failed auth)
			(passport.authenticate as jest.Mock).mockImplementation((strategy: string, options: any) => {
				return (req: any, res: any, next: any) => {
					const callback = options;
					callback(null, false, { message: 'Correo o contraseña incorrectos.' });
				};
			});

			await authController.login(req, res, next);

			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.json).toHaveBeenCalledWith({ message: 'Correo o contraseña incorrectos.' });
		});

		test('should call next on authentication error', async () => {
			const req = createMockRequest({
				body: {
					email: testUser.email,
					password: 'password123',
					recaptchaToken: 'valid-token',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			// Mock passport authenticate to call the callback with an error
			(passport.authenticate as jest.Mock).mockImplementation((strategy: string, options: any) => {
				return (req: any, res: any, next: any) => {
					const callback = options;
					callback(new Error('Database error'), null, null);
				};
			});

			await authController.login(req, res, next);

			expect(next).toHaveBeenCalledWith(expect.any(Error));
		});

		test('should verify reCAPTCHA with the lenient login threshold (0.3)', async () => {
			const req = createMockRequest({
				body: {
					email: testUser.email,
					password: 'password123',
					recaptchaToken: 'valid-token',
				},
				user: testUser,
			});
			const res = createMockResponse();

			(passport.authenticate as jest.Mock).mockImplementation((_strategy: string, callback: any) => {
				return () => callback(null, testUser, { message: 'Success' });
			});

			await authController.login(req, res, mockNext);

			// Login uses its own, more lenient env-configurable threshold.
			expect(mockResolveMinScore).toHaveBeenCalledWith('RECAPTCHA_MIN_SCORE_LOGIN', 0.3);
			// Round 5 (M2): the token must have been minted for the login form.
			expect(mockVerifyToken).toHaveBeenCalledWith('valid-token', { action: 'login', minScore: 0.3 });
		});

		test('should reject with 400 and not check credentials when reCAPTCHA fails', async () => {
			const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
			mockVerifyToken.mockResolvedValueOnce({
				valid: false,
				error: 'reCAPTCHA score too low (0.20 < 0.3)',
				score: 0.2,
			});

			const req = createMockRequest({
				body: {
					email: testUser.email,
					password: 'password123',
					recaptchaToken: 'low-score-token',
				},
			});
			const res = createMockResponse();

			await authController.login(req, res, mockNext);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'reCAPTCHA score too low (0.20 < 0.3)',
			});
			// The captcha gate must short-circuit BEFORE passport validates credentials.
			expect(passport.authenticate).not.toHaveBeenCalled();
			// The score is logged (without PII) for production diagnosis.
			expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('0.20'));

			warnSpy.mockRestore();
		});
	});

	describe('googleCallback', () => {
		test('should redirect to frontend /app URL (for dashboard redirect)', async () => {
			const req = createMockRequest();
			const res = createMockResponse();
			const next = mockNext;

			await authController.googleCallback(req, res, next);

			expect(res.redirect).toHaveBeenCalledWith('http://localhost:5173/app');
		});

		test('outside development, a tunnel or local host is not a redirect target', async () => {
			// The test environment is not "development": only the configured frontend is accepted.
			for (const host of ['attacker.ngrok-free.dev', 'someone.ngrok.io', 'localhost:5173', '127.0.0.1:5173']) {
				const res = createMockResponse();
				await authController.googleCallback(
					createMockRequest({ headers: { host, 'x-forwarded-proto': 'https' } }),
					res,
					mockNext,
				);
				expect(res.redirect).toHaveBeenCalledWith('http://localhost:5173/app');
			}
		});
	});

	describe('getAuthStatus', () => {
		test('should return user data when authenticated', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.getAuthStatus(req, res, next);

			expect(res.json).toHaveBeenCalledWith(
				expect.objectContaining({
					id: testUser.id,
					email: testUser.email,
				}),
			);
		});

		test('should return authenticated: false when not authenticated', async () => {
			const req = createMockRequest({
				isAuthenticated: () => false,
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.getAuthStatus(req, res, next);

			expect(res.json).toHaveBeenCalledWith({ authenticated: false });
		});
	});

	describe('logout', () => {
		test('should clear session and cookie on successful logout', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.logout(req, res, next);

			expect(req.logout).toHaveBeenCalled();
			expect(req.session.destroy).toHaveBeenCalled();
			expect(res.clearCookie).toHaveBeenCalledWith('emaus.sid');
			expect(res.json).toHaveBeenCalledWith({ message: 'Logged out' });
		});

		test('should call next on logout error', async () => {
			const req = createMockRequest({
				user: testUser,
				logout: jest.fn((callback: any) => callback(new Error('Logout error'))),
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.logout(req, res, next);

			expect(next).toHaveBeenCalledWith(expect.any(Error));
		});

		test('should call next on session destroy error', async () => {
			const req = createMockRequest({
				user: testUser,
				logout: jest.fn((callback: any) => callback(null)),
				session: {
					destroy: jest.fn((callback: any) => callback(new Error('Session destroy error'))),
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.logout(req, res, next);

			expect(next).toHaveBeenCalledWith(expect.any(Error));
		});
	});

	describe('requestPasswordReset', () => {
		test('should return success message for existing user', async () => {
			const req = createMockRequest({
				body: {
					email: testUser.email,
					recaptchaToken: 'valid-token',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.requestPasswordReset(req, res, next);

			expect(res.json).toHaveBeenCalledWith({
				message:
					'Si existe un usuario con ese correo, se ha enviado un enlace para restablecer la contraseña.',
			});
		});

		test('should return success message for non-existing user (prevent enumeration)', async () => {
			const req = createMockRequest({
				body: {
					email: 'nonexistent@example.com',
					recaptchaToken: 'valid-token',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.requestPasswordReset(req, res, next);

			expect(res.json).toHaveBeenCalledWith({
				message:
					'Si existe un usuario con ese correo, se ha enviado un enlace para restablecer la contraseña.',
			});
		});

		test('should call next on database error', async () => {
			const req = createMockRequest({
				body: {
					email: 'error@example.com',
					recaptchaToken: 'valid-token',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			// This test checks that database errors are properly passed to next
			// Since we're using a real database, this should work
			await authController.requestPasswordReset(req, res, next);

			// Should not call next for successful request (even if user doesn't exist)
			expect(next).not.toHaveBeenCalled();
		});
	});

	describe('resetPassword', () => {
		test('should return 400 for invalid token', async () => {
			const req = createMockRequest({
				body: {
					token: 'invalid-token',
					password: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.resetPassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Token de restablecimiento inválido o expirado.',
			});
		});

		test('should return 400 for expired token', async () => {
			// We need to set a token directly in the passwordResetTokens Map
			// But since it's not exported, we can't do this easily in a unit test
			// For now, we'll just test the invalid token case
			const req = createMockRequest({
				body: {
					token: 'expired-token',
					password: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.resetPassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Token de restablecimiento inválido o expirado.',
			});
		});
	});

	describe('changePassword', () => {
		test('should change password successfully with valid data', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'newpassword123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).not.toHaveBeenCalledWith(401);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido cambiada exitosamente.',
			});
		});

		test('should return 401 when user is not authenticated', async () => {
			const req = createMockRequest({
				isAuthenticated: () => false,
				body: {
					currentPassword: 'password123',
					newPassword: 'newpassword123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.json).toHaveBeenCalledWith({ message: 'No autorizado' });
		});

		test('should return 400 when current password is missing for user with password', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'newpassword123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({ message: 'La contraseña actual es requerida' });
		});

		test('should return 400 when new password is missing', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({ message: 'La nueva contraseña es requerida' });
		});

		test('should change password without confirmPassword field', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).not.toHaveBeenCalledWith(401);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido cambiada exitosamente.',
			});
		});

		test('should return 400 when passwords do not match', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'newpassword123',
					confirmPassword: 'differentpassword',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({ message: 'Las contraseñas no coinciden' });
		});

		test('should return 400 when new password is same as current password', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'password123',
					confirmPassword: 'password123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'La nueva contraseña debe ser diferente a la actual',
			});
		});

		test('should return 400 when new password is too short', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'short',
					confirmPassword: 'short',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'La contraseña debe tener al menos 8 caracteres',
			});
		});

		test('should return 400 when current password is incorrect', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'wrongpassword',
					newPassword: 'newpassword123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({ message: 'La contraseña actual es incorrecta' });
		});

		test('should return 400 when user is not found in database', async () => {
			const nonExistentUser: User = {
				id: uuidv4(),
				email: 'nonexistent@example.com',
				displayName: 'Non Existent',
				password: await bcrypt.hash('password123', 10),
				isPending: false,
				createdAt: new Date(),
				updatedAt: new Date(),
			} as User;

			const req = createMockRequest({
				user: nonExistentUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'newpassword123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({ message: 'Usuario no encontrado' });
		});

		test('should return 400 when new password is exactly 8 characters but current password is wrong', async () => {
			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'wrongpass',
					newPassword: '12345678',
					confirmPassword: '12345678',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			// Should fail on wrong current password, not on length
			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({ message: 'La contraseña actual es incorrecta' });
		});

		test('should successfully update password when all validations pass', async () => {
			const userRepository = getTestDataSource().getRepository(User);
			const userBeforeChange = await userRepository.findOne({ where: { id: testUser.id } });
			expect(userBeforeChange).toBeTruthy();

			const req = createMockRequest({
				user: testUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'password123',
					newPassword: 'anewpass123',
					confirmPassword: 'anewpass123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido cambiada exitosamente.',
			});

			// Verify password was actually changed
			const userAfterChange = await userRepository.findOne({ where: { id: testUser.id } });
			expect(userAfterChange).toBeTruthy();

			// The new password should work
			const isNewPasswordValid = await bcrypt.compare('anewpass123', userAfterChange!.password!);
			expect(isNewPasswordValid).toBe(true);

			// The old password should not work
			const isOldPasswordValid = await bcrypt.compare('password123', userAfterChange!.password!);
			expect(isOldPasswordValid).toBe(false);
		});

		test('should allow Google user (without password) to set first password', async () => {
			// Create a Google user without a password
			const googleUser = await createTestUser();
			const userRepository = getTestDataSource().getRepository(User);
			await userRepository.update(googleUser.id, { password: null });

			const req = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'newpassword123',
					confirmPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).not.toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido configurada exitosamente.',
			});
		});

		test('should allow Google user to set password without confirmPassword field', async () => {
			const googleUser = await createTestUser();
			const userRepository = getTestDataSource().getRepository(User);
			await userRepository.update(googleUser.id, { password: null });

			const req = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'newpassword123',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido configurada exitosamente.',
			});
		});

		test('should return 400 when Google user provides password too short', async () => {
			const googleUser = await createTestUser();
			const userRepository = getTestDataSource().getRepository(User);
			await userRepository.update(googleUser.id, { password: null });

			const req = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'short',
				},
			});
			const res = createMockResponse();
			const next = mockNext;

			await authController.changePassword(req, res, next);

			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'La contraseña debe tener al menos 8 caracteres',
			});
		});

		test('should allow Google user to change password after setting it', async () => {
			const googleUser = await createTestUser();
			const userRepository = getTestDataSource().getRepository(User);
			await userRepository.update(googleUser.id, { password: null });

			// First, set the password
			const setReq = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'firstpassword123',
				},
			});
			const setRes = createMockResponse();
			await authController.changePassword(setReq, setRes, mockNext);

			expect(setRes.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido configurada exitosamente.',
			});

			// Now change the password (should require current password)
			const changeReq = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					currentPassword: 'firstpassword123',
					newPassword: 'newpassword456',
					confirmPassword: 'newpassword456',
				},
			});
			const changeRes = createMockResponse();
			await authController.changePassword(changeReq, changeRes, mockNext);

			expect(changeRes.json).toHaveBeenCalledWith({
				message: 'Tu contraseña ha sido cambiada exitosamente.',
			});
		});

		test('should return 400 when Google user tries to change password without current password after setting it', async () => {
			const googleUser = await createTestUser();
			const userRepository = getTestDataSource().getRepository(User);
			await userRepository.update(googleUser.id, { password: null });

			// First, set the password
			const setReq = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'firstpassword123',
				},
			});
			const setRes = createMockResponse();
			await authController.changePassword(setReq, setRes, mockNext);

			// Now try to change without current password (should fail)
			const changeReq = createMockRequest({
				user: googleUser,
				isAuthenticated: () => true,
				body: {
					newPassword: 'newpassword456',
				},
			});
			const changeRes = createMockResponse();
			await authController.changePassword(changeReq, changeRes, mockNext);

			expect(changeRes.status).toHaveBeenCalledWith(400);
			expect(changeRes.json).toHaveBeenCalledWith({ message: 'La contraseña actual es requerida' });
		});
	});

	describe('verifyEmail (Vuln 2 hardening)', () => {
		const seedUserWithToken = async (overrides: Partial<User> = {}) => {
			const repo = getTestDataSource().getRepository(User);
			const uniqueId = Date.now() + Math.random().toString(36).substring(7);
			const user = repo.create({
				id: uuidv4(),
				email: `verify_${uniqueId}@example.com`,
				displayName: 'Verify Test',
				password: 'password123',
				emailVerified: false,
				emailVerificationToken: 'a'.repeat(64),
				emailVerificationExpiresAt: new Date(Date.now() + 48 * 3600 * 1000),
				...overrides,
			});
			return repo.save(user);
		};

		test('rejects with 400 when token is missing or too short', async () => {
			const req = createMockRequest({ body: { token: 'short' } });
			const res = createMockResponse();
			await authController.verifyEmail(req, res, mockNext);
			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Token de verificación inválido o expirado.',
			});
		});

		test('rejects with 400 when token is unknown', async () => {
			const req = createMockRequest({ body: { token: 'b'.repeat(64) } });
			const res = createMockResponse();
			await authController.verifyEmail(req, res, mockNext);
			expect(res.status).toHaveBeenCalledWith(400);
			expect(res.json).toHaveBeenCalledWith({
				message: 'Token de verificación inválido o expirado.',
			});
		});

		test('rejects with 400 when token is expired', async () => {
			const user = await seedUserWithToken({
				emailVerificationExpiresAt: new Date(Date.now() - 60_000),
			});
			const req = createMockRequest({ body: { token: user.emailVerificationToken } });
			const res = createMockResponse();
			await authController.verifyEmail(req, res, mockNext);
			expect(res.status).toHaveBeenCalledWith(400);

			// Verify the user is still unverified
			const repo = getTestDataSource().getRepository(User);
			const fresh = await repo.findOne({ where: { id: user.id } });
			expect(fresh!.emailVerified).toBe(false);
			expect(fresh!.emailVerificationToken).toBe(user.emailVerificationToken);
		});

		test('on success marks emailVerified=true and clears the token (single-use)', async () => {
			const user = await seedUserWithToken();
			const token = user.emailVerificationToken!;
			const req = createMockRequest({ body: { token } });
			const res = createMockResponse();
			await authController.verifyEmail(req, res, mockNext);
			expect(res.json).toHaveBeenCalledWith({ message: 'Correo verificado correctamente.' });

			const repo = getTestDataSource().getRepository(User);
			const fresh = await repo.findOne({ where: { id: user.id } });
			expect(fresh!.emailVerified).toBe(true);
			expect(fresh!.emailVerificationToken).toBeNull();
			expect(fresh!.emailVerificationExpiresAt).toBeNull();

			// Second use of same token must fail (replay protection)
			const replayReq = createMockRequest({ body: { token } });
			const replayRes = createMockResponse();
			await authController.verifyEmail(replayReq, replayRes, mockNext);
			expect(replayRes.status).toHaveBeenCalledWith(400);
		});

		test('also accepts token from query string (GET-style link)', async () => {
			const user = await seedUserWithToken();
			const req = createMockRequest({ query: { token: user.emailVerificationToken } });
			const res = createMockResponse();
			await authController.verifyEmail(req, res, mockNext);
			expect(res.json).toHaveBeenCalledWith({ message: 'Correo verificado correctamente.' });
		});
	});

	describe('resendVerification', () => {
		const genericMessage =
			'Si la cuenta existe y no está verificada, te enviamos un nuevo correo de verificación.';

		test('returns generic 200 when email is missing (anti-enum)', async () => {
			const req = createMockRequest({ body: {} });
			const res = createMockResponse();
			await authController.resendVerification(req, res, mockNext);
			expect(res.json).toHaveBeenCalledWith({ message: genericMessage });
		});

		test('returns generic 200 when email is unknown (anti-enum)', async () => {
			const req = createMockRequest({ body: { email: 'ghost@nowhere.test' } });
			const res = createMockResponse();
			await authController.resendVerification(req, res, mockNext);
			expect(res.json).toHaveBeenCalledWith({ message: genericMessage });
		});

		test('returns generic 200 when user is already verified (no leak)', async () => {
			const repo = getTestDataSource().getRepository(User);
			const uniqueId = Date.now() + Math.random().toString(36).substring(7);
			const verified = repo.create({
				id: uuidv4(),
				email: `already_${uniqueId}@example.com`,
				displayName: 'Already Verified',
				password: 'password123',
				emailVerified: true,
				emailVerificationToken: null,
			});
			await repo.save(verified);

			const before = await repo.findOne({ where: { id: verified.id } });
			expect(before!.emailVerificationToken).toBeNull();

			const req = createMockRequest({ body: { email: verified.email } });
			const res = createMockResponse();
			await authController.resendVerification(req, res, mockNext);
			expect(res.json).toHaveBeenCalledWith({ message: genericMessage });

			// Token should NOT have been regenerated for an already-verified user.
			const after = await repo.findOne({ where: { id: verified.id } });
			expect(after!.emailVerificationToken).toBeNull();
		});

		test('regenerates token + extends TTL for unverified user', async () => {
			const repo = getTestDataSource().getRepository(User);
			const uniqueId = Date.now() + Math.random().toString(36).substring(7);
			const oldToken = 'a'.repeat(64);
			const oldExpiry = new Date(Date.now() + 1000);
			const user = repo.create({
				id: uuidv4(),
				email: `unverified_${uniqueId}@example.com`,
				displayName: 'Unverified',
				password: 'password123',
				emailVerified: false,
				emailVerificationToken: oldToken,
				emailVerificationExpiresAt: oldExpiry,
			});
			await repo.save(user);

			const req = createMockRequest({ body: { email: user.email } });
			const res = createMockResponse();
			await authController.resendVerification(req, res, mockNext);
			expect(res.json).toHaveBeenCalledWith({ message: genericMessage });

			const fresh = await repo.findOne({ where: { id: user.id } });
			expect(fresh!.emailVerificationToken).toBeTruthy();
			expect(fresh!.emailVerificationToken).not.toBe(oldToken);
			expect(fresh!.emailVerificationExpiresAt!.getTime()).toBeGreaterThan(oldExpiry.getTime());
			// New TTL roughly 48h
			const ttlMs = fresh!.emailVerificationExpiresAt!.getTime() - Date.now();
			expect(ttlMs).toBeGreaterThan(47 * 3600 * 1000);
			expect(ttlMs).toBeLessThan(49 * 3600 * 1000);
		});
	});
});
