import type { z } from 'zod'

type Translate = (key: string) => string

/**
 * The registration schemas carry English developer messages ("First Name is
 * required", "Expected string, received date"), and the wizard used to show them
 * as they were, field keys included, to Spanish-speaking walkers. This turns a
 * zod issue into the message the person reads, by kind of problem, so the
 * schemas can stay as they are.
 *
 * Messages a schema already writes for the person (privacy consent, health data,
 * phone format by country) are kept: they reach this as `custom` issues, or as
 * the `invalid_value` of a literal, and are not in `ENGLISH_REFINE_MESSAGES`.
 */
const KEY_PREFIX = 'serverRegistration.validation.'

/** `refine()` messages still written in English, by the key that replaces them. */
const ENGLISH_REFINE_MESSAGES: Record<string, string> = {
	'At least one phone number (Cell, Work, or Home) is required.': 'phoneRequired',
	'Medication details are required if you have medication.': 'medicationDetails',
	'Medication schedule is required if you have medication.': 'medicationSchedule',
	'Dietary restrictions details are required if you have dietary restrictions.': 'dietaryDetails',
}

/** What the person had in the field: an issue does not carry the value it rejected. */
function valueAt(data: unknown, path: readonly PropertyKey[]): unknown {
	return path.reduce<any>((node, part) => node?.[part], data)
}

export function localizeRegistrationIssue(
	issue: z.core.$ZodIssue,
	t: Translate,
	data: unknown,
): string {
	const key = (name: string) => t(KEY_PREFIX + name)

	switch (issue.code) {
		case 'invalid_type':
			// Untouched fields: undefined, null, or the Date the form starts birthDate with.
			return key('required')
		case 'too_small':
			if (issue.origin === 'array') return key('selectAtLeastOne')
			if (issue.origin === 'string') return key('required')
			break
		case 'invalid_format':
			if (issue.format === 'email') return key('invalidEmail')
			break
		case 'invalid_value':
			// Enums only: the privacy consent is a literal and brings its own message.
			if (issue.values.every((value) => typeof value === 'string')) {
				return key(typeof valueAt(data, issue.path) === 'string' ? 'selectOption' : 'required')
			}
			break
		case 'custom': {
			const replacement = ENGLISH_REFINE_MESSAGES[issue.message]
			if (replacement) return key(replacement)
			break
		}
	}
	return issue.message
}
