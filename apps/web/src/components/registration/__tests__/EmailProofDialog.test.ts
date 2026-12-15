import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { readFileSync } from 'fs';
import { join } from 'path';
import EmailProofDialog from '../EmailProofDialog.vue';
import { requestEmailProofCode, verifyEmailProofCode } from '@/services/api';
import { getRecaptchaToken } from '@/services/recaptcha';
import es from '@/locales/es.json';
import en from '@/locales/en.json';

// Round 5, B1: registering over a record that already carries the email takes
// proof that the email is one's own. The dialog asks for the code the API
// mailed and hands back the ticket; it must never hand one back on its own.

vi.mock('@repo/ui', () => ({
	Button: {
		template: '<button :disabled="disabled"><slot /></button>',
		props: ['disabled', 'variant'],
	},
	Input: {
		props: ['modelValue', 'type', 'disabled'],
		template:
			'<input :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
		emits: ['update:modelValue'],
	},
	Label: { template: '<label><slot /></label>' },
	Dialog: { props: ['open'], template: '<div><slot /></div>' },
	DialogContent: { template: '<div><slot /></div>' },
	DialogDescription: { template: '<p><slot /></p>' },
	DialogFooter: { template: '<div><slot /></div>' },
	DialogHeader: { template: '<div><slot /></div>' },
	DialogTitle: { template: '<h2><slot /></h2>' },
	useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('@/services/api', () => ({
	requestEmailProofCode: vi.fn(),
	verifyEmailProofCode: vi.fn(),
}));

vi.mock('@/services/recaptcha', () => ({
	getRecaptchaToken: vi.fn().mockResolvedValue('captcha-token'),
	RECAPTCHA_ACTIONS: {
		PARTICIPANT_EMAIL_PROOF_REQUEST: 'email_proof_request',
		PARTICIPANT_EMAIL_PROOF_VERIFY: 'email_proof_verify',
	},
}));

const EMAIL = 'ana@example.com';

/** Un error de axios con respuesta del servidor. */
const responseError = (status: number, data: unknown) =>
	Object.assign(new Error(`Request failed with status code ${status}`), {
		isAxiosError: true,
		response: { status, data },
	});

const mountDialog = async () => {
	const wrapper = mount(EmailProofDialog, { props: { email: EMAIL } });
	await flushPromises();
	return wrapper;
};

const codeInput = (wrapper: any) => wrapper.find('[data-testid="email-proof-code"]');
const verifyButton = (wrapper: any) => wrapper.find('[data-testid="email-proof-verify"]');
const resendButton = (wrapper: any) => wrapper.findAll('button').at(-2) as any;
const backButton = (wrapper: any) => wrapper.findAll('button').at(-3) as any;
const shownError = (wrapper: any) => wrapper.find('[data-testid="email-proof-error"]').text();

const typeCode = async (wrapper: any, value: string) => {
	await codeInput(wrapper).setValue(value);
};

describe('EmailProofDialog — confirmar el correo con el código enviado', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(requestEmailProofCode).mockResolvedValue({ required: true, expiresInSeconds: 900 });
		vi.mocked(verifyEmailProofCode).mockResolvedValue({ ticket: 'a'.repeat(64), expiresInSeconds: 3600 });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('pide el código para ese correo en cuanto aparece', async () => {
		const wrapper = await mountDialog();

		expect(vi.mocked(getRecaptchaToken)).toHaveBeenCalledWith('email_proof_request');
		expect(vi.mocked(requestEmailProofCode)).toHaveBeenCalledWith(EMAIL, 'captcha-token');
		// Nothing is verified, and nothing confirmed, before the person types it.
		expect(wrapper.emitted('verified')).toBeUndefined();
		expect(verifyButton(wrapper).attributes('disabled')).toBeDefined();
	});

	it('si el correo ya no necesita confirmación, lo dice y no pide nada', async () => {
		vi.mocked(requestEmailProofCode).mockResolvedValue({ required: false, expiresInSeconds: 0 });
		const wrapper = await mountDialog();

		expect(wrapper.emitted('verified')).toEqual([['']]);
		expect(vi.mocked(verifyEmailProofCode)).not.toHaveBeenCalled();
	});

	it('entrega el comprobante del código verificado', async () => {
		const wrapper = await mountDialog();

		await typeCode(wrapper, '123456');
		await wrapper.find('form').trigger('submit');
		await flushPromises();

		expect(vi.mocked(getRecaptchaToken)).toHaveBeenLastCalledWith('email_proof_verify');
		expect(vi.mocked(verifyEmailProofCode)).toHaveBeenCalledWith(EMAIL, '123456', 'captcha-token');
		expect(wrapper.emitted('verified')).toEqual([['a'.repeat(64)]]);
	});

	it('solo deja confirmar con seis dígitos, y ignora lo que no lo sea', async () => {
		const wrapper = await mountDialog();

		expect(verifyButton(wrapper).attributes('disabled')).toBeDefined();
		await typeCode(wrapper, '12345');
		expect(verifyButton(wrapper).attributes('disabled')).toBeDefined();

		// Pasted with spaces, the way mail apps and keyboards often add them.
		await typeCode(wrapper, '1 2 3 4 5 6');
		expect(verifyButton(wrapper).attributes('disabled')).toBeUndefined();

		// A seventh digit is not a code either.
		await typeCode(wrapper, '1234567');
		expect(verifyButton(wrapper).attributes('disabled')).toBeDefined();
	});

	it('lo que se manda son los dígitos, sin lo que venía alrededor', async () => {
		const wrapper = await mountDialog();

		await typeCode(wrapper, ' 123-456 ');
		await wrapper.find('form').trigger('submit');
		await flushPromises();

		expect(vi.mocked(verifyEmailProofCode)).toHaveBeenCalledWith(EMAIL, '123456', 'captcha-token');
	});

	it('un código equivocado se dice, se borra y no entrega nada', async () => {
		vi.mocked(verifyEmailProofCode).mockRejectedValue(
			responseError(400, { message: 'El código no es válido.', error: 'EMAIL_PROOF_CODE_INVALID' }),
		);
		const wrapper = await mountDialog();

		await typeCode(wrapper, '000000');
		await wrapper.find('form').trigger('submit');
		await flushPromises();

		expect(shownError(wrapper)).toBe('serverRegistration.emailProof.errors.invalidCode');
		expect(codeInput(wrapper).element.value).toBe('');
		expect(wrapper.emitted('verified')).toBeUndefined();
		// ...and the person can try again with the next code.
		expect(verifyButton(wrapper).attributes('disabled')).toBeDefined();
	});

	it('un código vencido manda a pedir uno nuevo', async () => {
		vi.mocked(verifyEmailProofCode).mockRejectedValue(
			responseError(400, { message: 'El código venció. Pide uno nuevo.', error: 'EMAIL_PROOF_CODE_EXPIRED' }),
		);
		const wrapper = await mountDialog();

		await typeCode(wrapper, '000000');
		await wrapper.find('form').trigger('submit');
		await flushPromises();

		expect(shownError(wrapper)).toBe('serverRegistration.emailProof.errors.expiredCode');
		expect(wrapper.emitted('verified')).toBeUndefined();
	});

	it.each([
		[503, 'EMAIL_PROOF_SEND_FAILED', 'serverRegistration.emailProof.errors.sendFailed'],
		[429, 'EMAIL_PROOF_RATE_LIMIT_EXCEEDED', 'Demasiadas solicitudes de código. Inténtalo más tarde.'],
	])('cuando el API responde %i no hay código que escribir', async (status, code, expected) => {
		vi.mocked(requestEmailProofCode).mockRejectedValue(
			responseError(status as number, { message: 'Demasiadas solicitudes de código. Inténtalo más tarde.', error: code }),
		);
		const wrapper = await mountDialog();

		expect(shownError(wrapper)).toBe(expected);
		expect(wrapper.emitted('verified')).toBeUndefined();
		// Sin código en camino, pedir otro no espera: el enfriamiento es para los
		// códigos que sí se mandaron.
		expect(resendButton(wrapper).attributes('disabled')).toBeUndefined();
		expect(resendButton(wrapper).text()).toBe('serverRegistration.emailProof.resend');
	});

	it('si el correo no se pudo mandar, se puede pedir de nuevo', async () => {
		vi.mocked(requestEmailProofCode).mockRejectedValueOnce(
			responseError(503, { message: 'x', error: 'EMAIL_PROOF_SEND_FAILED' }),
		);
		const wrapper = await mountDialog();
		expect(shownError(wrapper)).toBe('serverRegistration.emailProof.errors.sendFailed');

		await resendButton(wrapper).trigger('click');
		await flushPromises();

		expect(vi.mocked(requestEmailProofCode)).toHaveBeenCalledTimes(2);
		expect(wrapper.find('[data-testid="email-proof-error"]').exists()).toBe(false);
	});

	it('sin conexión lo dice y no entrega nada', async () => {
		vi.mocked(requestEmailProofCode).mockRejectedValueOnce(
			Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' }),
		);
		const wrapper = await mountDialog();

		expect(shownError(wrapper)).toBe('serverRegistration.errors.connectionLost');
		expect(wrapper.emitted('verified')).toBeUndefined();
	});

	it('«Volver» devuelve a la persona sin confirmar nada', async () => {
		const wrapper = await mountDialog();

		await backButton(wrapper).trigger('click');

		expect(wrapper.emitted('cancel')).toEqual([[]]);
		expect(wrapper.emitted('verified')).toBeUndefined();
	});

	it('reenviar espera un poco: cada código es un correo en ese buzón', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const wrapper = await mountDialog();

		expect(resendButton(wrapper).attributes('disabled')).toBeDefined();
		expect(resendButton(wrapper).text()).toBe('serverRegistration.emailProof.resendIn');

		vi.advanceTimersByTime(31_000);
		await flushPromises();

		expect(resendButton(wrapper).attributes('disabled')).toBeUndefined();
		expect(resendButton(wrapper).text()).toBe('serverRegistration.emailProof.resend');
	});

	it('los textos están en los dos idiomas y no hay texto fuera del catálogo', () => {
		const source = readFileSync(join(__dirname, '..', 'EmailProofDialog.vue'), 'utf-8');
		const template = source.slice(source.indexOf('<template>'));
		const keys = [...new Set([...source.matchAll(/\$?\bt\(\s*'([a-zA-Z0-9_.]+)'/g)].map((m) => m[1]))];

		expect(keys.length).toBeGreaterThan(10);
		for (const messages of [es, en]) {
			const missing = keys.filter((key) => {
				let node: any = messages;
				for (const part of key.split('.')) node = node?.[part];
				return typeof node !== 'string';
			});
			expect(missing, JSON.stringify(missing)).toEqual([]);
		}

		// Nada legible fuera de `t()`: lo único entre etiquetas son espacios.
		const afterTag = template
			.replace(/\{\{[\s\S]*?\}\}/g, '')
			.split('<')
			.map((part) => part.slice(part.indexOf('>') + 1))
			.filter((text) => text.trim() !== '');

		expect(afterTag).toEqual([]);
	});
});
