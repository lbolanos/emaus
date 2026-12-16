/**
 * Round 5 (2026-12-14): POST /participants/new and /participants/couple/new have
 * no session. Their schema is the whole participant record, so a stranger could
 * send staff-only columns along with the form (scholarship, cancellation,
 * assignment, per-retreat marks, audit timestamps) — on a new record, or on the
 * existing record the endpoint reuses when the email already exists.
 *
 * Only the fields the public forms fill may reach the service.
 *
 * Database-independent: the services are Jest mocks, as in
 * participantPhoneValidation.test.ts.
 */
// Round 5, B1: these suites drive the controller with every service replaced.
// The check that asks for the mailed code reads the real tables to see whether
// the email has a record; with no database behind it, it is told there is none.
jest.mock('../../services/participantEmailProofService', () => {
	const actual = jest.requireActual('../../services/participantEmailProofService');
	return {
		...actual,
		assertEmailProof: async () => undefined,
		emailsNeedingProof: async () => [],
	};
});

import { Request, Response, NextFunction } from 'express';

jest.mock('typeorm', () => {
	const actual = jest.requireActual('typeorm');
	return {
		...actual,
		DataSource: jest.fn().mockImplementation(() => ({
			getRepository: jest.fn().mockReturnValue({
				findOne: jest.fn(),
				find: jest.fn(),
				save: jest.fn(),
				create: jest.fn(),
			}),
			initialize: jest.fn().mockResolvedValue(undefined),
			isInitialized: true,
			transaction: jest.fn(),
		})),
	};
});

jest.mock('../../data-source', () => ({
	AppDataSource: {
		getRepository: jest.fn().mockReturnValue({
			findOne: jest.fn(),
			find: jest.fn(),
			save: jest.fn(),
			create: jest.fn(),
		}),
		initialize: jest.fn().mockResolvedValue(undefined),
		isInitialized: true,
		transaction: jest.fn(),
	},
}));

jest.mock('../../services/recaptchaService', () => ({
	RecaptchaService: jest.fn().mockImplementation(() => ({
		verifyToken: jest.fn().mockResolvedValue({ valid: true }),
	})),
}));

const mockCreateParticipant = jest.fn();
const mockCreateCoupleParticipants = jest.fn();
const mockValidateParticipant = jest.fn();
const mockValidateCoupleParticipants = jest.fn();
jest.mock('../../services/participantService', () => ({
	checkParticipantExists: jest.fn(),
	createParticipant: mockCreateParticipant,
	createCoupleParticipants: mockCreateCoupleParticipants,
	confirmExistingParticipant: jest.fn(),
	validateParticipant: mockValidateParticipant,
	validateCoupleParticipants: mockValidateCoupleParticipants,
}));

jest.mock('../../services/retreatService', () => ({
	findById: jest.fn().mockResolvedValue({ id: 'retreat', house: { country: 'México' } }),
}));

import {
	createParticipant,
	createCoupleParticipant,
} from '../../controllers/participantController';

const RETREAT_ID = '00000000-0000-0000-0000-000000000001';
const NEXT_ID = '00000000-0000-0000-0000-000000000010';

const createMockReq = (body: unknown): Request =>
	({ params: {}, query: {}, body }) as unknown as Request;

const createMockRes = () => {
	const res: Partial<Response> = {};
	res.status = jest.fn().mockReturnValue(res);
	res.json = jest.fn().mockReturnValue(res);
	res.send = jest.fn().mockReturnValue(res);
	return res as Response;
};

const mockNext: NextFunction = jest.fn();

const walkerBody = () => ({
	recaptchaToken: 'token',
	type: 'walker' as const,
	firstName: 'María',
	lastName: 'García',
	nickname: 'Mari',
	birthDate: '1990-05-15',
	maritalStatus: 'S' as const,
	street: 'Calle Principal',
	houseNumber: '123',
	postalCode: '06600',
	neighborhood: 'Condesa',
	city: 'Ciudad de México',
	state: 'CDMX',
	country: 'MX',
	cellPhone: '5551234567',
	email: 'round-five@example.com',
	occupation: 'Ingeniera',
	snores: false,
	hasMedication: false,
	hasDietaryRestrictions: false,
	sacraments: ['baptism' as const],
	emergencyContact1Name: 'Juan García',
	emergencyContact1Relation: 'Padre',
	emergencyContact1CellPhone: '5559876543',
	medicationDetails: 'lo que la propia persona declara',
	retreatId: RETREAT_ID,
	acceptedPrivacyNotice: true,
});

// Columns no public form fills. Names only; the values are irrelevant.
const STAFF_ONLY = {
	isCancelled: true,
	attendanceConfirmation: 'confirmed',
	isScholarship: true,
	scholarshipAmount: 1,
	paysAtHouse: true,
	specialCase: true,
	specialCaseCategory: 'other',
	specialCaseNotes: 'staff note',
	id_on_retreat: 1,
	tableId: NEXT_ID,
	family_friend_color: '#FF0000',
	notes: 'staff note',
	requestsSingleRoom: true,
	palancasCoordinator: 'someone',
	palancasRequested: true,
	palancasReceived: 'x',
	palancasReceivedCount: 3,
	palancasNotes: 'staff note',
	acceptedPrivacyNoticeAt: '2026-01-01T00:00:00.000Z',
	sensitiveDataConsentAt: '2026-01-01T00:00:00.000Z',
	// specs/mcp-server, A8: only the participant form may set the refusal.
	aiAssistantOptOut: true,
} as const;

const stored = (call: unknown[][]): Record<string, unknown> => call[0][0] as Record<string, unknown>;

describe('public registration only accepts the fields of the public form (round 5)', () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockValidateParticipant.mockResolvedValue({ valid: true, warnings: [] });
		mockValidateCoupleParticipants.mockResolvedValue({ valid: true, warnings: [] });
		mockCreateParticipant.mockResolvedValue({
			id: 'new-id',
			firstName: 'María',
			lastName: 'García',
			type: 'walker',
			retreatId: RETREAT_ID,
			id_on_retreat: 7,
		});
		mockCreateCoupleParticipants.mockResolvedValue({
			husband: { id: 'h', firstName: 'A', lastName: 'B', type: 'walker', retreatId: RETREAT_ID },
			wife: { id: 'w', firstName: 'C', lastName: 'D', type: 'walker', retreatId: RETREAT_ID },
		});
	});

	it('drops every staff-only column before the record is created', async () => {
		const res = createMockRes();
		await createParticipant(createMockReq({ ...walkerBody(), ...STAFF_ONLY }), res, mockNext);

		expect(res.status).toHaveBeenCalledWith(201);
		const data = stored(mockCreateParticipant.mock.calls);
		for (const key of Object.keys(STAFF_ONLY)) {
			expect(data).not.toHaveProperty(key);
		}
	});

	it('keeps what the person filled in, health data included', async () => {
		const res = createMockRes();
		await createParticipant(createMockReq({ ...walkerBody(), ...STAFF_ONLY }), res, mockNext);

		const data = stored(mockCreateParticipant.mock.calls);
		expect(data).toMatchObject({
			type: 'walker',
			firstName: 'María',
			lastName: 'García',
			cellPhone: '5551234567',
			email: 'round-five@example.com',
			medicationDetails: 'lo que la propia persona declara',
			emergencyContact1Name: 'Juan García',
			acceptedPrivacyNotice: true,
			retreatId: RETREAT_ID,
		});
	});

	it('does not let a dry run carry staff-only columns either', async () => {
		const res = createMockRes();
		await createParticipant(
			createMockReq({ ...walkerBody(), ...STAFF_ONLY, dryRun: true }),
			res,
			mockNext,
		);

		expect(res.status).toHaveBeenCalledWith(200);
		const data = stored(mockValidateParticipant.mock.calls);
		expect(data).not.toHaveProperty('isScholarship');
		expect(data).not.toHaveProperty('isCancelled');
		expect(data).toHaveProperty('medicationDetails');
	});

	it('strips the same columns from each spouse of a couple registration', async () => {
		const spouse = {
			...walkerBody(),
			type: undefined,
			retreatId: undefined,
			acceptedPrivacyNotice: undefined,
			...STAFF_ONLY,
		};
		const res = createMockRes();
		await createCoupleParticipant(
			createMockReq({
				retreatId: RETREAT_ID,
				type: 'walker',
				acceptedPrivacyNotice: true,
				husband: { ...spouse, gender: 'M', email: 'husband@example.com' },
				wife: { ...spouse, gender: 'F', email: 'wife@example.com' },
			}),
			res,
			mockNext,
		);

		expect(res.status).toHaveBeenCalledWith(201);
		const data = stored(mockCreateCoupleParticipants.mock.calls);
		for (const slot of ['husband', 'wife'] as const) {
			for (const key of Object.keys(STAFF_ONLY)) {
				expect(data[slot]).not.toHaveProperty(key);
			}
			expect(data[slot]).toMatchObject({
				firstName: 'María',
				medicationDetails: 'lo que la propia persona declara',
				email: `${slot}@example.com`,
			});
		}
		expect(data).toMatchObject({ retreatId: RETREAT_ID, type: 'walker' });
	});
});
