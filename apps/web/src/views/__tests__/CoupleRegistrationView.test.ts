import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import CoupleRegistrationView from '../CoupleRegistrationView.vue';

const toastMock = vi.fn();
const createCoupleParticipantMock = vi.fn();

vi.mock('@repo/ui', () => ({
	Card: { name: 'Card', template: '<div class="card"><slot /></div>' },
	CardContent: { name: 'CardContent', template: '<div><slot /></div>' },
	CardDescription: { name: 'CardDescription', template: '<p><slot /></p>' },
	CardHeader: { name: 'CardHeader', template: '<div><slot /></div>' },
	CardTitle: { name: 'CardTitle', template: '<h3><slot /></h3>' },
	Button: {
		name: 'Button',
		props: ['disabled', 'variant'],
		// Sin `emits`: el @click del padre cae como listener nativo en el <button>.
		template: '<button :disabled="disabled"><slot /></button>',
	},
	Input: {
		name: 'Input',
		props: ['modelValue', 'type', 'id'],
		template:
			'<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
		emits: ['update:modelValue'],
	},
	Label: { name: 'Label', props: ['for'], template: '<label><slot /></label>' },
	Select: {
		name: 'Select',
		props: ['modelValue'],
		template: '<div class="select"><slot /></div>',
		emits: ['update:modelValue'],
	},
	SelectContent: { name: 'SelectContent', template: '<div><slot /></div>' },
	SelectItem: { name: 'SelectItem', props: ['value'], template: '<div><slot /></div>' },
	SelectTrigger: { name: 'SelectTrigger', template: '<div><slot /></div>' },
	SelectValue: { name: 'SelectValue', props: ['placeholder'], template: '<span />' },
	useToast: () => ({ toast: toastMock }),
}));

vi.mock('@/config/runtimeConfig', () => ({
	getApiUrl: () => 'http://localhost:3001',
}));

vi.mock('@/services/recaptcha', () => ({
	getRecaptchaToken: vi.fn().mockResolvedValue('mock-token'),
	RECAPTCHA_ACTIONS: { PARTICIPANT_REGISTER: 'register' },
}));

vi.mock('@/stores/participantStore', () => ({
	useParticipantStore: () => ({
		createCoupleParticipant: createCoupleParticipantMock,
	}),
}));

// Steps mockeados: emiten el modelo completo para poder llenar cada paso desde el
// test. Factories inline — vi.mock se hoistea y no puede referenciar helpers.
vi.mock('@/components/registration/Step1PersonalInfo.vue', () => ({
	default: {
		name: 'Step1PersonalInfo',
		props: ['modelValue', 'errors'],
		emits: ['update:modelValue'],
		template: '<div class="step1" />',
	},
}));
vi.mock('@/components/registration/Step2AddressInfo.vue', () => ({
	default: {
		name: 'Step2AddressInfo',
		props: ['modelValue', 'errors'],
		emits: ['update:modelValue'],
		template: '<div class="step2" />',
	},
}));
vi.mock('@/components/registration/Step3ServiceInfo.vue', () => ({
	default: {
		name: 'Step3ServiceInfo',
		props: ['modelValue', 'errors', 'type'],
		emits: ['update:modelValue'],
		template: '<div class="step3" />',
	},
}));
vi.mock('@/components/registration/Step4EmergencyContact.vue', () => ({
	default: {
		name: 'Step4EmergencyContact',
		props: ['modelValue', 'errors', 'type'],
		emits: ['update:modelValue'],
		template: '<div class="step4" />',
	},
}));
vi.mock('@/components/registration/Step5ServerInfo.vue', () => ({
	default: {
		name: 'Step5ServerInfo',
		props: [
			'modelValue',
			'errors',
			'shirtTypes',
			'retreatStartDate',
			'retreatEndDate',
			'mealChargesEnabled',
			'allowAngelito',
		],
		emits: ['update:modelValue'],
		template: '<div class="step5server" />',
	},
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

const validSpouse = (overrides: Record<string, unknown> = {}) => ({
	firstName: 'Juan',
	lastName: 'Pérez',
	nickname: 'Juan',
	birthDate: '1980-05-10',
	maritalStatus: 'C',
	parish: '',
	homePhone: '',
	workPhone: '',
	cellPhone: '5512345678',
	email: 'pareja@example.com',
	occupation: 'Ingeniero',
	acceptedPrivacyNotice: true,
	snores: false,
	hasMedication: false,
	medicationDetails: '',
	medicationSchedule: '',
	hasDietaryRestrictions: false,
	dietaryRestrictionsDetails: '',
	hasDisability: false,
	disabilitySupport: '',
	sacraments: ['marriage'],
	tshirtSize: 'M',
	...overrides,
});

const validEmergency = {
	emergencyContact1Name: 'Contacto Uno',
	emergencyContact1Relation: 'Hermano',
	emergencyContact1HomePhone: '',
	emergencyContact1WorkPhone: '',
	emergencyContact1CellPhone: '5587654321',
	emergencyContact1Email: 'c1@example.com',
	emergencyContact2Name: 'Contacto Dos',
	emergencyContact2Relation: 'Amiga',
	emergencyContact2HomePhone: '',
	emergencyContact2WorkPhone: '',
	emergencyContact2CellPhone: '5511223344',
	emergencyContact2Email: 'c2@example.com',
};

const validAddress = {
	street: 'Calle 1',
	houseNumber: '10',
	postalCode: '01000',
	neighborhood: 'Centro',
	city: 'CDMX',
	state: 'CDMX',
	country: 'MX',
};

const mountView = async (type = 'walker') => {
	global.fetch = vi.fn().mockResolvedValue({
		ok: true,
		json: () =>
			Promise.resolve({
				id: 'retreat-1',
				parish: 'San José',
				isPublic: true,
				retreat_type: 'couples',
				isRegistrationClosed: false,
				shirtTypes: [],
			}),
	}) as any;
	const wrapper = mount(CoupleRegistrationView, {
		props: { slug: 'sanjose', type },
		global: {
			mocks: {
				$t: (key: string) => key,
			},
		},
	});
	await flushPromises();
	return wrapper;
};

const emitModel = async (wrapper: any, name: string, data: Record<string, unknown>) => {
	wrapper.findComponent({ name }).vm.$emit('update:modelValue', data);
	await nextTick();
};

const clickNext = async (wrapper: any) => {
	await wrapper.find('[data-testid="couple-next"]').trigger('click');
	await nextTick();
};

describe('CoupleRegistrationView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		setActivePinia(createPinia());
	});

	it('arranca en el paso de datos de él', async () => {
		const wrapper = await mountView();
		expect(wrapper.find('.step1').exists()).toBe(true);
		expect(wrapper.text()).toContain('coupleRegistration.husbandSection');
	});

	it('no avanza con datos vacíos y marca errores', async () => {
		const wrapper = await mountView();
		await clickNext(wrapper);
		expect(toastMock).toHaveBeenCalled();
		expect(wrapper.text()).toContain('coupleRegistration.husbandSection');
	});

	describe('validation messages', () => {
		const V = 'serverRegistration.validation.';
		const errorsOf = (wrapper: any, name: string): Record<string, string> => ({
			...wrapper.findComponent({ name }).props('errors'),
		});

		it('every step explains what is wrong with the texts of the app, never the ones of the schemas', async () => {
			const wrapper = await mountView();

			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step1PersonalInfo')).toMatchObject({
				firstName: V + 'required',
				email: V + 'required',
				// Written for the person by the schema itself: kept as it is.
				acceptedPrivacyNotice: 'Debes aceptar el aviso de privacidad',
			});
			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse({ email: 'no-es-correo' }));
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step1PersonalInfo')).toEqual({ email: V + 'invalidEmail' });
			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse({ cellPhone: '' }));
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step1PersonalInfo')).toEqual({ phoneNumbers: V + 'phoneRequired' });

			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse());
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse({ firstName: '' }));
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step1PersonalInfo')).toEqual({ firstName: V + 'required' });

			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse({ firstName: 'Ana' }));
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step2AddressInfo', { ...validAddress, city: '' });
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step2AddressInfo')).toEqual({ city: V + 'required' });

			await emitModel(wrapper, 'Step2AddressInfo', validAddress);
			await clickNext(wrapper);
			await emitModel(
				wrapper,
				'Step3ServiceInfo',
				validSpouse({
					snores: undefined,
					hasMedication: true,
					hasDietaryRestrictions: true,
					sacraments: [],
				}),
			);
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step3ServiceInfo')).toMatchObject({
				snores: V + 'required',
				sacraments: V + 'selectAtLeastOne',
			});
			await emitModel(
				wrapper,
				'Step3ServiceInfo',
				validSpouse({ hasMedication: true, hasDietaryRestrictions: true }),
			);
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step3ServiceInfo')).toEqual({
				medicationDetails: V + 'medicationDetails',
				medicationSchedule: V + 'medicationSchedule',
				dietaryRestrictionsDetails: V + 'dietaryDetails',
			});

			await emitModel(wrapper, 'Step3ServiceInfo', validSpouse());
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step3ServiceInfo', validSpouse());
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step4EmergencyContact', {
				...validEmergency,
				emergencyContact2Name: '',
			});
			await clickNext(wrapper);
			expect(errorsOf(wrapper, 'Step4EmergencyContact')).toEqual({
				emergencyContact2Name: V + 'required',
			});
		});

		it('the notice says where to look instead of listing field names', async () => {
			const wrapper = await mountView();
			await clickNext(wrapper);
			expect(toastMock).toHaveBeenCalledWith({
				title: 'coupleRegistration.validationError',
				description: 'serverRegistration.toasts.fixStepDescription',
				variant: 'destructive',
			});
		});

		it('a missing shirt size is said under its own select', async () => {
			const wrapper = await mountView();
			const noShirt = { tshirtSize: '' };
			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse(noShirt));
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse(noShirt));
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step2AddressInfo', validAddress);
			await clickNext(wrapper);
			await clickNext(wrapper);
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step4EmergencyContact', validEmergency);
			await clickNext(wrapper);
			expect(wrapper.text()).toContain('coupleRegistration.shirtsTitle');
			expect(wrapper.text()).not.toContain(V + 'selectOption');

			await clickNext(wrapper);
			expect(wrapper.findAll('p.text-red-500').map((p: any) => p.text())).toEqual([
				V + 'selectOption',
				V + 'selectOption',
			]);
		});
	});

	it('al completar los datos de él, avanza y pre-llena email y apellido de ella', async () => {
		const wrapper = await mountView();
		await emitModel(wrapper, 'Step1PersonalInfo', validSpouse());
		await clickNext(wrapper);
		expect(wrapper.text()).toContain('coupleRegistration.wifeSection');
		const wifeStep = wrapper.findComponent({ name: 'Step1PersonalInfo' });
		expect(wifeStep.props('modelValue').email).toBe('pareja@example.com');
		expect(wifeStep.props('modelValue').lastName).toBe('Pérez');
	});

	it('guarda draft en localStorage al capturar datos', async () => {
		const wrapper = await mountView();
		await emitModel(wrapper, 'Step1PersonalInfo', validSpouse());
		await flushPromises();
		const raw = localStorage.getItem('registration-draft:couple:walker:retreat-1');
		expect(raw).toBeTruthy();
		const parsed = JSON.parse(raw!);
		expect(parsed.husband.firstName).toBe('Juan');
		// El consentimiento de privacidad nunca se persiste en el draft.
		expect(parsed.husband.acceptedPrivacyNotice).toBeUndefined();
	});

	it('flujo completo: envía un solo body con ambos cónyuges y datos compartidos', async () => {
		createCoupleParticipantMock.mockResolvedValue({
			husband: { id: 'h1', type: 'walker' },
			wife: { id: 'w1', type: 'walker' },
		});
		const wrapper = await mountView();

		// 1: él (incluye salud y talla para los pasos posteriores)
		await emitModel(wrapper, 'Step1PersonalInfo', validSpouse());
		await clickNext(wrapper);
		// 2: ella
		await emitModel(
			wrapper,
			'Step1PersonalInfo',
			validSpouse({ firstName: 'María', tshirtSize: 'S' }),
		);
		await clickNext(wrapper);
		// 3: dirección compartida
		await emitModel(wrapper, 'Step2AddressInfo', validAddress);
		await clickNext(wrapper);
		// 4 y 5: salud (ya válida en los objetos emitidos)
		await clickNext(wrapper);
		await clickNext(wrapper);
		// 6: emergencia compartida
		await emitModel(wrapper, 'Step4EmergencyContact', validEmergency);
		await clickNext(wrapper);
		// 7: tallas ya capturadas; invitador vacío es válido
		await clickNext(wrapper);
		// 8: resumen → submit
		expect(wrapper.find('[data-testid="couple-submit"]').exists()).toBe(true);
		await wrapper.find('[data-testid="couple-submit"]').trigger('click');
		await flushPromises();

		expect(createCoupleParticipantMock).toHaveBeenCalledTimes(1);
		const [body] = createCoupleParticipantMock.mock.calls[0];
		expect(body.retreatId).toBe('retreat-1');
		expect(body.type).toBe('walker');
		expect(body.acceptedPrivacyNotice).toBe(true);
		expect(body.husband.firstName).toBe('Juan');
		expect(body.wife.firstName).toBe('María');
		// Datos compartidos copiados a ambos cónyuges
		expect(body.husband.street).toBe('Calle 1');
		expect(body.wife.street).toBe('Calle 1');
		expect(body.husband.emergencyContact1Name).toBe('Contacto Uno');
		expect(body.wife.emergencyContact1Name).toBe('Contacto Uno');

		// Pantalla de éxito y draft limpio
		expect(wrapper.find('[data-testid="couple-success"]').exists()).toBe(true);
		expect(localStorage.getItem('registration-draft:couple:walker:retreat-1')).toBeNull();
	});

	it('en retiros de servidores muestra Step5ServerInfo sin angelito', async () => {
		const wrapper = await mountView('server');
		// Avanza hasta el paso "other" emitiendo datos válidos
		await emitModel(wrapper, 'Step1PersonalInfo', validSpouse());
		await clickNext(wrapper);
		await emitModel(wrapper, 'Step1PersonalInfo', validSpouse({ firstName: 'María' }));
		await clickNext(wrapper);
		await emitModel(wrapper, 'Step2AddressInfo', validAddress);
		await clickNext(wrapper);
		await clickNext(wrapper);
		await clickNext(wrapper);
		// Emergencia: opcional para servidores
		await clickNext(wrapper);
		const serverSteps = wrapper.findAllComponents({ name: 'Step5ServerInfo' });
		expect(serverSteps.length).toBe(2);
		expect(serverSteps[0].props('allowAngelito')).toBe(false);
	});

	// Round 5, B1: el registro de pareja identifica a cada cónyuge por el correo
	// y, si ya tiene ficha, la reutiliza y la sobrescribe. El API ya no aplica
	// nada sin prueba de que ese correo es propio: responde 403
	// `EMAIL_PROOF_REQUIRED` con los correos que la necesitan. Esta vista pide un
	// código por correo y reenvía lo mismo con los comprobantes.
	describe('inscribirse sobre una ficha que ya existe', () => {
		/** Un error de axios con respuesta del servidor. */
		const responseError = (status: number, data: unknown) =>
			Object.assign(new Error(`Request failed with status code ${status}`), {
				isAxiosError: true,
				response: { status, data },
			});

		/** Lo que responde el API sin aplicar nada; los correos, como los guarda. */
		const proofRequired = (...emails: string[]) =>
			responseError(403, {
				message: 'Para inscribirte sobre un registro que ya existe, confirma tu correo.',
				error: 'EMAIL_PROOF_REQUIRED',
				emails,
			});

		const HUSBAND_EMAIL = 'juan@example.com';
		const WIFE_EMAIL = 'maria@example.com';
		const registered = {
			husband: { id: 'h1', type: 'walker' },
			wife: { id: 'w1', type: 'walker' },
		};

		const proofDialog = (wrapper: any) => wrapper.findComponent({ name: 'EmailProofDialog' });
		const dialogEmail = (wrapper: any) => proofDialog(wrapper).props('email');
		const sentBodies = () => createCoupleParticipantMock.mock.calls.map(([body]) => body);
		const answerProof = async (wrapper: any, event: 'verified' | 'cancel', ticket?: string) => {
			proofDialog(wrapper).vm.$emit(event, ...(ticket === undefined ? [] : [ticket]));
			await flushPromises();
		};

		/** Llena todos los pasos y deja el formulario en el resumen. */
		const fillToSummary = async (wrapper: any, emails: { husband: string; wife: string }) => {
			await emitModel(wrapper, 'Step1PersonalInfo', validSpouse({ email: emails.husband }));
			await clickNext(wrapper);
			await emitModel(
				wrapper,
				'Step1PersonalInfo',
				validSpouse({ firstName: 'María', tshirtSize: 'S', email: emails.wife }),
			);
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step2AddressInfo', validAddress);
			await clickNext(wrapper);
			await clickNext(wrapper);
			await clickNext(wrapper);
			await emitModel(wrapper, 'Step4EmergencyContact', validEmergency);
			await clickNext(wrapper);
			await clickNext(wrapper);
			expect(wrapper.find('[data-testid="couple-submit"]').exists()).toBe(true);
		};

		/** Envía y deja llegar la negación del API: el primer código está en pantalla. */
		const submitUntilProof = async (emails: { husband: string; wife: string }) => {
			const wrapper = await mountView();
			await fillToSummary(wrapper, emails);
			await wrapper.find('[data-testid="couple-submit"]').trigger('click');
			await flushPromises();
			return wrapper;
		};

		it('pide el código del correo que ya tiene ficha y reenvía con el comprobante en su lugar', async () => {
			createCoupleParticipantMock
				.mockRejectedValueOnce(proofRequired(WIFE_EMAIL))
				.mockResolvedValueOnce(registered);
			const wrapper = await submitUntilProof({ husband: HUSBAND_EMAIL, wife: WIFE_EMAIL });

			// La primera vez viajó sin comprobantes, y nada quedó registrado.
			expect(sentBodies()[0]).not.toHaveProperty('emailProofTickets');
			expect(dialogEmail(wrapper)).toBe(WIFE_EMAIL);
			expect(wrapper.find('[data-testid="couple-success"]').exists()).toBe(false);

			await answerProof(wrapper, 'verified', 'ticket-wife');

			expect(createCoupleParticipantMock).toHaveBeenCalledTimes(2);
			expect(sentBodies()[1].emailProofTickets).toEqual({ wife: 'ticket-wife' });
			expect(wrapper.find('[data-testid="couple-success"]').exists()).toBe(true);
			expect(proofDialog(wrapper).exists()).toBe(false);
		});

		it('si los dos ya tienen ficha, pide un código para cada correo, uno detrás de otro', async () => {
			createCoupleParticipantMock
				.mockRejectedValueOnce(proofRequired(HUSBAND_EMAIL, WIFE_EMAIL))
				.mockResolvedValueOnce(registered);
			const wrapper = await submitUntilProof({ husband: HUSBAND_EMAIL, wife: WIFE_EMAIL });

			expect(dialogEmail(wrapper)).toBe(HUSBAND_EMAIL);
			await answerProof(wrapper, 'verified', 'ticket-husband');

			// El segundo aparece cuando el primero ya se respondió, y todavía no
			// se reenvía nada.
			expect(createCoupleParticipantMock).toHaveBeenCalledTimes(1);
			expect(dialogEmail(wrapper)).toBe(WIFE_EMAIL);
			await answerProof(wrapper, 'verified', 'ticket-wife');

			expect(createCoupleParticipantMock).toHaveBeenCalledTimes(2);
			expect(sentBodies()[1].emailProofTickets).toEqual({
				husband: 'ticket-husband',
				wife: 'ticket-wife',
			});
			expect(wrapper.find('[data-testid="couple-success"]').exists()).toBe(true);
		});

		it('el mismo correo en los dos cónyuges se confirma una sola vez', async () => {
			createCoupleParticipantMock
				.mockRejectedValueOnce(proofRequired(HUSBAND_EMAIL))
				.mockResolvedValueOnce(registered);
			const wrapper = await submitUntilProof({ husband: HUSBAND_EMAIL, wife: `${HUSBAND_EMAIL.toUpperCase()} ` });

			expect(dialogEmail(wrapper)).toBe(HUSBAND_EMAIL);
			await answerProof(wrapper, 'verified', 'ticket-shared');

			expect(sentBodies()[1].emailProofTickets).toEqual({ husband: 'ticket-shared', wife: 'ticket-shared' });
		});

		it('volver atrás en el segundo código no reenvía nada ni anuncia registro', async () => {
			createCoupleParticipantMock.mockRejectedValueOnce(
				proofRequired(HUSBAND_EMAIL, WIFE_EMAIL),
			);
			const wrapper = await submitUntilProof({ husband: HUSBAND_EMAIL, wife: WIFE_EMAIL });

			await answerProof(wrapper, 'verified', 'ticket-husband');
			expect(dialogEmail(wrapper)).toBe(WIFE_EMAIL);
			await answerProof(wrapper, 'cancel');

			expect(createCoupleParticipantMock).toHaveBeenCalledTimes(1);
			expect(wrapper.find('[data-testid="couple-success"]').exists()).toBe(false);
			expect(proofDialog(wrapper).exists()).toBe(false);
			expect(wrapper.find('[data-testid="couple-submit"]').attributes('disabled')).toBeUndefined();
			// El borrador sigue ahí: lo que escribió no se perdió.
			expect(localStorage.getItem('registration-draft:couple:walker:retreat-1')).not.toBeNull();
		});
	});
});
