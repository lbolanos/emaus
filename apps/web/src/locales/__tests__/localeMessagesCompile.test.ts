import { afterEach, describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'
import es from '../es.json'
import en from '../en.json'

/**
 * Every locale string must compile with the vue-i18n message compiler.
 *
 * In dev a string that fails to compile only logs "Message compilation error" and
 * falls back to the raw text, so nothing looks wrong. The production bundle throws
 * instead, and the component that calls `t()` renders empty. That is what happened
 * on 2026-12-16: the consent text gained an email address with a bare `@` (a linked
 * message in vue-i18n syntax), and step 1 of every public registration form showed
 * up with no fields until the next deploy. Write a literal `@` as `{'@'}`.
 */

// Resolve the compiler through vue-i18n itself: it is not a dependency of the app,
// and this way the test parses with the same version the app ships.
const requireFromVueI18n = createRequire(require.resolve('vue-i18n'))
const requireFromCoreBase = createRequire(requireFromVueI18n.resolve('@intlify/core-base'))
const { baseCompile } = requireFromCoreBase('@intlify/message-compiler') as {
	baseCompile: (source: string, options: { onError: (error: Error) => void }) => unknown
}

function collectStrings(node: unknown, path: string, out: Array<[string, string]>) {
	if (typeof node === 'string') out.push([path, node])
	else if (Array.isArray(node)) node.forEach((v, i) => collectStrings(v, `${path}[${i}]`, out))
	else if (node && typeof node === 'object')
		for (const [k, v] of Object.entries(node)) collectStrings(v, path ? `${path}.${k}` : k, out)
}

function compileErrors(messages: unknown): string[] {
	const strings: Array<[string, string]> = []
	collectStrings(messages, '', strings)
	const failures: string[] = []
	for (const [key, source] of strings) {
		baseCompile(source, {
			onError: (error) => failures.push(`${key}: ${error.message} — ${source.slice(0, 80)}`),
		})
	}
	return failures
}

describe('locale messages compile with vue-i18n', () => {
	it.each([
		['es', es],
		['en', en],
	])('%s.json has no message that fails to compile', (_locale, messages) => {
		expect(compileErrors(messages)).toEqual([])
	})

	it('flags a bare @ (guard against a vacuous pass)', () => {
		expect(compileErrors({ k: 'escribe a alguien@example.com' }).length).toBeGreaterThan(0)
		expect(compileErrors({ k: "escribe a alguien{'@'}example.com" })).toEqual([])
	})
})

/**
 * The site is served with a Content-Security-Policy without 'unsafe-eval'
 * (nginx.conf). vue-i18n 9 compiled each message with `new Function` unless the
 * build said otherwise, and under that policy every translated view came up blank.
 */
describe("vue-i18n needs no 'unsafe-eval'", () => {
	afterEach(() => vi.unstubAllGlobals())

	it('renders messages with code generation forbidden, as the browser does', async () => {
		const { createI18n } = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
		const forbidden = vi.fn(() => {
			throw new EvalError('blocked by the Content-Security-Policy')
		})
		vi.stubGlobal('Function', forbidden)
		vi.stubGlobal('eval', forbidden)
		const { t } = createI18n({
			legacy: false,
			locale: 'es',
			messages: { es: { plain: 'Hola', named: 'Hola, {name}', plural: 'nadie | uno | {n} personas' } },
		}).global

		expect([t('plain'), t('named', { name: 'Ana' }), t('plural', 3)]).toEqual([
			'Hola',
			'Hola, Ana',
			'3 personas',
		])
		expect(forbidden).not.toHaveBeenCalled()
	})
})
