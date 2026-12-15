import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ParticipantRegistrationView from '../ParticipantRegistrationView.vue';
import { confirmExistingRegistration } from '@/services/api';
import { emailsNeedingProof } from '@/services/apiError';

// Round 5, B1: el registro público identifica a la persona por el correo y, si
// ese correo ya tiene ficha, la reutiliza y la sobrescribe. El API ya no la
// aplica sin prueba de que el correo es propio: responde 403
// `EMAIL_PROOF_REQUIRED` y nada cambia. Esta vista tiene que pedir el código
// enviado a ese correo y reenviar lo mismo con el comprobante — y si la persona
// vuelve atrás, no anunciar lo que no pasó.

const toastMock = vi.fn();
const confirmMock = vi.mocked(confirmExistingRegistration);
const createParticipantMock = vi.fn();

vi.mock('@repo/ui', () => ({
	Card: { template: '<div><slot /></div>' },
	CardContent: { template: '<div><slot /></div>' },
	CardDescription: { template: '<p><slot /></p>' },
	CardHeader: { template: '<div><slot /></div>' },
	CardTitle: { template: '<h3><slot /></h3>' },
	Button: { props: ['disabled'], template: '<button :disabled="disabled"><slot /></button>' },
	Input: {
		props: ['modelValue', 'type'],
		template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
		emits: ['update:modelValue'],
	},
	Label: { template: '<label><slot /></label>' },
	Checkbox: { template: '<input type="checkbox" />' },
	Dialog: { template: '<div><slot /></div>' },
	DialogContent: { template: '<div><slot /></div>' },
	DialogDescription: { template: '<p><slot /></p>' },
	DialogFooter: { template: '<div><slot /></div>' },
	DialogHeader: { template: '<div><slot /></div>' },
	DialogTitle: { template: '<h2><slot /></h2>' },
	DialogTrigger: { template: '<div><slot /></div>' },
	DropdownMenu: { template: '<div><slot /></div>' },
	DropdownMenuContent: { template: '<div><slot /></div>' },
	DropdownMenuItem: { template: '<div><slot /></div>' },
	DropdownMenuTrigger: { template: '<div><slot /></div>' },
	Select: { template: '<div><slot /></div>' },
	SelectContent: { template: '<div><slot /></div>' },
	SelectItem: { template: '<div><slot /></div>' },
	SelectTrigger: { template: '<div><slot /></div>' },
	SelectValue: { template: '<div><slot /></div>' },
	useToast: () => ({ toast: toastMock }),
}));

vi.mock('@/services/api', () => ({
	checkParticipantExists: vi.fn(),
	confirmExistingRegistration: vi.fn(),
}));
vi.mock('@/services/clientErrorReport', () => ({ reportClientError: vi.fn() }));
vi.mock('@/i18n', () => ({ storeLocale: vi.fn(), default: {} }));
vi.mock('@/config/runtimeConfig', () => ({ getApiUrl: () => 'http://localhost:3001' }));
// La ruta manda el modo prueba (`?test=true`): cada caso la fija.
const mockRoute = { query: {} as Record<string, string> };
// El traductor devuelve la clave y, entre barras, lo que interpoló.
vi.mock('vue-i18n', () => ({
	useI18n: () => ({
		t: (key: string, params?: Record<string, unknown>) => (params ? `${key}|${JSON.stringify(params)}` : key),
		locale: { value: 'es' },
	}),
}));
vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn() }),
	useRoute: () => ({
		path: '/mocked-path',
		name: 'mocked-route',
		params: {},
		query: mockRoute.query,
		hash: '',
		fullPath: '/mocked-path',
		matched: [],
		meta: {},
	}),
}));
vi.mock('@/services/recaptcha', () => ({
	getRecaptchaToken: vi.fn().mockResolvedValue('mock-token'),
	RECAPTCHA_ACTIONS: { PARTICIPANT_REGISTER: 'register', PARTICIPANT_EMAIL_CHECK: 'check' },
}));
vi.mock('country-state-city/lib/country', () => ({
	default: { getAllCountries: vi.fn().mockReturnValue([{ name: 'Mexico', isoCode: 'MX' }]) },
}));
vi.mock('country-state-city/lib/state', () => ({
	default: { getStatesOfCountry: vi.fn().mockReturnValue([]) },
}));
vi.mock('@/stores/participantStore', () => ({
	useParticipantStore: () => ({ createParticipant: createParticipantMock }),
}));
// El diálogo del código tiene su propia prueba; aquí basta con saber a qué
// correo se abrió y responderle como lo haría la persona.
vi.mock('@/components/registration/EmailProofDialog.vue', () => ({
	default: {
		name: 'EmailProofDialog',
		props: ['email'],
		emits: ['verified', 'cancel'],
		template: '<div class="email-proof" :data-email="email" />',
	},
}));

vi.mock('@/components/registration/Step1PersonalInfo.vue', () => ({ default: { template: '<div />', props: ['modelValue', 'errors'] } }));
vi.mock('@/components/registration/Step2AddressInfo.vue', () => ({ default: { template: '<div />', props: ['modelValue', 'errors'] } }));
vi.mock('@/components/registration/Step3ServiceInfo.vue', () => ({ default: { template: '<div />', props: ['modelValue', 'errors'] } }));
vi.mock('@/components/registration/Step4EmergencyContact.vue', () => ({ default: { template: '<div />', props: ['modelValue', 'errors', 'type'] } }));
vi.mock('@/components/registration/Step5OtherInfo.vue', () => ({ default: { template: '<div />', props: ['modelValue', 'errors'] } }));
vi.mock('@/components/registration/Step5ServerInfo.vue', () => ({ default: { template: '<div />', props: ['modelValue', 'errors'] } }));
vi.mock('@/components/AngelitoAvailabilityEditor.vue', () => ({ default: { template: '<div />' } }));

const RETREAT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const EMAIL = 'ana@example.com';
const TICKET = 'a'.repeat(64);

const VALID_SERVER = {
	firstName: 'Ana',
	lastName: 'López',
	nickname: 'Ani',
	birthDate: '1990-01-01',
	maritalStatus: 'S',
	email: EMAIL,
	occupation: 'Ingeniera',
	cellPhone: '5512345678',
	acceptedPrivacyNotice: true,
	street: 'Insurgentes',
	houseNumber: '123',
	postalCode: '03100',
	neighborhood: 'Del Valle',
	city: 'CDMX',
	state: 'CDMX',
	country: 'México',
	snores: false,
	hasMedication: false,
	hasDietaryRestrictions: false,
	sacraments: ['baptism'],
};

/** Un error de axios con respuesta del servidor. */
const responseError = (status: number, data: unknown) =>
	Object.assign(new Error(`Request failed with status code ${status}`), {
		isAxiosError: true,
		response: { status, data },
	});

/** Lo que responde el API cuando el correo ya tiene ficha y no llegó el comprobante. */
const proofRequired = (...emails: string[]) =>
	responseError(403, {
		message: 'Para inscribirte sobre un registro que ya existe, confirma tu correo.',
		error: 'EMAIL_PROOF_REQUIRED',
		emails,
	});

const mountView = async () => {
	global.fetch = vi.fn().mockResolvedValue({
		ok: true,
		json: () =>
			Promise.resolve({ id: RETREAT_ID, isPublic: true, country: 'México', shirtTypes: [] }),
	}) as any;
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(ParticipantRegistrationView, {
		props: { retreatId: RETREAT_ID, type: 'server' },
		global: { plugins: [pinia], mocks: { $t: (k: string, params?: Record<string, unknown>) => (params ? `${k}|${JSON.stringify(params)}` : k) } },
	});
	await flushPromises();
	return wrapper;
};

/** Abre el diálogo y deja pasar lo que hace la vista al abrirlo. */
const openDialog = async (vm: any) => {
	vm.isDialogOpen = true;
	await flushPromises();
};

/** Estado en el que deja la pantalla una búsqueda por correo con ficha encontrada. */
const mountAtConfirmScreen = async () => {
	const wrapper = await mountView();
	const vm = wrapper.vm as any;
	await openDialog(vm);
	// Ya con el diálogo abierto: al abrirse, la vista limpia la búsqueda.
	vm.emailLookup = EMAIL;
	vm.existingParticipantName = 'Ana López';
	await flushPromises();
	return { wrapper, vm };
};

/** El formulario completo, detenido en el resumen con el botón de enviar. */
const mountAtSummary = async (email = EMAIL) => {
	const wrapper = await mountView();
	const vm = wrapper.vm as any;
	await openDialog(vm);
	Object.assign(vm.formData, VALID_SERVER, { email });
	vm.currentStep = 6;
	await flushPromises();
	return { wrapper, vm };
};

const proofDialog = (wrapper: any) => wrapper.findComponent({ name: 'EmailProofDialog' });
const dialogEmail = (wrapper: any) => proofDialog(wrapper).props('email');
const answerProof = async (wrapper: any, event: 'verified' | 'cancel', payload?: string) => {
	proofDialog(wrapper).vm.$emit(event, ...(payload === undefined ? [] : [payload]));
	await flushPromises();
};

describe('Registro sobre una ficha existente — confirmar el correo (ronda 5, B1)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('confirmar identidad («Sí, soy yo, regístrame»)', () => {
		it('pide el código mandado a ese correo y reenvía la confirmación con el comprobante', async () => {
			confirmMock
				.mockRejectedValueOnce(proofRequired(EMAIL))
				.mockResolvedValueOnce({ success: true, firstName: 'Ana', lastName: 'López', registrationNumber: 12 });
			const { wrapper, vm } = await mountAtConfirmScreen();

			const pending = vm.handleConfirmIdentity();
			await flushPromises();

			// Mientras espera el código, el diálogo está abierto para ese correo y
			// la pantalla no dice nada sobre el registro.
			expect(proofDialog(wrapper).exists()).toBe(true);
			expect(dialogEmail(wrapper)).toBe(EMAIL);
			expect(vm.successScreen).toBeNull();
			expect(vm.isConfirming).toBe(true);

			await answerProof(wrapper, 'verified', TICKET);
			await pending;
			await flushPromises();

			expect(confirmMock).toHaveBeenCalledTimes(2);
			expect(vi.mocked(confirmExistingRegistration).mock.calls[1].at(-1)).toBe(TICKET);
			expect(vm.successScreen).toMatchObject({ mode: 'success', folio: 12 });
			expect(vm.isConfirming).toBe(false);
			// El diálogo se cierra con la respuesta.
			expect(proofDialog(wrapper).exists()).toBe(false);
			expect(toastMock).not.toHaveBeenCalled();
		});

		it('si la persona vuelve atrás, no se reenvía nada ni se anuncia registro', async () => {
			confirmMock.mockRejectedValueOnce(proofRequired(EMAIL));
			const { wrapper, vm } = await mountAtConfirmScreen();

			const pending = vm.handleConfirmIdentity();
			await flushPromises();
			await answerProof(wrapper, 'cancel');
			await pending;
			await flushPromises();

			expect(confirmMock).toHaveBeenCalledTimes(1);
			expect(vm.successScreen).toBeNull();
			expect(vm.isConfirming).toBe(false);
			expect(vm.existingParticipantName).toBe('Ana López');
			expect(proofDialog(wrapper).exists()).toBe(false);
			expect(toastMock).not.toHaveBeenCalled();
		});

		it('un 403 que no es el del código se explica como antes, sin abrir el diálogo', async () => {
			confirmMock.mockRejectedValueOnce(responseError(403, { message: 'No tienes acceso a este retiro' }));
			const { wrapper, vm } = await mountAtConfirmScreen();

			await vm.handleConfirmIdentity();
			await flushPromises();

			expect(confirmMock).toHaveBeenCalledTimes(1);
			expect(proofDialog(wrapper).exists()).toBe(false);
			expect(toastMock).toHaveBeenCalledWith(
				expect.objectContaining({ description: 'No tienes acceso a este retiro', variant: 'destructive' }),
			);
		});

		it('tras un «no soy yo» el API rechaza con 409: no hay código que pedir', async () => {
			confirmMock.mockRejectedValueOnce(
				responseError(409, { message: 'Ese correo ya pertenece al registro de otra persona.', code: 'EMAIL_BELONGS_TO_ANOTHER_PARTICIPANT' }),
			);
			const { wrapper, vm } = await mountAtConfirmScreen();
			vm.deniedIdentity = true;

			await vm.handleConfirmIdentity();
			await flushPromises();

			expect(proofDialog(wrapper).exists()).toBe(false);
			expect(vm.successScreen).toBeNull();
		});
	});

	describe('enviar el formulario', () => {
		it('pide el código y reenvía el alta con el comprobante', async () => {
			createParticipantMock
				.mockRejectedValueOnce(proofRequired(EMAIL))
				.mockResolvedValueOnce({ id: 'p1', firstName: 'Ana', lastName: 'López', registrationNumber: 41 });
			const { wrapper, vm } = await mountAtSummary();

			const pending = vm.onSubmit();
			await flushPromises();

			expect(createParticipantMock).toHaveBeenCalledTimes(1);
			// La primera vez viajó sin comprobante: no hay ninguno todavía.
			expect(createParticipantMock.mock.calls[0][0]).not.toHaveProperty('emailProofTicket');
			expect(dialogEmail(wrapper)).toBe(EMAIL);
			expect(vm.successScreen).toBeNull();

			await answerProof(wrapper, 'verified', TICKET);
			await pending;
			await flushPromises();

			expect(createParticipantMock).toHaveBeenCalledTimes(2);
			expect(createParticipantMock.mock.calls[1][0]).toMatchObject({ email: EMAIL, emailProofTicket: TICKET });
			expect(vm.successScreen).toMatchObject({ mode: 'success', folio: 41 });
			// El formulario ya se cerró en éxito: el borrador se limpió.
			expect(vm.isSubmitting).toBe(false);
		});

		it('si la persona vuelve atrás, el formulario queda como estaba', async () => {
			createParticipantMock.mockRejectedValueOnce(proofRequired(EMAIL));
			const { wrapper, vm } = await mountAtSummary();

			const pending = vm.onSubmit();
			await flushPromises();
			await answerProof(wrapper, 'cancel');
			await pending;
			await flushPromises();

			expect(createParticipantMock).toHaveBeenCalledTimes(1);
			expect(vm.successScreen).toBeNull();
			expect(vm.isSubmitting).toBe(false);
			expect(vm.formData.firstName).toBe('Ana');
			expect(vm.currentStep).toBe(6);
			expect(toastMock).not.toHaveBeenCalled();
		});

		it('un correo sin ficha se da de alta a la primera, sin pedir nada', async () => {
			createParticipantMock.mockResolvedValueOnce({ id: 'p1', firstName: 'Ana', lastName: 'López' });
			const { wrapper, vm } = await mountAtSummary('nueva@example.com');

			await vm.onSubmit();
			await flushPromises();

			expect(createParticipantMock).toHaveBeenCalledTimes(1);
			expect(proofDialog(wrapper).exists()).toBe(false);
			expect(vm.successScreen).toMatchObject({ mode: 'success' });
		});

		it('el modo prueba avisa de que se pedirá el código, sin pedirlo', async () => {
			createParticipantMock.mockResolvedValueOnce({ valid: true, warnings: [], emailProofRequired: true });
			mockRoute.query = { test: 'true' };
			try {
				const { wrapper, vm } = await mountAtSummary();
				await vm.onSubmit();
				await flushPromises();

				// Solo se validó; nada se guardó y nada se pidió.
				expect(createParticipantMock).toHaveBeenCalledTimes(1);
				expect(createParticipantMock.mock.calls[0][2]).toBe(true);
				expect(proofDialog(wrapper).exists()).toBe(false);
				expect(vm.successScreen).toBeNull();
				const description = toastMock.mock.calls.at(-1)?.[0].description as string;
				expect(description).toContain('serverRegistration.emailProof.dryRunNotice');
				expect(description).toContain(EMAIL);
			} finally {
				mockRoute.query = {};
			}
		});
	});

	it('`emailsNeedingProof` solo reconoce el 403 del código, con sus correos', () => {
		expect(emailsNeedingProof(proofRequired('a@example.com', 'b@example.com'))).toEqual(['a@example.com', 'b@example.com']);
		expect(emailsNeedingProof(responseError(403, { error: 'EMAIL_PROOF_REQUIRED' }))).toEqual([]);
		expect(emailsNeedingProof(responseError(403, { error: 'FORBIDDEN', emails: ['a@example.com'] }))).toEqual([]);
		expect(emailsNeedingProof(responseError(400, { error: 'EMAIL_PROOF_REQUIRED', emails: ['a@example.com'] }))).toEqual([]);
		expect(emailsNeedingProof(new Error('x'))).toEqual([]);
		expect(emailsNeedingProof(undefined)).toEqual([]);
	});
});
