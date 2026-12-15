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
		noticeThirdParty: 'privacy.thirdParties.anthropic',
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
		expect(wrapper.text()).toContain('es::privacy.thirdParties.anthropic');
		expect(wrapper.text()).toContain('es::privacy.use.items.claude');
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
