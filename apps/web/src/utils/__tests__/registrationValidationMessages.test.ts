import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import es from '@/locales/es.json'
import en from '@/locales/en.json'
import { localizeRegistrationIssue } from '../registrationValidationMessages'

const lookup = (messages: any) => (key: string) =>
	key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), messages) ?? `MISSING:${key}`

const tEs = lookup(es)

// Same shapes as the step schemas in ParticipantRegistrationView.vue.
const schema = z
	.object({
		firstName: z.string().min(1, 'First Name is required'),
		birthDate: z.string().min(1, 'Birth Date is required'),
		maritalStatus: z.enum(['S', 'C', 'D', 'V', 'O']),
		email: z.string().email('Invalid email address').min(1, 'Email is required'),
		sacraments: z.array(z.string()).min(1, 'At least one sacrament must be selected'),
		acceptedPrivacyNotice: z.literal(true, {
			error: 'Debes aceptar el aviso de privacidad',
		}),
		cellPhone: z.string().optional(),
	})
	.refine((data) => data.cellPhone, {
		message: 'At least one phone number (Cell, Work, or Home) is required.',
		path: ['phoneNumbers'],
	})

const messagesFor = (data: Record<string, unknown>) => {
	const result = schema.safeParse(data)
	if (result.success) throw new Error('expected a failure')
	return Object.fromEntries(result.error.issues.map((e) => [e.path.join('.'), localizeRegistrationIssue(e, tEs, data)]))
}

describe('localizeRegistrationIssue', () => {
	it('turns the untouched step 1 from the WhatsApp report into Spanish', () => {
		// The form starts birthDate as a Date: zod said "Expected string, received date".
		const messages = messagesFor({ firstName: '', birthDate: new Date(), email: '', sacraments: [] })
		expect(messages).toMatchObject({
			firstName: 'Este campo es obligatorio.',
			birthDate: 'Este campo es obligatorio.',
			maritalStatus: 'Este campo es obligatorio.',
			email: 'Este campo es obligatorio.',
			sacraments: 'Elige al menos una opción.',
			acceptedPrivacyNotice: 'Debes aceptar el aviso de privacidad',
		})
		for (const message of Object.values(messages)) expect(message).not.toMatch(/required|Expected|Invalid/)
	})

	it('translates the English refine messages', () => {
		const messages = messagesFor({
			firstName: 'A', birthDate: '1980-01-01', maritalStatus: 'S', email: 'a@b.co', sacraments: ['none'],
			acceptedPrivacyNotice: true,
		})
		expect(messages.phoneNumbers).toBe('Escribe al menos un teléfono (celular, casa o trabajo).')
	})

	it('tells an untouched list (nothing or null) from a value that is not on it', () => {
		expect(messagesFor({ maritalStatus: null }).maritalStatus).toBe('Este campo es obligatorio.')
		expect(messagesFor({ maritalStatus: 'X' }).maritalStatus).toBe('Elige una opción.')
	})

	it('names the problem when the value is there but wrong, and keeps Spanish schema messages', () => {
		const messages = messagesFor({ maritalStatus: 'X', email: 'no-es-correo' })
		expect(messages.maritalStatus).toBe('Elige una opción.')
		expect(messages.email).toBe('Escribe un correo electrónico válido.')
		expect(messages.acceptedPrivacyNotice).toBe('Debes aceptar el aviso de privacidad')
	})

	it.each([
		['es', es],
		['en', en],
	])('every key it uses exists in %s.json', (_locale, messages) => {
		const used: string[] = []
		const record = (key: string) => (used.push(key), lookup(messages)(key))
		const data = { birthDate: new Date(), email: 'x', sacraments: [], maritalStatus: 'X' }
		const result = schema.safeParse(data)
		if (!result.success) result.error.issues.forEach((e) => localizeRegistrationIssue(e, record, data))
		for (const name of ['medicationDetails', 'medicationSchedule', 'dietaryDetails', 'phoneRequired'])
			used.push(`serverRegistration.validation.${name}`)
		for (const key of used) expect(lookup(messages)(key), key).not.toMatch(/^MISSING:/)
	})
})
