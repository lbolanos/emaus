/**
 * Regression for the frozen-locale lists: before the fix, every translated
 * list in PrivacyPolicyView (informationItems, useItems, sensitiveItems,
 * retentionItems, rightsItems) was a plain array built once with t() at setup
 * time — switching the locale left the page half in the old language. The
 * lists are computeds now, so they must re-render when the locale changes.
 *
 * The global vue-i18n mock in setup.ts creates a NEW locale ref per useI18n()
 * call and t: key => key, which cannot express reactivity — hence the
 * file-level re-mock with one shared, settable locale.
 */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import PrivacyPolicyView from '../PrivacyPolicyView.vue';
import es from '../../locales/es.json';
import en from '../../locales/en.json';

/**
 * A6 (specs/mcp-server): el aviso de privacidad y la pantalla de consentimiento
 * dicen con todas las letras que los datos de participantes pasan por Claude.
 * Desde que el MCP puede encenderse en producción, que alguno de los cuatro
 * sitios deje de decirlo es un incumplimiento silencioso: aquí se exige en los
 * dos idiomas.
 */
const textAt = (messages: any, path: string) =>
	path.split('.').reduce((value: any, key) => value?.[key], messages) as string;

describe('A6: el paso de datos por Claude se dice donde debe', () => {
	const PLACES = {
		noticeThirdParty: 'privacy.thirdParties.aiAssistants',
		noticeUse: 'privacy.use.items.claude',
		walkerConsent: 'walkerRegistration.fields.acceptedPrivacyNotice',
		serverConsent: 'serverRegistration.fields.acceptedPrivacyNotice',
		tokenWarning: 'mcpAccess.create.warning',
	};

	it.each([
		['es', es],
		['en', en],
	])('aviso, consentimientos y aviso del token nombran a Claude en %s', (_name, messages) => {
		for (const [place, path] of Object.entries(PLACES)) {
			const text = textAt(messages, path);
			expect(text, place).toBeTypeOf('string');
			expect(text.toLowerCase(), place).toContain('claude');
		}
	});

	it.each([
		['es', es, /salud/i, /emergencia/i, /anthropic/i],
		['en', en, /health/i, /emergency/i, /anthropic/i],
	])('lo que nunca sale está dicho en %s', (_name, messages, health, emergency, provider) => {
		for (const place of ['noticeThirdParty', 'tokenWarning']) {
			const text = textAt(messages, PLACES[place]);
			expect(text, place).toMatch(health);
			expect(text, place).toMatch(emergency);
		}
		expect(textAt(messages, PLACES.noticeThirdParty)).toMatch(provider);
	});

	it('la vista lista a Anthropic entre los terceros y el uso por Claude', async () => {
		const wrapper = await mountView();
		expect(wrapper.text()).toContain('es::privacy.thirdParties.aiAssistants');
		expect(wrapper.text()).toContain('es::privacy.use.items.claude');
	});
});

/**
 * A7-A10 (specs/mcp-server): lo que siguió de las cinco preguntas de A6. El
 * tercero va con razón social y país, la transferencia dice cómo negarse, el
 * aviso dice cómo comunica sus cambios (LFPDPPP art. 15, fr. VI) y el token
 * nace de una regla de uso aceptada.
 */
describe('A7-A10: tercero nombrado, forma de negarse, cambios al aviso y regla de uso', () => {
	// Raw source as it sits in the JSON: a bare `@` is a linked message in vue-i18n and
	// breaks the production render (2026-12-18), so the literal is written `{'@'}`.
	// localeMessagesCompile.test.ts checks that every string compiles.
	const PRIVACY_EMAIL = "leonardo.bolanos{'@'}gmail.com";
	const PLACES = {
		noticeThirdParty: 'privacy.thirdParties.aiAssistants',
		walkerConsent: 'walkerRegistration.fields.acceptedPrivacyNotice',
		serverConsent: 'serverRegistration.fields.acceptedPrivacyNotice',
	};

	it.each([
		['es', es, /Estados Unidos/],
		['en', en, /United States/],
	])('el tercero lleva razón social y país en %s', (_name, messages, country) => {
		const notice = textAt(messages, PLACES.noticeThirdParty);
		expect(notice).toMatch(/Anthropic PBC/);
		expect(notice).toMatch(country);
	});

	// El aviso se abrió a ChatGPT el 2026-12-16: el segundo proveedor va igual de nombrado.
	it.each([
		['es', es],
		['en', en],
	])('el aviso nombra también a OpenAI en %s', (_name, messages) => {
		const notice = textAt(messages, PLACES.noticeThirdParty);
		expect(notice).toMatch(/OpenAI OpCo, LLC/);
		expect(notice).toMatch(/ChatGPT/);
	});

	it.each([
		['es', es, /negarte/i, /correo de contacto/],
		['en', en, /refuse/i, /contact email/],
	])('el aviso dice cómo negarse a la transferencia en %s', (_name, messages, refuse, contact) => {
		const notice = textAt(messages, PLACES.noticeThirdParty);
		expect(notice).toMatch(refuse);
		expect(notice).toMatch(contact);
	});

	it.each([
		['es', es, /asistentes? no se (use|usen) con mis datos/],
		['en', en, /assistants? not to be used with my data/],
	])('la casilla del registro nombra el correo para pedirlo en %s', (_name, messages, phrase) => {
		for (const place of ['walkerConsent', 'serverConsent']) {
			const consent = textAt(messages, PLACES[place]);
			expect(consent, place).toContain(PRIVACY_EMAIL);
			expect(consent, place).toMatch(phrase);
		}
	});

	it.each([
		['es', es],
		['en', en],
	])('el aviso dice cómo se entera la gente de sus cambios en %s', (_name, messages) => {
		expect(textAt(messages, 'privacy.changes.title')).toBeTypeOf('string');
		expect(textAt(messages, 'privacy.changes.content')).toMatch(/correo|email/);
	});

	it('la vista trae la cláusula de cambios', async () => {
		const wrapper = await mountView();
		expect(wrapper.text()).toContain('es::privacy.changes.title');
		expect(wrapper.text()).toContain('es::privacy.changes.content');
	});

	it.each([
		['es', es],
		['en', en],
	])('la regla de uso tiene cuatro puntos y su casilla en %s', (_name, messages) => {
		const rule = [1, 2, 3, 4].map((n) => textAt(messages, `mcpAccess.create.rule${n}`));
		for (const point of rule) expect(point).toBeTypeOf('string');
		// No account that trains on the data, and no other provider behind Claude Code.
		expect(rule[0]).toMatch(/gratuito|Free/);
		expect(rule[0]).toMatch(/Business/);
		expect(rule[1]).toMatch(/proveedor|provider/);
		expect(textAt(messages, 'mcpAccess.create.acceptRule')).toBeTypeOf('string');
	});
});

vi.mock('vue-i18n', async () => {
	const { ref } = await import('vue');
	const locale = ref('es');
	return {
		useI18n: () => ({ t: (key: string) => `${locale.value}::${key}`, locale }),
		// Test-side handles into the mock's shared state.
		__setLocale: (value: string) => {
			locale.value = value;
		},
		__t: (key: string) => `${locale.value}::${key}`,
	};
});

const mountView = async () => {
	const i18n = (await import('vue-i18n')) as any;
	const wrapper = mount(PrivacyPolicyView, {
		global: {
			stubs: { 'router-link': true },
			mocks: { $t: (key: string) => i18n.__t(key) },
		},
	});
	await nextTick();
	return wrapper;
};

describe('PrivacyPolicyView — locale reactivity', () => {
	it('renders the retention list under the active locale', async () => {
		const wrapper = await mountView();

		expect(wrapper.text()).toContain('es::privacy.retention.items.health');
	});

	it('re-renders the translated lists when the locale switches', async () => {
		const wrapper = await mountView();
		expect(wrapper.text()).toContain('es::privacy.retention.items.health');

		const i18n = (await import('vue-i18n')) as any;
		i18n.__setLocale('en');
		await nextTick();

		// Before the fix the list items kept the locale they were built with.
		expect(wrapper.text()).toContain('en::privacy.retention.items.health');
		expect(wrapper.text()).not.toContain('es::privacy.retention.items.health');
	});
});
