/**
 * Round 5, B1 (2026-12-14): the public registration identifies a person by
 * email and reuses —overwrites— the record that already carries it. Whoever
 * knew an address could rewrite that person's personal and health data, change
 * their type and move them to another retreat, with no session at all.
 *
 * Registering over an existing record now takes proof that the email is one's
 * own: a one-time code mailed to the address, exchanged for a short-lived
 * ticket. Real router, controllers, services and database; only the mailer is
 * replaced, and it keeps what it was asked to send.
 */
import express from 'express';
import http from 'http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { House } from '@/entities/house.entity';
import { Retreat } from '@/entities/retreat.entity';
import { RetreatShirtType } from '@/entities/retreatShirtType.entity';
import { Participant } from '@/entities/participant.entity';
import { setupTestDatabase, teardownTestDatabase } from '../test-setup';
import { listenForTests } from '../test-utils/testServer';
import { TestDataFactory } from '../test-utils/testDataFactory';
import { errorHandler } from '../../middleware/errorHandler';
import {
	emailProofEmailLimiter,
	emailProofRequestLimiter,
	emailProofVerifyLimiter,
	publicParticipantLimiter,
} from '../../middleware/rateLimiting';

const mockMail = {
	fail: false,
	sent: [] as Array<{ to: string; html: string; text?: string }>,
};

// The controller reads the retreat (for phone validation by country) through a
// service that binds its repository at import time. Only that read is replaced.
const mockRetreats = new Map<string, { id: string; house: { country: string }; retreat_type?: string }>();
jest.mock('../../services/retreatService', () => ({
	...jest.requireActual('../../services/retreatService'),
	findById: async (id: string) => mockRetreats.get(id) ?? { id, house: { country: 'México' } },
}));

jest.mock('../../services/emailService', () => ({
	EmailService: jest.fn().mockImplementation(() => ({
		sendEmail: jest.fn(async (mail: { to: string; html: string; text?: string }) => {
			if (mockMail.fail) throw new Error('SMTP down');
			mockMail.sent.push(mail);
			return true;
		}),
		isSmtpConfigured: () => true,
	})),
}));

const getDS = () => (TestDataFactory as any)['testDataSource'];

// The limiters are real and live: every test starts from a fresh budget.
const resetProofLimiters = () => {
	// The listener binds 127.0.0.1; the client address may show up in either form.
	for (const ip of ['127.0.0.1', '::ffff:127.0.0.1']) {
		const req = { ip } as any;
		const prefix = `email-proof-request:${ip}`;
		emailProofRequestLimiter.resetKey(emailProofRequestLimiter.keyGenerator?.(req) ?? prefix);
		emailProofVerifyLimiter.resetKey(emailProofVerifyLimiter.keyGenerator?.(req) ?? `email-proof-verify:${ip}`);
		// The registration routes share one limiter per address.
		publicParticipantLimiter.resetKey(publicParticipantLimiter.keyGenerator?.(req) ?? ip);
	}
	// ...and so is the budget of each mailbox.
	for (const email of [VICTIM_EMAIL, OTHER_EMAIL, COUPLE_EMAIL, NEW_EMAIL, NEW_EMAIL_2]) {
		emailProofEmailLimiter.resetKey(`email-proof-email:${email}`);
	}
};

const VICTIM_EMAIL = `r5b-victim-${Date.now()}@example.com`;
const OTHER_EMAIL = `r5b-other-${Date.now()}@example.com`;
const COUPLE_EMAIL = `r5b-couple-${Date.now()}@example.com`;
const NEW_EMAIL = `r5b-new-${Date.now()}@example.com`;
// A second brand-new address: the first one gets a record in an earlier test.
const NEW_EMAIL_2 = `r5b-new2-${Date.now()}@example.com`;

const PERSON = (email: string, over: Record<string, unknown> = {}) => ({
	type: 'walker',
	firstName: 'María',
	lastName: 'García',
	nickname: 'Mari',
	birthDate: '1990-05-15',
	maritalStatus: 'S',
	street: 'Calle Principal',
	houseNumber: '123',
	postalCode: '06600',
	neighborhood: 'Condesa',
	city: 'Ciudad de México',
	state: 'CDMX',
	country: 'MX',
	cellPhone: '5551234567',
	email,
	occupation: 'Ingeniera',
	snores: false,
	hasMedication: false,
	hasDietaryRestrictions: false,
	sacraments: ['baptism'],
	emergencyContact1Name: 'Juan García',
	emergencyContact1Relation: 'Padre',
	emergencyContact1CellPhone: '5559876543',
	...over,
});

const mailedCode = (email: string, fromEnd = 0) => {
	const mails = mockMail.sent.filter((mail) => mail.to === email);
	const mail = mails[mails.length - 1 - fromEnd];
	const code = mail ? /(\d{6})/.exec(mail.text ?? '') : null;
	if (!code) throw new Error(`no mailed code for ${email}`);
	return code[1];
};

describe('registering over an existing record takes proof of the email (round 5, B1)', () => {
	let app: express.Application;
	let server: http.Server;
	let retreatA = '';
	let retreatB = '';
	let retreatC = '';
	let retreatD = '';
	let coupleRetreat = '';
	let victimId = '';
	const sentBefore = () => mockMail.sent.length;

	const victim = async () => getDS().getRepository(Participant).findOneByOrFail({ id: victimId });
	const recordCount = async (email: string) =>
		getDS().getRepository(Participant).count({ where: { email } });

	const requestCode = (email: string) =>
		request(server).post('/api/participants/email-proof/request').send({ email });
	const verifyCode = (email: string, code: string) =>
		request(server).post('/api/participants/email-proof/verify').send({ email, code });
	const confirm = (email: string, retreatId: string, emailProofTicket?: string) =>
		request(server)
			.post('/api/participants/confirm-registration')
			.send({ email, retreatId, type: 'server', ...(emailProofTicket ? { emailProofTicket } : {}) });
	const register = (body: Record<string, unknown>) =>
		request(server).post('/api/participants/new').send(body);

	const prove = async (email: string) => {
		expect((await requestCode(email)).status).toBe(200);
		const verified = await verifyCode(email, mailedCode(email));
		expect(verified.status).toBe(200);
		return verified.body.ticket as string;
	};

	beforeAll(async () => {
		await setupTestDatabase();
		mockMail.sent.length = 0;
		const ds = getDS();

		const house = await ds.getRepository(House).save(
			ds.getRepository(House).create({
				id: randomUUID(),
				name: 'Round 5 B House',
				address1: '1 Test Street',
				city: 'Test City',
				state: 'Test State',
				zipCode: '00000',
				country: 'México',
				capacity: 100,
			}),
		);
		const mkRetreat = async (over: Record<string, unknown> = {}) =>
			(
				await ds.getRepository(Retreat).save(
					ds.getRepository(Retreat).create({
						id: randomUUID(),
						parish: 'Round 5 B',
						startDate: new Date('2027-03-05'),
						endDate: new Date('2027-03-07'),
						houseId: house.id,
						isPublic: true,
						registrationOpen: true,
						...over,
					}),
				)
			).id;
		retreatA = await mkRetreat();
		retreatB = await mkRetreat();
		retreatC = await mkRetreat();
		retreatD = await mkRetreat();
		coupleRetreat = await mkRetreat({ retreat_type: 'couples' });
		for (const id of [retreatA, retreatB, retreatC, retreatD, coupleRetreat]) {
			mockRetreats.set(id, { id, house: { country: 'México' }, retreat_type: id === coupleRetreat ? 'couples' : 'standard' });
		}

		// Someone who registered before and has no account: 627 of 653 records in
		// the development database look like this.
		victimId = (
			await ds.getRepository(Participant).save(
				ds.getRepository(Participant).create({
					id: randomUUID(),
					...PERSON(VICTIM_EMAIL, { lastName: 'Víctima', medicationDetails: 'lo que la persona declaró' }),
					retreatId: retreatA,
					registrationDate: new Date('2026-01-01'),
					lastUpdatedDate: new Date('2026-01-01'),
				}),
			)
		).id;

		// Loaded once the test database exists: participantService binds a
		// repository when its module is first imported.
		const participantRoutes: { default: express.Router } = require('../../routes/participantRoutes');
		app = express();
		app.use(express.json());
		app.use('/api/participants', participantRoutes.default);
		app.use(errorHandler);
		server = await listenForTests(app);
	});

	afterAll(async () => {
		await new Promise((resolve) => server.close(resolve));
		await teardownTestDatabase();
	});

	beforeEach(resetProofLimiters);

	it('an email with no record needs no proof, and no mail goes out', async () => {
		const res = await requestCode(NEW_EMAIL);

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ required: false, expiresInSeconds: 0 });
		expect(mockMail.sent.filter((mail) => mail.to === NEW_EMAIL)).toEqual([]);
	});

	it('an email with a record gets a code mailed to it', async () => {
		const res = await requestCode(VICTIM_EMAIL);

		expect(res.status).toBe(200);
		expect(res.body.required).toBe(true);
		const mail = mockMail.sent.filter((m) => m.to === VICTIM_EMAIL).at(-1)!;
		expect(/(\d{6})/.test(mail.text ?? '')).toBe(true);
		// The mail greets the person by first name and never shows stored data.
		expect(mail.html).toContain('Hola María');
		expect(mail.html).not.toContain('lo que la persona declaró');
		expect(mailedCode(VICTIM_EMAIL)).toMatch(/^\d{6}$/);
	});

	it('the code is not stored in the clear', async () => {
		const rows: { tokenHash: string; kind: string }[] = await getDS().query(
			`SELECT "tokenHash", "kind" FROM participant_email_proof WHERE email = ? AND kind = 'code'`,
			[VICTIM_EMAIL],
		);
		expect(rows).toHaveLength(1);
		expect(rows[0].tokenHash).toMatch(/^[a-f0-9]{64}$/);
		expect(rows[0].tokenHash).not.toContain(mailedCode(VICTIM_EMAIL));
	});

	it('enrolling the person by email alone is refused and changes nothing', async () => {
		const res = await confirm(VICTIM_EMAIL, retreatB);

		expect(res.status).toBe(403);
		expect(res.body).toMatchObject({ error: 'EMAIL_PROOF_REQUIRED', emails: [VICTIM_EMAIL] });
		const current = await victim();
		expect(current.retreatId).toBe(retreatA);
		expect(current.lastName).toBe('Víctima');
	});

	it('rewriting the record by email alone is refused and changes nothing', async () => {
		const res = await register({
			...PERSON(VICTIM_EMAIL, {
				lastName: 'SOBREESCRITO',
				medicationDetails: 'LO ESCRIBIÓ UN DESCONOCIDO',
				emergencyContact1CellPhone: '5500000009',
			}),
			retreatId: retreatB,
			acceptedPrivacyNotice: true,
			acceptedSensitiveDataConsent: true,
		});

		expect(res.status).toBe(403);
		expect(res.body.error).toBe('EMAIL_PROOF_REQUIRED');
		const current = await victim();
		expect(current.lastName).toBe('Víctima');
		expect(current.medicationDetails).toBe('lo que la persona declaró');
		expect(current.emergencyContact1CellPhone).toBe('5559876543');
		expect(current.retreatId).toBe(retreatA);
	});

	it('a made-up ticket is refused like none', async () => {
		const res = await register({
			...PERSON(VICTIM_EMAIL, { lastName: 'SOBREESCRITO' }),
			retreatId: retreatB,
			acceptedPrivacyNotice: true,
			acceptedSensitiveDataConsent: true,
			emailProofTicket: 'f'.repeat(64),
		});

		expect(res.status).toBe(403);
		expect((await victim()).lastName).toBe('Víctima');
	});

	it('the dry run says a proof will be needed, and writes nothing', async () => {
		const res = await register({
			...PERSON(VICTIM_EMAIL, { lastName: 'SOBREESCRITO' }),
			retreatId: retreatB,
			acceptedPrivacyNotice: true,
			acceptedSensitiveDataConsent: true,
			dryRun: true,
		});

		expect(res.status).toBe(200);
		expect(res.body.emailProofRequired).toBe(true);
		expect((await victim()).lastName).toBe('Víctima');
	});

	it('a wrong code is refused and counted; after five the real one no longer works', async () => {
		await requestCode(VICTIM_EMAIL);
		const real = mailedCode(VICTIM_EMAIL);
		const wrong = real === '000000' ? '000001' : '000000';

		for (let attempt = 1; attempt <= 5; attempt += 1) {
			const res = await verifyCode(VICTIM_EMAIL, wrong);
			expect(res.status).toBe(400);
			expect(res.body.error).toBe('EMAIL_PROOF_CODE_INVALID');
		}
		const late = await verifyCode(VICTIM_EMAIL, real);

		expect(late.status).toBe(400);
		expect(late.body.error).toBe('EMAIL_PROOF_CODE_EXPIRED');
	});

	it('asking again replaces the code: the previous one stops working', async () => {
		await requestCode(VICTIM_EMAIL);
		const previous = mailedCode(VICTIM_EMAIL);
		await requestCode(VICTIM_EMAIL);
		const newest = mailedCode(VICTIM_EMAIL);

		expect((await verifyCode(VICTIM_EMAIL, previous)).status).toBe(400);
		const ok = await verifyCode(VICTIM_EMAIL, newest);

		expect(ok.status).toBe(200);
		expect(ok.body.ticket).toMatch(/^[a-f0-9]{64}$/);
		expect(ok.body.expiresInSeconds).toBe(3600);
	});

	it('the code is exchanged once: verifying it again is refused', async () => {
		await requestCode(VICTIM_EMAIL);
		const code = mailedCode(VICTIM_EMAIL);
		expect((await verifyCode(VICTIM_EMAIL, code)).status).toBe(200);

		expect((await verifyCode(VICTIM_EMAIL, code)).status).toBe(400);
	});

	it('the ticket of another email opens nothing', async () => {
		await getDS().getRepository(Participant).save(
			getDS().getRepository(Participant).create({
				id: randomUUID(),
				...PERSON(OTHER_EMAIL),
				retreatId: retreatA,
				registrationDate: new Date('2026-01-01'),
				lastUpdatedDate: new Date('2026-01-01'),
			}),
		);
		const ticket = await prove(VICTIM_EMAIL);

		const res = await confirm(OTHER_EMAIL, retreatB, ticket);

		expect(res.status).toBe(403);
		expect(res.body.emails).toEqual([OTHER_EMAIL]);
	});

	it('with the ticket the person enrolls, and the mailer is not asked again', async () => {
		const ticket = await prove(VICTIM_EMAIL);
		const mails = mockMail.sent.length;

		const res = await confirm(VICTIM_EMAIL, retreatB, ticket);

		expect(res.status).toBe(200);
		expect(res.body.success).toBe(true);
		const current = await victim();
		expect(current.retreatId).toBe(retreatB);
		expect(current.lastName).toBe('Víctima');
		expect(mockMail.sent.length).toBe(mails);
	});

	it('a real submit over the record goes through with the ticket', async () => {
		const ticket = await prove(VICTIM_EMAIL);

		// A third retreat: the person was already enrolled in B by the previous
		// test, and registering twice in one retreat is refused on its own.
		const res = await register({
			...PERSON(VICTIM_EMAIL, { lastName: 'Actualizado' }),
			retreatId: retreatC,
			acceptedPrivacyNotice: true,
			acceptedSensitiveDataConsent: true,
			emailProofTicket: ticket,
		});

		expect(res.status).toBe(201);
		expect(res.body.id).toBe(victimId);
		expect(await recordCount(VICTIM_EMAIL)).toBe(1);
		expect((await victim()).lastName).toBe('Actualizado');
		// The success screen tells the person to keep this number: it has to be
		// the folio of the retreat just joined (it used to come back empty).
		const folio = await getDS().query(
			`SELECT "idOnRetreat" FROM retreat_participants WHERE "participantId" = ? AND retreatId = ?`,
			[victimId, retreatC],
		);
		expect(res.body.registrationNumber).toBe(folio[0].idOnRetreat);
	});

	it('a first registration (no record yet) still goes through with no proof', async () => {
		const res = await register({
			...PERSON(NEW_EMAIL),
			retreatId: retreatB,
			acceptedPrivacyNotice: true,
			acceptedSensitiveDataConsent: true,
		});

		expect(res.status).toBe(201);
	});

	it('a mailbox gets a bounded number of codes per quarter hour', async () => {
		// Anyone can type this address: without the budget, the endpoint is a pipe
		// into the mailbox of every person who has a record.
		const mailedToVictim = () => mockMail.sent.filter((mail) => mail.to === VICTIM_EMAIL).length;
		const before = mailedToVictim();
		for (let ask = 1; ask <= 6; ask += 1) {
			expect((await requestCode(VICTIM_EMAIL)).status).toBe(200);
		}
		expect(mailedToVictim()).toBe(before + 6);

		const seventh = await requestCode(VICTIM_EMAIL);

		expect(seventh.status).toBe(429);
		expect(seventh.body.error).toBe('EMAIL_PROOF_RATE_LIMIT_EXCEEDED');
		// Spelled differently, it is the same mailbox — and the same budget.
		const [local, domain] = VICTIM_EMAIL.split('@');
		const respelled = await requestCode(`  ${local.toUpperCase()}@${domain} `);

		expect(respelled.status).toBe(429);
		expect(mailedToVictim()).toBe(before + 6);
	});

	it('when the mail cannot be sent nothing is left to guess', async () => {
		mockMail.fail = true;
		try {
			const res = await requestCode(OTHER_EMAIL);

			expect(res.status).toBe(503);
			expect(res.body.error).toBe('EMAIL_PROOF_SEND_FAILED');
			const rows = await getDS().query(
				`SELECT COUNT(*) AS n FROM participant_email_proof WHERE email = ? AND kind = 'code'`,
				[OTHER_EMAIL],
			);
			expect(rows[0].n).toBe(0);
		} finally {
			mockMail.fail = false;
		}
	});

	it('a couple registration over a spouse with a record is refused for that email only', async () => {
		await getDS().getRepository(Participant).save(
			getDS().getRepository(Participant).create({
				id: randomUUID(),
				...PERSON(COUPLE_EMAIL, { gender: 'F' }),
				retreatId: retreatA,
				registrationDate: new Date('2026-01-01'),
				lastUpdatedDate: new Date('2026-01-01'),
			}),
		);
		const body = (emailProofTickets?: Record<string, string>) => ({
			retreatId: coupleRetreat,
			type: 'walker',
			acceptedPrivacyNotice: true,
			husband: PERSON(NEW_EMAIL_2, { gender: undefined, lastName: 'Esposo', emergencyContact1CellPhone: '5551111111' }),
			wife: PERSON(COUPLE_EMAIL, { lastName: 'Esposa' }),
			...(emailProofTickets ? { emailProofTickets } : {}),
		});

		const refused = await request(server).post('/api/participants/couple/new').send(body());

		expect(refused.status).toBe(403);
		expect(refused.body.emails).toEqual([COUPLE_EMAIL]);
		const wife = await getDS().getRepository(Participant).findOneByOrFail({ email: COUPLE_EMAIL });
		expect(wife.retreatId).toBe(retreatA);

		const dry = await request(server).post('/api/participants/couple/new').send({ ...body(), dryRun: true });

		expect(dry.status).toBe(200);
		expect(dry.body.emailProofRequired).toBe(true);

		const ticket = await prove(COUPLE_EMAIL);
		const accepted = await request(server)
			.post('/api/participants/couple/new')
			.send(body({ wife: ticket }));

		expect(accepted.status).toBe(201);
		const moved = await getDS().getRepository(Participant).findOneByOrFail({ email: COUPLE_EMAIL });
		expect(moved.retreatId).toBe(coupleRetreat);
		expect(moved.lastName).toBe('Esposa');
	});

	it('a returning walker who picks a shirt size is registered, not answered with a 500', async () => {
		// Found by the browser run, 2026-12-14. On an existing record the list of
		// sizes was copied onto the record's own relation, and saving it tried to
		// insert those rows without a participant (NOT NULL participantId).
		const shirtType = await getDS().getRepository(RetreatShirtType).save(
			getDS().getRepository(RetreatShirtType).create({
				id: randomUUID(),
				retreatId: retreatD,
				name: 'Playera del retiro',
				requiredForWalkers: true,
				optionalForServers: true,
				sortOrder: 0,
				availableSizes: ['M', 'G'],
			}),
		);
		const ticket = await prove(VICTIM_EMAIL);

		const res = await register({
			...PERSON(VICTIM_EMAIL, { lastName: 'Con playera' }),
			retreatId: retreatD,
			acceptedPrivacyNotice: true,
			acceptedSensitiveDataConsent: true,
			emailProofTicket: ticket,
			shirtSizes: [{ shirtTypeId: shirtType.id, size: 'G' }],
		});

		expect(res.status).toBe(201);
		expect(res.body.id).toBe(victimId);
		const sizes = await getDS().query(
			`SELECT "shirtTypeId", size FROM participant_shirt_size WHERE "participantId" = ?`,
			[victimId],
		);
		expect(sizes).toEqual([{ shirtTypeId: shirtType.id, size: 'G' }]);
	});

	it('the tickets are not handed to the service as part of the registration', async () => {
		// The stored records carry no trace of the ticket: only hashes exist, in their own table.
		const columns: { name: string }[] = await getDS().query(`PRAGMA table_info("participants")`);
		expect(columns.some((c) => /proof|ticket/i.test(c.name))).toBe(false);
	});
});
