import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { LessThan } from 'typeorm';
import { AppDataSource } from '../data-source';
import { Participant } from '../entities/participant.entity';
import { ParticipantEmailProof } from '../entities/participantEmailProof.entity';
import { EmailService } from './emailService';

const CODE_TTL_MS = 15 * 60 * 1000;
const TICKET_TTL_MS = 60 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

/** The registration cannot go on until the person confirms the email. */
export class EmailProofRequiredError extends Error {
	readonly code = 'EMAIL_PROOF_REQUIRED';
	constructor(readonly emails: string[]) {
		super('Para inscribirte sobre un registro que ya existe, confirma tu correo.');
	}
}

/** The person's input or the mailing is at fault, not the server. */
export class EmailProofError extends Error {
	constructor(
		message: string,
		readonly code: string,
		readonly statusCode: number = 400,
	) {
		super(message);
	}
}

export const normalizeProofEmail = (value: unknown): string =>
	typeof value === 'string' ? value.trim().toLowerCase() : '';

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

// Resolved per call: a repository captured at import time carries a query
// builder without the entity metadata once the test harness swaps the source.
const proofs = () => AppDataSource.getRepository(ParticipantEmailProof);

/** The record the public registration would reuse and overwrite for this email. */
async function findRecordOwner(email: string): Promise<Participant | null> {
	if (!email) return null;
	return AppDataSource.getRepository(Participant)
		.createQueryBuilder('participant')
		.where('LOWER(participant.email) = :email', { email })
		.orderBy('participant.registrationDate', 'DESC')
		.getOne();
}

async function sweepExpired(): Promise<void> {
	await proofs().delete({ expiresAt: LessThan(new Date()) });
}

function escapeHtml(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function mailCode(email: string, code: string, firstName: string): Promise<void> {
	const subject = 'Confirma tu correo — Retiros Emaús';
	const html = `
		<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
			<h2 style="color:#1c1917;margin-bottom:8px;">Hola ${escapeHtml(firstName)}</h2>
			<p style="color:#57534e;margin:0 0 16px;">Alguien escribió este correo para inscribirse en un retiro. Si fuiste tú, escribe este código donde te lo pide el sistema:</p>
			<p style="font-size:34px;font-weight:700;letter-spacing:8px;color:#1c1917;margin:8px 0 16px;">${code}</p>
			<p style="color:#57534e;margin:0 0 16px;">El código vence en 15 minutos.</p>
			<p style="color:#a8292e;font-size:14px;margin:8px 0 0;">Si no fuiste tú, ignora este correo: nadie puede cambiar tus datos sin este código.</p>
		</div>
	`.trim();
	const text = `Hola ${firstName}:\n\nAlguien escribió este correo para inscribirse en un retiro. Si fuiste tú, escribe este código donde te lo pide el sistema: ${code}\n\nEl código vence en 15 minutos. Si no fuiste tú, ignora este correo: nadie puede cambiar tus datos sin este código.`;
	await new EmailService().sendEmail({ to: email, subject, html, text });
}

/**
 * Mails a one-time code to the address, unless the email has no record yet (a
 * first registration has nothing to protect and needs no proof). Asking again
 * replaces the previous code: only the newest one can be verified.
 */
export async function requestEmailProofCode(
	rawEmail: string,
): Promise<{ required: boolean; expiresInSeconds: number }> {
	const email = normalizeProofEmail(rawEmail);
	await sweepExpired();
	const owner = await findRecordOwner(email);
	if (!owner) {
		return { required: false, expiresInSeconds: 0 };
	}

	await proofs().delete({ email, kind: 'code' });
	const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
	await proofs().save(
		proofs().create({
			id: uuidv4(),
			email,
			kind: 'code',
			tokenHash: sha256(code),
			attempts: 0,
			expiresAt: new Date(Date.now() + CODE_TTL_MS),
		}),
	);
	try {
		await mailCode(email, code, owner.firstName);
	} catch (error) {
		// Nothing was delivered: the person cannot confirm, so the code is not
		// left behind as if a mail were on its way.
		await proofs().delete({ email, kind: 'code' });
		throw new EmailProofError(
			'No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.',
			'EMAIL_PROOF_SEND_FAILED',
			503,
		);
	}
	return { required: true, expiresInSeconds: CODE_TTL_MS / 1000 };
}

/**
 * Checks the code and, if it is the current one, exchanges it for a ticket
 * bound to the email. A wrong, expired or over-used code answers the same
 * thing each time, except for telling that a new one is needed.
 */
export async function verifyEmailProofCode(
	rawEmail: string,
	rawCode: unknown,
): Promise<{ ticket: string; expiresInSeconds: number }> {
	const email = normalizeProofEmail(rawEmail);
	const code = typeof rawCode === 'string' ? rawCode.trim() : '';
	if (!/^\d{6}$/.test(code)) {
		throw new EmailProofError('El código no es válido.', 'EMAIL_PROOF_CODE_INVALID');
	}
	const row = await proofs().findOne({ where: { email, kind: 'code' } });
	if (!row) {
		throw new EmailProofError('El código no es válido.', 'EMAIL_PROOF_CODE_INVALID');
	}
	if (row.expiresAt.getTime() <= Date.now() || row.attempts >= MAX_CODE_ATTEMPTS) {
		await proofs().delete({ id: row.id });
		throw new EmailProofError(
			'El código venció. Pide uno nuevo.',
			'EMAIL_PROOF_CODE_EXPIRED',
		);
	}

	const given = Buffer.from(row.tokenHash);
	const expected = Buffer.from(sha256(code));
	if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
		row.attempts += 1;
		await proofs().save(row);
		throw new EmailProofError('El código no es válido.', 'EMAIL_PROOF_CODE_INVALID');
	}

	await proofs().delete({ id: row.id });
	const ticket = crypto.randomBytes(32).toString('hex');
	await proofs().save(
		proofs().create({
			id: uuidv4(),
			email,
			kind: 'ticket',
			tokenHash: sha256(ticket),
			attempts: 0,
			expiresAt: new Date(Date.now() + TICKET_TTL_MS),
		}),
	);
	return { ticket, expiresInSeconds: TICKET_TTL_MS / 1000 };
}

export async function hasValidEmailProofTicket(rawEmail: string, ticket: unknown): Promise<boolean> {
	const email = normalizeProofEmail(rawEmail);
	if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) return false;
	const row = await proofs().findOne({
		where: { email, kind: 'ticket', tokenHash: sha256(ticket) },
	});
	return Boolean(row && row.expiresAt.getTime() > Date.now());
}

export function emailProofRequiredResponse(error: EmailProofRequiredError) {
	return {
		message: error.message,
		error: error.code,
		emails: error.emails,
	};
}

/**
 * Throws unless the caller may register over the record that carries the email:
 * a valid ticket, or a session whose own verified address is this very email.
 * An email with no record needs nothing — there is nobody's data to protect.
 */
export async function assertEmailProof(
	rawEmail: string,
	ticket: unknown,
	self?: { authenticated: boolean; email?: string | null; emailVerified?: boolean },
): Promise<void> {
	const email = normalizeProofEmail(rawEmail);
	if (!email) return;
	if (self?.authenticated && self.emailVerified && normalizeProofEmail(self.email) === email) {
		return;
	}
	if (!(await findRecordOwner(email))) return;
	if (await hasValidEmailProofTicket(email, ticket)) return;
	throw new EmailProofRequiredError([email]);
}

/** For the dry run: which of these emails would need proof before a real submit. */
export async function emailsNeedingProof(
	emails: string[],
	tickets: { [slot: string]: unknown } | undefined,
	slots: readonly string[],
	self?: { authenticated: boolean; email?: string | null; emailVerified?: boolean },
): Promise<string[]> {
	// Each address once: spouses may share one.
	const needed = new Set<string>();
	for (const [index, rawEmail] of emails.entries()) {
		try {
			await assertEmailProof(rawEmail, tickets?.[slots[index]], self);
		} catch (error) {
			if (!(error instanceof EmailProofRequiredError)) throw error;
			for (const email of error.emails) needed.add(email);
		}
	}
	return [...needed];
}
