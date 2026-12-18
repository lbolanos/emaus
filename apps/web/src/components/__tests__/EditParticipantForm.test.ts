/**
 * Tests for EditParticipantForm.vue – shirt-size tab feature.
 *
 * Covers:
 *  - Tab bar rendering (hidden vs shown based on shirtTypes prop)
 *  - Camisetas tab badge count
 *  - Initialization of shirtSizesByType from participant.shirtSizes
 *  - activeTab reset to 'datos' when participant changes
 *  - shirtSizes included in save emit
 *  - null sizes excluded from shirtSizes in save emit
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mount, VueWrapper } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';

// Component under test
import EditParticipantForm from '../EditParticipantForm.vue';
import { _resetConnectivityForTests } from '@/offline/connectivity';

// Mock all lucide-vue-next icons (includes ones not in global setup)
vi.mock('lucide-vue-next', () => ({
	ChevronDown: { name: 'ChevronDown', template: '<svg></svg>' },
	ChevronUp: { name: 'ChevronUp', template: '<svg></svg>' },
	User: { name: 'User', template: '<svg></svg>' },
	Phone: { name: 'Phone', template: '<svg></svg>' },
	Users: { name: 'Users', template: '<svg></svg>' },
	Heart: { name: 'Heart', template: '<svg></svg>' },
	ClipboardList: { name: 'ClipboardList', template: '<svg></svg>' },
	MapPin: { name: 'MapPin', template: '<svg></svg>' },
	Briefcase: { name: 'Briefcase', template: '<svg></svg>' },
	FileText: { name: 'FileText', template: '<svg></svg>' },
	Shield: { name: 'Shield', template: '<svg></svg>' },
	ShieldOff: { name: 'ShieldOff', template: '<svg></svg>' },
	Tag: { name: 'Tag', template: '<svg></svg>' },
	// Others used across the app
	Search: { name: 'Search', template: '<svg></svg>' },
	X: { name: 'X', template: '<svg></svg>' },
	Plus: { name: 'Plus', template: '<svg></svg>' },
	Trash2: { name: 'Trash2', template: '<svg></svg>' },
	Edit: { name: 'Edit', template: '<svg></svg>' },
	Copy: { name: 'Copy', template: '<svg></svg>' },
	Pencil: { name: 'Pencil', template: '<svg></svg>' },
	Loader2: { name: 'Loader2', template: '<svg></svg>' },
	CheckCircle: { name: 'CheckCircle', template: '<svg></svg>' },
	AlertTriangle: { name: 'AlertTriangle', template: '<svg></svg>' },
}));

// Mock @repo/ui (extends global mock with missing components)
vi.mock('@repo/ui', () => ({
	Button: {
		name: 'Button',
		template: '<button @click="$emit(\'click\')"><slot /></button>',
		props: ['variant', 'size', 'disabled'],
		emits: ['click'],
	},
	Input: {
		name: 'Input',
		template: '<input :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
		props: ['modelValue', 'type', 'id', 'placeholder', 'disabled', 'min', 'max', 'step', 'class'],
		emits: ['update:modelValue'],
	},
	Label: { name: 'Label', template: '<label><slot /></label>', props: ['for', 'class'] },
	Select: {
		name: 'Select',
		template: '<div class="select-wrapper"><slot /></div>',
		props: ['modelValue'],
		emits: ['update:modelValue'],
	},
	SelectContent: { name: 'SelectContent', template: '<div class="select-content"><slot /></div>' },
	SelectItem: {
		name: 'SelectItem',
		template: '<div class="select-item" @click="$emit(\'click\')"><slot /></div>',
		props: ['value'],
	},
	SelectTrigger: { name: 'SelectTrigger', template: '<div class="select-trigger"><slot /></div>', props: ['class'] },
	SelectValue: { name: 'SelectValue', template: '<span></span>', props: ['placeholder'] },
	Switch: {
		name: 'Switch',
		template: '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
		props: ['modelValue'],
		emits: ['update:modelValue'],
	},
	Textarea: {
		name: 'Textarea',
		template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea>',
		props: ['modelValue', 'id', 'rows', 'class'],
		emits: ['update:modelValue'],
	},
	Dialog: { name: 'Dialog', template: '<div><slot /></div>', props: ['open'] },
	DialogContent: { name: 'DialogContent', template: '<div><slot /></div>' },
	DialogTitle: { name: 'DialogTitle', template: '<h2><slot /></h2>' },
	DialogDescription: { name: 'DialogDescription', template: '<p><slot /></p>' },
	DialogFooter: { name: 'DialogFooter', template: '<div><slot /></div>' },
	DialogHeader: { name: 'DialogHeader', template: '<div><slot /></div>' },
	Badge: { name: 'Badge', template: '<span><slot /></span>', props: ['variant'] },
	Tooltip: { name: 'Tooltip', template: '<div><slot /></div>' },
	TooltipContent: { name: 'TooltipContent', template: '<div><slot /></div>' },
	TooltipProvider: { name: 'TooltipProvider', template: '<div><slot /></div>' },
	TooltipTrigger: { name: 'TooltipTrigger', template: '<div><slot /></div>' },
	useToast: () => ({ toast: mockToast }),
}));

// Mock API services
vi.mock('@/services/api', () => ({
	getParticipantTags: vi.fn(() => Promise.resolve([])),
	assignTagToParticipant: vi.fn(() => Promise.resolve({})),
	removeTagFromParticipant: vi.fn(() => Promise.resolve({})),
	getPalanqueroOptions: vi.fn(() => Promise.resolve([])),
	santisimoApi: {
		getParticipantAvailability: vi.fn(() => Promise.resolve([])),
		setParticipantAvailability: vi.fn(() => Promise.resolve({})),
	},
}));

// Mock vue-i18n
vi.mock('vue-i18n', () => ({
	useI18n: () => ({
		t: (key: string) => key,
		locale: { value: 'es' },
	}),
}));

// Mock vue-router (for useRoute inside stores)
vi.mock('vue-router', () => ({
	useRoute: () => ({
		path: '/mocked-path',
		name: 'mocked-route',
		params: {},
		query: {},
		hash: '',
		fullPath: '/mocked-path',
		matched: [],
		meta: {},
	}),
	useRouter: () => ({
		push: vi.fn(),
		replace: vi.fn(),
		resolve: vi.fn(() => ({ href: '/mocked' })),
	}),
}));

// Mock child components
vi.mock('../TagSelector.vue', () => ({
	default: { name: 'TagSelector', template: '<div />', props: ['selectedTags', 'retreatId'] },
}));

vi.mock('../AngelitoAvailabilityEditor.vue', () => ({
	default: { name: 'AngelitoAvailabilityEditor', template: '<div />', props: ['participant', 'retreatId'] },
}));

// Stub for the quick phone editor: emits `saved` on click so the wiring test
// can verify the form re-emits the canonical result as `participant-patched`.
vi.mock('../ParticipantQuickPhoneEditor.vue', () => ({
	default: {
		name: 'ParticipantQuickPhoneEditor',
		template:
			'<button class="quick-phone-stub" @click="$emit(\'saved\', { id: participant.id, cellPhone: \'5500000000\', emergencyContact1CellPhone: \'5587654321\', emergencyContact2CellPhone: null })">✏</button>',
		props: ['participant', 'country'],
		emits: ['saved'],
	},
}));

// Permission gate of the email correction button (D2/D7): mutable per test.
// mockToast backs the @repo/ui useToast mock (clipboard feedback).
const { mockHasPermission, mockToast } = vi.hoisted(() => ({
	mockHasPermission: vi.fn<(permission: string) => boolean>(() => false),
	mockToast: vi.fn(),
}));
vi.mock('@/composables/useAuthPermissions', () => ({
	useAuthPermissions: () => ({
		hasPermission: (permission: string) => mockHasPermission(permission),
	}),
}));

// Stub for the email change dialog: exposes `open` so the gate test can check
// the button opens it, and lets tests fire `saved` directly.
vi.mock('../ParticipantEmailChangeDialog.vue', () => ({
	default: {
		name: 'ParticipantEmailChangeDialog',
		template: '<div class="email-change-dialog-stub" />',
		props: ['open', 'participant'],
		emits: ['close', 'saved'],
	},
}));

// --------------------------------------------------------------------------
// Helper data
// --------------------------------------------------------------------------

const MOCK_SHIRT_TYPES = [
	{
		id: 'type-blanca',
		name: 'Blanca',
		color: null,
		requiredForWalkers: false,
		optionalForServers: true,
		sortOrder: 1,
		availableSizes: ['S', 'M', 'L', 'XL'],
	},
	{
		id: 'type-azul',
		name: 'Azul',
		color: null,
		requiredForWalkers: false,
		optionalForServers: true,
		sortOrder: 2,
		availableSizes: ['S', 'M', 'L'],
	},
];

function makeParticipant(overrides: any = {}) {
	return {
		id: 'p-1',
		firstName: 'Ana',
		lastName: 'García',
		type: 'server',
		retreatId: 'retreat-1',
		shirtSizes: [],
		...overrides,
	};
}

function mountForm(props: {
	participant: any;
	shirtTypes?: any[];
	columnsToShow?: string[];
	columnsToEdit?: string[];
	allColumns?: any[];
	mode?: 'default' | 'palancas';
}) {
	const pinia = createPinia();
	setActivePinia(pinia);

	return mount(EditParticipantForm, {
		props: {
			participant: props.participant,
			mode: props.mode,
			shirtTypes: props.shirtTypes ?? [],
			columnsToShow: props.columnsToShow ?? ['firstName', 'lastName'],
			columnsToEdit: props.columnsToEdit ?? ['firstName', 'lastName'],
			allColumns: props.allColumns ?? [
				{ key: 'firstName', label: 'Nombre' },
				{ key: 'lastName', label: 'Apellido' },
			],
		},
		global: {
			plugins: [pinia],
			stubs: {
				teleport: true,
				transition: true,
			},
		},
	});
}

// --------------------------------------------------------------------------
// Tests
// --------------------------------------------------------------------------

describe('EditParticipantForm – shirt size tabs', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('does not render tabs when shirtTypes prop is empty', async () => {
		const wrapper = mountForm({
			participant: makeParticipant(),
			shirtTypes: [],
		});
		await nextTick();

		// Tab bar should not be present when shirtTypes is empty
		const tabButtons = wrapper.findAll('button').filter(
			(btn) => btn.text().trim() === 'Datos' || btn.text().trim().startsWith('Camisetas'),
		);
		expect(tabButtons.length).toBe(0);

		wrapper.unmount();
	});

	it('renders Datos and Camisetas tabs when shirtTypes provided', async () => {
		const wrapper = mountForm({
			participant: makeParticipant(),
			shirtTypes: MOCK_SHIRT_TYPES,
		});
		await nextTick();

		const allButtons = wrapper.findAll('button');
		const datosTab = allButtons.find((btn) => btn.text().trim() === 'Datos');
		const camisetasTab = allButtons.find((btn) => btn.text().trim().startsWith('Camisetas'));

		expect(datosTab).toBeDefined();
		expect(camisetasTab).toBeDefined();

		wrapper.unmount();
	});

	it('shows badge with count of selected shirts on Camisetas tab', async () => {
		const participant = makeParticipant({
			shirtSizes: [
				{ shirtTypeId: 'type-blanca', size: 'M' },
				{ shirtTypeId: 'type-azul', size: 'L' },
			],
		});
		const wrapper = mountForm({
			participant,
			shirtTypes: MOCK_SHIRT_TYPES,
		});
		await nextTick();

		// The component has shirtSizesByType initialized with 2 entries
		expect(wrapper.vm.shirtSizesByType['type-blanca']).toBe('M');
		expect(wrapper.vm.shirtSizesByType['type-azul']).toBe('L');
		expect(wrapper.vm.selectedShirtCount).toBe(2);

		wrapper.unmount();
	});

	it('initializes shirtSizesByType from participant.shirtSizes', async () => {
		const participant = makeParticipant({
			shirtSizes: [
				{ shirtTypeId: 'type-blanca', size: 'M' },
			],
		});
		const wrapper = mountForm({
			participant,
			shirtTypes: MOCK_SHIRT_TYPES,
		});
		await nextTick();

		expect(wrapper.vm.shirtSizesByType['type-blanca']).toBe('M');
		expect(wrapper.vm.shirtSizesByType['type-azul']).toBeUndefined();

		wrapper.unmount();
	});

	it('resets activeTab to datos when participant changes', async () => {
		const participant1 = makeParticipant({ id: 'p-1' });
		const wrapper = mountForm({
			participant: participant1,
			shirtTypes: MOCK_SHIRT_TYPES,
		});
		await nextTick();

		// Switch to camisetas tab
		wrapper.vm.activeTab = 'camisetas';
		await nextTick();
		expect(wrapper.vm.activeTab).toBe('camisetas');

		// Change participant
		const participant2 = makeParticipant({ id: 'p-2', firstName: 'Luis' });
		await wrapper.setProps({ participant: participant2 });
		await nextTick();

		// activeTab should reset to 'datos'
		expect(wrapper.vm.activeTab).toBe('datos');

		wrapper.unmount();
	});

	it('includes shirtSizes in save emit when shirtTypes configured', async () => {
		const participant = makeParticipant({
			shirtSizes: [
				{ shirtTypeId: 'type-blanca', size: 'M' },
			],
		});
		const wrapper = mountForm({
			participant,
			shirtTypes: MOCK_SHIRT_TYPES,
		});
		await nextTick();

		// Click Guardar (the last Button in the form)
		const saveButton = wrapper.findAll('button').find(
			(btn) => btn.text().includes('Guardar'),
		);
		expect(saveButton).toBeDefined();
		await saveButton!.trigger('click');
		await nextTick();

		const emitted = wrapper.emitted('save');
		expect(emitted).toBeDefined();
		expect(emitted!.length).toBeGreaterThan(0);

		const savedData = emitted![0][0] as any;
		expect(savedData).toHaveProperty('shirtSizes');
		expect(Array.isArray(savedData.shirtSizes)).toBe(true);
		expect(savedData.shirtSizes).toContainEqual({ shirtTypeId: 'type-blanca', size: 'M' });

		wrapper.unmount();
	});

	it('excludes null sizes from shirtSizes in save emit', async () => {
		// Start with one valid size and one 'null' string size
		const participant = makeParticipant({
			shirtSizes: [
				{ shirtTypeId: 'type-blanca', size: 'M' },
			],
		});
		const wrapper = mountForm({
			participant,
			shirtTypes: MOCK_SHIRT_TYPES,
		});
		await nextTick();

		// Manually set type-azul to 'null' (the "Sin talla" option value)
		wrapper.vm.shirtSizesByType['type-azul'] = 'null';
		await nextTick();

		const saveButton = wrapper.findAll('button').find(
			(btn) => btn.text().includes('Guardar'),
		);
		await saveButton!.trigger('click');
		await nextTick();

		const emitted = wrapper.emitted('save');
		expect(emitted).toBeDefined();
		const savedData = emitted![0][0] as any;

		// Should contain 'type-blanca' but NOT 'type-azul' (which has value 'null')
		expect(savedData.shirtSizes).toContainEqual({ shirtTypeId: 'type-blanca', size: 'M' });
		const azulEntry = savedData.shirtSizes.find((s: any) => s.shirtTypeId === 'type-azul');
		expect(azulEntry).toBeUndefined();

		wrapper.unmount();
	});
});

describe('EditParticipantForm – quick phone editor wiring (palancas layout)', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	const PALANCAS_COLUMNS = [
		'id_on_retreat',
		'firstName',
		'lastName',
		'palancasCoordinator',
		'palancasNotes',
	];

	it('does not mount the editor outside the palancas layout', async () => {
		const wrapper = mountForm({
			participant: makeParticipant({ type: 'walker' }),
			columnsToShow: ['firstName', 'lastName'],
			columnsToEdit: ['firstName', 'lastName'],
		});
		await nextTick();

		expect(wrapper.findComponent({ name: 'ParticipantQuickPhoneEditor' }).exists()).toBe(false);
		wrapper.unmount();
	});

	it('mounts the editor in the palancas header with the participant and country', async () => {
		const wrapper = mountForm({
			participant: makeParticipant({ type: 'walker', cellPhone: '5512345678' }),
			columnsToShow: PALANCAS_COLUMNS,
			columnsToEdit: ['palancasCoordinator', 'palancasNotes'],
			mode: 'palancas',
		});
		await nextTick();

		const editor = wrapper.findComponent({ name: 'ParticipantQuickPhoneEditor' });
		expect(editor.exists()).toBe(true);
		expect(editor.props('participant').id).toBe('p-1');
		// No retreat loaded in the test store → country resolves to null.
		expect(editor.props('country')).toBeNull();
		wrapper.unmount();
	});

	it('re-emits the editor result as participant-patched', async () => {
		const wrapper = mountForm({
			participant: makeParticipant({ type: 'walker' }),
			columnsToShow: PALANCAS_COLUMNS,
			columnsToEdit: ['palancasCoordinator', 'palancasNotes'],
			mode: 'palancas',
		});
		await nextTick();

		await wrapper.find('.quick-phone-stub').trigger('click');

		expect(wrapper.emitted('participant-patched')).toEqual([
			[
				{
					id: 'p-1',
					cellPhone: '5500000000',
					emergencyContact1CellPhone: '5587654321',
					emergencyContact2CellPhone: null,
				},
			],
		]);
		wrapper.unmount();
	});

	it('keeps the regular layout when only the visible columns include palanca columns', async () => {
		// Regression (walker demo bug): the mode used to be inferred from
		// columnsToShow, which unions the user's column-picker preferences, so
		// showing the palanca columns in a walker list flipped the dialog.
		const wrapper = mountForm({
			participant: makeParticipant({ type: 'walker', cellPhone: '5512345678' }),
			columnsToShow: PALANCAS_COLUMNS,
			columnsToEdit: ['palancasCoordinator', 'palancasNotes'],
		});
		await nextTick();

		expect(wrapper.findComponent({ name: 'ParticipantQuickPhoneEditor' }).exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'ParticipantPaysAtHouseToggle' }).exists()).toBe(false);
		wrapper.unmount();
	});

	it('renders the palancas layout regardless of visible columns when mode says so', async () => {
		const wrapper = mountForm({
			participant: makeParticipant({ type: 'walker', cellPhone: '5512345678' }),
			columnsToShow: ['firstName', 'lastName'],
			columnsToEdit: ['palancasCoordinator'],
			mode: 'palancas',
		});
		await nextTick();

		expect(wrapper.findComponent({ name: 'ParticipantQuickPhoneEditor' }).exists()).toBe(true);
		wrapper.unmount();
	});
});

describe('EditParticipantForm – external patch while editing', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('keeps unsaved edits when the same participant is patched externally (quick phone save)', async () => {
		const participant = makeParticipant({
			type: 'walker',
			firstName: 'Ana',
			cellPhone: '5511111111',
		});
		const wrapper = mountForm({
			participant,
			columnsToShow: ['firstName', 'cellPhone'],
			columnsToEdit: ['firstName', 'cellPhone'],
			allColumns: [
				{ key: 'firstName', label: 'Nombre' },
				{ key: 'cellPhone', label: 'Celular' },
			],
		});
		await nextTick();

		const inputWithValue = (value: string) =>
			wrapper.findAll('input').find(
				(i) => (i.element as HTMLInputElement).value === value,
			)!;

		// Unsaved edit in the form (only the name; the phone is untouched).
		const firstName = inputWithValue('Ana');
		await firstName.setValue('Ana María');

		// The store patches the shared row with the canonical phone (same id).
		await wrapper.setProps({
			participant: { ...participant, cellPhone: '5500000000' },
		});
		await nextTick();

		// The edit survived; the phone took the external canonical value.
		expect((firstName.element as HTMLInputElement).value).toBe('Ana María');
		expect(inputWithValue('5500000000')).toBeTruthy();
		wrapper.unmount();
	});

	it('keeps the active tab when the same participant is patched externally', async () => {
		const participant = makeParticipant({ type: 'walker', firstName: 'Ana' });
		const wrapper = mountForm({
			participant,
			shirtTypes: MOCK_SHIRT_TYPES,
			columnsToShow: ['firstName'],
			columnsToEdit: ['firstName'],
			allColumns: [{ key: 'firstName', label: 'Nombre' }],
		});
		await nextTick();

		wrapper.vm.activeTab = 'camisetas';
		await nextTick();

		// Quick phone save on the same participant (same id, new cellPhone).
		await wrapper.setProps({ participant: { ...participant, cellPhone: '5500000000' } });
		await nextTick();

		expect(wrapper.vm.activeTab).toBe('camisetas');
		wrapper.unmount();
	});

	it('keeps an unsaved shirt size when the same participant is patched externally', async () => {
		const participant = makeParticipant({ type: 'walker', firstName: 'Ana' });
		const wrapper = mountForm({
			participant,
			shirtTypes: MOCK_SHIRT_TYPES,
			columnsToShow: ['firstName'],
			columnsToEdit: ['firstName'],
			allColumns: [{ key: 'firstName', label: 'Nombre' }],
		});
		await nextTick();

		// Unsaved pick on the Camisetas tab: it lives only in
		// shirtSizesByType (outside localParticipant / dirtyKeys).
		wrapper.vm.shirtSizesByType['type-blanca'] = 'M';
		await nextTick();

		// Quick phone save fires the watcher (same id, new cellPhone).
		await wrapper.setProps({ participant: { ...participant, cellPhone: '5500000000' } });
		await nextTick();
		expect(wrapper.vm.shirtSizesByType['type-blanca']).toBe('M');

		// A DIFFERENT participant resets the sizes wholesale.
		await wrapper.setProps({ participant: makeParticipant({ id: 'p-2', firstName: 'Luis' }) });
		await nextTick();
		expect(wrapper.vm.shirtSizesByType['type-blanca']).toBeUndefined();
		wrapper.unmount();
	});

	it('discards unsaved edits when the dialog switches to another participant', async () => {
		const participant = makeParticipant({ type: 'walker', firstName: 'Ana' });
		const wrapper = mountForm({
			participant,
			columnsToShow: ['firstName'],
			columnsToEdit: ['firstName'],
			allColumns: [{ key: 'firstName', label: 'Nombre' }],
		});
		await nextTick();

		const firstName = wrapper.findAll('input').find(
			(i) => (i.element as HTMLInputElement).value === 'Ana',
		)!;
		await firstName.setValue('Ana María');

		await wrapper.setProps({
			participant: makeParticipant({ id: 'p-2', firstName: 'Beto' }),
		});
		await nextTick();

		expect((firstName.element as HTMLInputElement).value).toBe('Beto');
		wrapper.unmount();
	});

	describe('without signal (specs/offline-mode D13)', () => {
		const columns = {
			columnsToShow: ['firstName', 'cellPhone'],
			columnsToEdit: ['firstName', 'cellPhone'],
			allColumns: [
				{ key: 'firstName', label: 'Nombre' },
				{ key: 'cellPhone', label: 'Celular' },
			],
		};

		afterEach(() => _resetConnectivityForTests(true));

		it('the save says which fields the user changed, with their labels', async () => {
			const wrapper = mountForm({ participant: makeParticipant({ type: 'walker', cellPhone: '5512345678' }), ...columns });
			await nextTick();
			const input = wrapper.findAll('input').find((i) => (i.element as HTMLInputElement).value === 'Ana')!;
			await input.setValue('Anita');

			await wrapper.findAll('button').find((b) => b.text().includes('Guardar'))!.trigger('click');
			await nextTick();

			const [, changes] = wrapper.emitted('save')![0] as [any, any];
			expect(changes).toEqual({ dirtyKeys: ['firstName'], labels: { firstName: 'Nombre' } });
			wrapper.unmount();
		});

		it('tells what can be saved before anybody types', async () => {
			_resetConnectivityForTests(false);
			const wrapper = mountForm({ participant: makeParticipant({ type: 'walker' }), ...columns });
			await nextTick();
			expect(wrapper.find('[data-testid="offline-edit-notice"]').exists()).toBe(true);
			wrapper.unmount();
		});

		it('with signal there is no notice', async () => {
			const wrapper = mountForm({ participant: makeParticipant({ type: 'walker' }), ...columns });
			await nextTick();
			expect(wrapper.find('[data-testid="offline-edit-notice"]').exists()).toBe(false);
			wrapper.unmount();
		});
	});
});

// --------------------------------------------------------------------------
// Email correction gate (D1/D7 of specs/participant-email-change)
// --------------------------------------------------------------------------

describe('EditParticipantForm – email field', () => {
	afterEach(() => {
		vi.clearAllMocks();
		mockHasPermission.mockImplementation(() => false);
	});

	function mountWithEmail() {
		// Mirrors the real caller: ParticipantList never puts email in
		// columnsToEdit (nonEditableSystemKeys), so the field must render
		// read-only through its own branch, not the generic inputs.
		return mountForm({
			participant: makeParticipant({ email: 'viejo@mail.test' }),
			columnsToShow: ['email'],
			columnsToEdit: [],
			allColumns: [{ key: 'email', label: 'Correo Electrónico' }],
		});
	}

	it('renders the email input disabled — never a plain editable field', async () => {
		const wrapper = mountWithEmail();
		await nextTick();

		const emailInput = wrapper.findAll('input').find(
			(i) => (i.element as HTMLInputElement).value === 'viejo@mail.test',
		);
		// Before this feature the label rendered with NO field at all; now the
		// address is visible, read-only.
		expect(emailInput).toBeDefined();
		expect(emailInput!.attributes('disabled')).toBeDefined();
		wrapper.unmount();
	});

	it('hides the correction button without participant:identity:update', async () => {
		mockHasPermission.mockImplementation((p) => p === 'participant:update');
		const wrapper = mountWithEmail();
		await nextTick();

		// Icon-only button: the affordance is the aria-label, not text.
		const correct = wrapper
			.findAll('button')
			.find((b) => b.attributes('aria-label') === 'participants.emailChange.openButton');
		expect(correct).toBeUndefined();
		// Copy needs no permission: the address is already on screen.
		const copy = wrapper
			.findAll('button')
			.find((b) => b.attributes('aria-label') === 'participants.emailChange.copy');
		expect(copy).toBeDefined();
		wrapper.unmount();
	});

	it('copies the address to the clipboard and confirms with a toast', async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		// jsdom ships no clipboard; navigator.clipboard is a read-only getter,
		// so it has to be defined (not assigned).
		Object.defineProperty(navigator, 'clipboard', {
			value: { writeText },
			configurable: true,
		});
		mockHasPermission.mockImplementation(() => false);
		const wrapper = mountWithEmail();
		await nextTick();

		const copy = wrapper
			.findAll('button')
			.find((b) => b.attributes('aria-label') === 'participants.emailChange.copy');
		await copy!.trigger('click');

		expect(writeText).toHaveBeenCalledWith('viejo@mail.test');
		expect(mockToast).toHaveBeenCalledWith({
			description: 'participants.emailChange.copied',
		});
		wrapper.unmount();
	});

	it('opens the dialog with the permission and re-emits the result', async () => {
		mockHasPermission.mockImplementation((p) => p === 'participant:identity:update');
		const wrapper = mountWithEmail();
		await nextTick();

		const button = wrapper
			.findAll('button')
			.find((b) => b.attributes('aria-label') === 'participants.emailChange.openButton');
		expect(button).toBeDefined();

		const dialog = wrapper.findComponent({ name: 'ParticipantEmailChangeDialog' });
		expect(dialog.props('open')).toBe(false);
		await button!.trigger('click');
		expect(dialog.props('open')).toBe(true);

		// The dialog saved: the form patches its copy and re-emits so the
		// hosting view syncs participantToEdit.
		dialog.vm.$emit('saved', {
			participant: { id: 'p-1', email: 'nuevo@mail.test' },
			changed: true,
			effects: {
				userLinked: false,
				userWithOldEmail: false,
				overlaysCleared: 0,
				queueRegenerated: [],
				spouseShareRetreats: [],
			},
		});
		await nextTick();

		const patched = wrapper.emitted('participant-patched');
		expect(patched).toEqual([[{ id: 'p-1', email: 'nuevo@mail.test' }]]);
		wrapper.unmount();
	});
});

describe('EditParticipantForm – refusal mark', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	// The mark changes only through its own toggle, which asks for confirmation.
	// A form opened before someone refused must not lift the refusal on save.
	it('a generic save never carries the refusal mark', async () => {
		const wrapper = mountForm({ participant: makeParticipant({ aiAssistantOptOut: false }) });
		await nextTick();

		const save = wrapper.findAll('button').find((btn) => btn.text().trim() === 'Guardar');
		await save!.trigger('click');

		const saved = wrapper.emitted('save')![0][0] as Record<string, unknown>;
		expect(saved.firstName).toBe('Ana');
		expect(saved).not.toHaveProperty('aiAssistantOptOut');
		wrapper.unmount();
	});
});
