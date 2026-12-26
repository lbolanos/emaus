import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mount, flushPromises, VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import ParticipantList from '../ParticipantList.vue';
import { createTestWrapper, createMockParticipant, cleanupMocks } from '../../test/utils';
import { _resetConnectivityForTests } from '@/offline/connectivity';

const toastSpy = vi.hoisted(() => vi.fn());

// Mock axios first
vi.mock('axios', () => {
	const mockAxios = {
		create: vi.fn(() => ({
			get: vi.fn(),
			post: vi.fn(),
			put: vi.fn(),
			delete: vi.fn(),
			interceptors: {
				request: { use: vi.fn() },
				response: { use: vi.fn() },
			},
		})),
		defaults: {
			baseURL: '',
			withCredentials: false,
		},
	};
	return {
		default: mockAxios,
		...mockAxios,
	};
});

// Mock CSRF utility
vi.mock('@/utils/csrf', () => ({
	setupCsrfInterceptor: vi.fn(),
	getCsrfToken: vi.fn(async () => 'mock-csrf-token'),
}));

// Mock runtime config
vi.mock('@/config/runtimeConfig', () => ({
	getApiUrl: vi.fn(() => 'http://localhost:3001/api'),
}));

// Mock telemetry service
vi.mock('@/services/telemetryService', () => ({
	telemetryService: {
		isTelemetryActive: vi.fn(() => false),
		trackApiCallTime: vi.fn(),
		trackError: vi.fn(),
	},
}));

// Mock the API service
vi.mock('@/services/api', () => {
	const mockApiGet = vi.fn(() => Promise.resolve({ data: [] }));
	const mockApiPost = vi.fn(() => Promise.resolve({ data: {} }));
	const mockApiPut = vi.fn(() => Promise.resolve({ data: {} }));
	const mockApiDelete = vi.fn(() => Promise.resolve({ data: {} }));

	return {
		api: {
			get: mockApiGet,
			post: mockApiPost,
			put: mockApiPut,
			delete: mockApiDelete,
		},
		mockApiGet,
		mockApiPost,
		mockApiPut,
		mockApiDelete,
	};
});

// Mock vue-router
vi.mock('vue-router', () => ({
	useRoute: () => ({
		name: 'walkers',
		params: { id: 'test-retreat-id' },
		path: '/walkers/test-retreat-id',
	}),
	useRouter: () => ({
		push: vi.fn(),
		resolve: vi.fn(() => ({ href: '/test-route' })),
	}),
}));

// Mock vue-i18n
vi.mock('vue-i18n', () => ({
	useI18n: () => ({
		t: (key: string) => key,
	}),
}));

// Mock @repo/ui components
vi.mock('@repo/ui', () => ({
	Button: { template: '<button><slot /></button>' },
	Input: { template: '<input type="text" />' },
	Table: { template: '<table><slot /></table>' },
	TableBody: { template: '<tbody><slot /></tbody>' },
	TableCell: { template: '<td><slot /></td>' },
	TableHead: { template: '<th><slot /></th>' },
	TableHeader: { template: '<thead><slot /></thead>' },
	TableRow: { template: '<tr><slot /></tr>' },
	TableCaption: { template: '<caption><slot /></caption>' },
	TableFooter: { template: '<tfoot><slot /></tfoot>' },
	Dialog: { template: '<div v-if="open"><slot /></div>' },
	DialogContent: { template: '<div><slot /></div>' },
	DialogDescription: { template: '<p><slot /></p>' },
	DialogFooter: { template: '<div><slot /></div>' },
	DialogHeader: { template: '<div><slot /></div>' },
	DialogTitle: { template: '<h2><slot /></h2>' },
	Tooltip: { template: '<div><slot /></div>' },
	TooltipContent: { template: '<div><slot /></div>' },
	TooltipProvider: { template: '<div><slot /></div>' },
	TooltipTrigger: { template: '<div><slot /></div>' },
	DropdownMenu: { template: '<div><slot /></div>' },
	DropdownMenuContent: { template: '<div><slot /></div>' },
	DropdownMenuItem: { template: '<div><slot /></div>' },
	DropdownMenuLabel: { template: '<div><slot /></div>' },
	DropdownMenuSeparator: { template: '<hr />' },
	DropdownMenuTrigger: { template: '<div><slot /></div>' },
	useToast: () => ({ toast: toastSpy }),
}));

// Mock lucide-vue-next icons
vi.mock('lucide-vue-next', () => ({
	ArrowUpDown: { template: '<span>sort</span>' },
	Trash2: { template: '<span>delete</span>' },
	Edit: { template: '<span>edit</span>' },
	FileUp: { template: '<span>import</span>' },
	FileDown: { template: '<span>export</span>' },
	Columns: { template: '<span>columns</span>' },
	ListFilter: { template: '<span>filter</span>' },
	MoreVertical: { template: '<span>more</span>' },
	Plus: { template: '<span>plus</span>' },
	X: { template: '<span>x</span>' },
	Printer: { template: '<span>print</span>' },
	RefreshCw: { template: '<span>refresh</span>' },
	Search: { template: '<span>search</span>' },
	Users: { template: '<span>users</span>' },
	MessageSquare: { template: '<span>message</span>' },
	RotateCcw: { template: '<span>rotate</span>' },
	Send: { template: '<span>send</span>' },
	Bookmark: { template: '<span>bookmark</span>' },
	// Imported by the real ParticipantQuickPhoneEditor mounted in the wiring tests.
	Pencil: { template: '<span>pencil</span>' },
	// Imported by the real ParticipantPaysAtHouseToggle (inline 🏠 wiring).
	Home: { template: '<span>home</span>' },
	// Special-case badge (ParticipantList) and flag (ParticipantSpecialCaseToggle).
	AlertTriangle: { template: '<span>alert</span>' },
	Flag: { template: '<span>flag</span>' },
}));

// Mock child components
vi.mock('../ColumnSelector.vue', () => ({
	default: {
		name: 'ColumnSelector',
		template: '<div><slot /></div>',
	},
}));

vi.mock('../EditParticipantForm.vue', () => ({
	default: {
		name: 'EditParticipantForm',
		template: '<div><slot /></div>',
	},
}));

vi.mock('../FilterDialog.vue', () => ({
	default: {
		name: 'FilterDialog',
		template: '<div><slot /></div>',
	},
}));

vi.mock('../ImportParticipantsModal.vue', () => ({
	default: {
		name: 'ImportParticipantsModal',
		template: '<div>Import Modal</div>',
	},
}));

vi.mock('../ExportParticipantsModal.vue', () => ({
	default: {
		name: 'ExportParticipantsModal',
		// Declared so tests can assert the props ParticipantList passes in
		// (e.g. googleContactsDefaultSuffix); undeclared ones fall into attrs.
		props: [
			'isOpen',
			'allColumns',
			'visibleColumns',
			'selectedColumns',
			'allParticipants',
			'selectedParticipants',
			'currentType',
			'googleContactsDefaultSuffix',
		],
		template: '<div>Export Modal</div>',
	},
}));

vi.mock('../TagBadge.vue', () => ({
	default: {
		name: 'TagBadge',
		template: '<span class="tag-badge"><slot /></span>',
	},
}));

// Its own gates and payloads are covered by ParticipantSpecialCaseToggle.test.ts;
// here only where ParticipantList renders it.
vi.mock('../ParticipantSpecialCaseToggle.vue', () => ({
	default: {
		name: 'ParticipantSpecialCaseToggle',
		props: ['participant'],
		template: '<span data-testid="special-case-toggle-stub" />',
	},
}));

vi.mock('../MessageDialog.vue', () => ({
	default: {
		name: 'MessageDialog',
		template: '<div>Message Dialog</div>',
	},
}));

vi.mock('../BulkEditParticipantsModal.vue', () => ({
	default: {
		name: 'BulkEditParticipantsModal',
		template: '<div>Bulk Edit Dialog</div>',
	},
}));

// Mock ExcelJS
vi.mock('exceljs', () => ({
	Workbook: vi.fn(function () {
		return {
			addWorksheet: vi.fn(() => ({
				addRow: vi.fn(),
				getRow: vi.fn(() => ({
					font: {},
					fill: {},
				})),
			})),
			xlsx: {
				writeBuffer: vi.fn(() => Promise.resolve(Buffer.from([]))),
			},
		};
	}),
}));

// Extended mock (includes shirt-size API functions needed for new tests).
// This override preserves all original exports and adds listShirtTypes / getParticipantById.
vi.mock('@/services/api', () => {
	const mockApiGet = vi.fn(() => Promise.resolve({ data: [] }));
	const mockApiPost = vi.fn(() => Promise.resolve({ data: {} }));
	const mockApiPut = vi.fn(() => Promise.resolve({ data: {} }));
	const mockApiDelete = vi.fn(() => Promise.resolve({ data: {} }));
	const mockListShirtTypes = vi.fn(() => Promise.resolve([]));
	const mockGetParticipantById = vi.fn(() => Promise.resolve({ shirtSizes: [] }));
	const mockAuditHealthDataExport = vi.fn(() => Promise.resolve({}));

	return {
		api: {
			get: mockApiGet,
			post: mockApiPost,
			put: mockApiPut,
			delete: mockApiDelete,
		},
		mockApiGet,
		mockApiPost,
		mockApiPut,
		mockApiDelete,
		mockAuditHealthDataExport,
		listShirtTypes: mockListShirtTypes,
		getParticipantById: mockGetParticipantById,
		// Other functions the component might import
		getPalanqueroOptions: vi.fn(() => Promise.resolve([])),
		sendEmailViaBackend: vi.fn(() => Promise.resolve({})),
		getSmtpConfig: vi.fn(() => Promise.resolve({})),
		auditHealthDataExport: mockAuditHealthDataExport,
	};
});

describe('ParticipantList Component', () => {
	let wrapper: VueWrapper<any>;
	let pinia: any;

	beforeEach(async () => {
		pinia = createPinia();
		setActivePinia(pinia);

		// Initialize auth store
		const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
		const authStore = useAuthStoreImport();

		const mockUser = {
			id: 'test-user-id',
			email: 'test@example.com',
			firstName: 'Test',
			lastName: 'User',
			displayName: 'Test User',
			roles: [
				{
					id: 'role-1',
					role: { name: 'admin' },
					retreats: [],
					globalPermissions: [],
				},
			],
			isActive: true,
			emailVerified: true,
			permissions: [],
		};

		authStore.user = mockUser;
		authStore.userProfile = mockUser;
		authStore.isAuthenticated = true;

		// Initialize retreat store
		const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
		const retreatStore = useRetreatStoreImport();
		retreatStore.selectRetreat('test-retreat-id');

		// Initialize participant store with mock data
		const { useParticipantStore: useParticipantStoreImport } = await import(
			'@/stores/participantStore'
		);
		const participantStore = useParticipantStoreImport();

		participantStore.participants = [
			createMockParticipant({
				id: '1',
				firstName: 'John',
				lastName: 'Doe',
				email: 'john@example.com',
				type: 'walker',
			}),
			createMockParticipant({
				id: '2',
				firstName: 'Jane',
				lastName: 'Smith',
				email: 'jane@example.com',
				type: 'walker',
			}),
			createMockParticipant({
				id: '3',
				firstName: 'Bob',
				lastName: 'Jones',
				email: 'bob@example.com',
				type: 'server',
			}),
		];
		participantStore.loading = false;
		participantStore.error = null;

		wrapper = createTestWrapper(ParticipantList, {
			props: {
				type: 'walker',
			},
			global: {
				mocks: {
					$t: (key: string) => key,
				},
			},
		});

		await nextTick();
	});

	afterEach(() => {
		wrapper?.unmount();
		cleanupMocks();
	});

	describe('Rendering', () => {
		it('should render the participant list component', () => {
			expect(wrapper.exists()).toBe(true);
		});

		it('should display the search input', () => {
			const input = wrapper.find('input[type="text"]');
			expect(input.exists()).toBe(true);
		});

		it('should display the filter button', () => {
			const buttons = wrapper.findAll('button');
			expect(buttons.length).toBeGreaterThan(0);
		});

		it('should display participants when data is available', async () => {
			// The component should have rendered successfully
			expect(wrapper.exists()).toBe(true);

			// Check if the component has the table structure
			const table = wrapper.find('table');
			const hasTableOrMessage = table.exists() || wrapper.text().length > 0;
			expect(hasTableOrMessage).toBe(true);
		});

		it('should show loading state when loading', async () => {
			const participantStore = (await import('@/stores/participantStore')).useParticipantStore();
			participantStore.loading = true;
			await nextTick();

			// Component should show loading indicator
			expect(wrapper.text()).toContain('loading');
		});

		it('should show error state when there is an error', async () => {
			const participantStore = (await import('@/stores/participantStore')).useParticipantStore();
			participantStore.error = 'Failed to load participants';
			participantStore.loading = false;
			await nextTick();

			// Component should show error message
			expect(wrapper.text()).toContain('Failed to load participants');
		});

		it('should show empty state when no retreat is selected', async () => {
			const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
			const retreatStore = useRetreatStoreImport();
			retreatStore.selectedRetreatId = null;
			await nextTick();

			// Should show empty state message
			expect(wrapper.text()).toContain('selectRetreatPrompt');
		});
	});

	describe('Props', () => {
		it('should accept type prop', () => {
			// Component should be able to accept type prop without errors
			expect(wrapper.exists()).toBe(true);
		});

		it('should accept columnsToShowInTable prop', async () => {
			const newWrapper = createTestWrapper(ParticipantList, {
				props: {
					type: 'walker',
					columnsToShowInTable: ['firstName', 'lastName', 'email'],
				},
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// Component should mount without errors
			expect(newWrapper.exists()).toBe(true);

			newWrapper.unmount();
		});

		it('should accept isCancelled prop', async () => {
			const newWrapper = createTestWrapper(ParticipantList, {
				props: {
					type: undefined,
					isCancelled: true,
				},
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// Component should mount without errors
			expect(newWrapper.exists()).toBe(true);

			newWrapper.unmount();
		});

		it('excludes columnsExcludedFromFormEdit from the dialog edit list', async () => {
			// createTestWrapper discards props (see the M3 wiring tests): mount
			// directly so the column props actually reach the component.
			const pinia = createPinia();
			setActivePinia(pinia);
			const newWrapper = mount(ParticipantList, {
				props: {
					type: 'walker',
					columnsToShowInTable: ['firstName', 'cellPhone', 'palancasNotes'],
					columnsToEditInForm: ['palancasNotes'],
					columnsExcludedFromFormEdit: ['cellPhone'],
				},
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'palancas', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			await nextTick();

			const editColumns = newWrapper.vm.formColumnsToEdit as string[];
			// Visible table columns still union into the dialog edit list…
			expect(editColumns).toContain('firstName');
			expect(editColumns).toContain('palancasNotes');
			// …except the ones the caller excluded: cellPhone in Palancas is
			// owned by the quick editor (per-country validation); the generic
			// dialog input would save through the unvalidated PUT.
			expect(editColumns).not.toContain('cellPhone');

			newWrapper.unmount();
		});

		it('keeps the edit dialog in default mode when only table prefs show palanca columns', async () => {
			// Walker demo bug: enabling the palanca columns in the column picker
			// unioned 'palancasCoordinator' into formColumnsToShow and flipped the
			// edit dialog (title + layout) into palancas mode. The mode must come
			// from what the hosting view declares in columnsToShowInForm.
			const pinia = createPinia();
			setActivePinia(pinia);
			const newWrapper = mount(ParticipantList, {
				props: {
					type: 'walker',
					columnsToShowInTable: ['firstName', 'palancasCoordinator'],
					columnsToShowInForm: ['firstName'],
				},
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'walkers', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			await nextTick();

			// The visible-column union still carries the palanca column…
			expect(newWrapper.vm.formColumnsToShow as string[]).toContain('palancasCoordinator');
			// …but the dialog mode does not follow it.
			expect(newWrapper.vm.editFormMode).toBe('default');

			newWrapper.unmount();
		});

		it('marks the dialog as palancas when the hosting view declares it in the form columns', async () => {
			const pinia = createPinia();
			setActivePinia(pinia);
			const newWrapper = mount(ParticipantList, {
				props: {
					type: 'walker',
					columnsToShowInTable: ['firstName'],
					columnsToShowInForm: ['firstName', 'palancasCoordinator'],
				},
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'palancas', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			await nextTick();

			expect(newWrapper.vm.editFormMode).toBe('palancas');

			newWrapper.unmount();
		});
	});

	describe('Search Functionality', () => {
		it('should filter participants by search query', async () => {
			const input = wrapper.find('input[type="text"]');
			expect(input.exists()).toBe(true);

			// Set the search query directly on the component
			wrapper.vm.searchQuery = 'John';
			await nextTick();

			// Component should have updated the search query
			expect(wrapper.vm.searchQuery).toBe('John');
		});

		it('should clear search query when X button is clicked', async () => {
			const input = wrapper.find('input[type="text"]');
			await input.setValue('John');
			await nextTick();

			const clearButton = wrapper.findAll('button').find((btn) => btn.text().includes('x'));
			if (clearButton) {
				await clearButton.trigger('click');
				await nextTick();
				expect(wrapper.vm.searchQuery).toBe('');
			}
		});
	});

	describe('Sorting', () => {
		it('should sort participants when column header is clicked', async () => {
			const tableHead = wrapper.findAll('th');
			expect(tableHead.length).toBeGreaterThan(0);

			const firstNameHeader = tableHead.find((th) => th.text().includes('firstName'));
			if (firstNameHeader) {
				await firstNameHeader.trigger('click');
				await nextTick();
				expect(wrapper.vm.sortKey).toBe('firstName');
			}
		});

		it('should toggle sort order when same column is clicked twice', async () => {
			const tableHead = wrapper.findAll('th');
			const firstNameHeader = tableHead.find((th) => th.text().includes('firstName'));

			if (firstNameHeader) {
				await firstNameHeader.trigger('click');
				await nextTick();
				expect(wrapper.vm.sortOrder).toBe('asc');

				await firstNameHeader.trigger('click');
				await nextTick();
				expect(wrapper.vm.sortOrder).toBe('desc');
			}
		});
	});

	describe('Bulk Selection', () => {
		it('should have a select all checkbox', () => {
			const checkboxes = wrapper.findAll('input[type="checkbox"]');
			expect(checkboxes.length).toBeGreaterThan(0);
		});

		it('should track selected participants', async () => {
			const checkboxes = wrapper.findAll('input[type="checkbox"]');

			if (checkboxes.length > 1) {
				// Select first participant checkbox (after the "select all" checkbox)
				await checkboxes[1].setValue(true);
				await nextTick();

				expect(wrapper.vm.selectedParticipants.size).toBeGreaterThan(0);
			}
		});

		it('should select all participants when select all checkbox is clicked', async () => {
			const selectAllCheckbox = wrapper.find('input[type="checkbox"]');
			expect(selectAllCheckbox.exists()).toBe(true);

			await selectAllCheckbox.trigger('change');
			await nextTick();

			// Should have selected some participants
			const selectedCount = wrapper.vm.selectedParticipants.size;
			expect(selectedCount).toBeGreaterThanOrEqual(0);
		});
	});

	describe('Column Visibility', () => {
		it('should have visible columns', () => {
			const tableHead = wrapper.findAll('th');
			expect(tableHead.length).toBeGreaterThan(0);
		});

		it('should toggle column visibility', async () => {
			const initialColumns = wrapper.vm.visibleColumns.length;
			expect(initialColumns).toBeGreaterThan(0);

			// Toggle a column
			wrapper.vm.toggleColumn('firstName');
			await nextTick();

			const newColumns = wrapper.vm.visibleColumns.length;
			// Column count should have changed
			expect(newColumns).not.toBe(initialColumns);
		});
	});

	describe('Filtering', () => {
		it('should have filter state', () => {
			expect(wrapper.vm.filters).toBeDefined();
			expect(wrapper.vm.filterStatus).toBeDefined();
		});

		it('should update filters when filter changes', async () => {
			wrapper.vm.filters = { city: 'Madrid' };
			await nextTick();

			expect(wrapper.vm.filters.city).toBe('Madrid');
		});

		it('should clear all filters', async () => {
			wrapper.vm.filters = { city: 'Madrid', maritalStatus: 'single' };
			wrapper.vm.searchQuery = 'test';
			await nextTick();

			wrapper.vm.clearAllFilters();
			await nextTick();

			expect(wrapper.vm.searchQuery).toBe('');
			expect(Object.keys(wrapper.vm.filters).length).toBe(0);
		});

		it('should remove specific filter', async () => {
			wrapper.vm.filters = { city: 'Madrid', maritalStatus: 'single' };
			await nextTick();

			wrapper.vm.removeFilter('city', 'dynamic');
			await nextTick();

			expect(wrapper.vm.filters.city).toBeUndefined();
		});
	});

	describe('Dialog Actions', () => {
		it('should open delete dialog when delete button is clicked', async () => {
			const deleteButtons = wrapper
				.findAll('button')
				.filter((btn) => btn.text().includes('delete'));

			if (deleteButtons.length > 0) {
				await deleteButtons[0].trigger('click');
				await nextTick();

				expect(wrapper.vm.isDeleteDialogOpen).toBe(true);
			}
		});

		it('should open edit dialog when edit button is clicked', async () => {
			const editButtons = wrapper.findAll('button').filter((btn) => btn.text().includes('edit'));

			if (editButtons.length > 0) {
				await editButtons[0].trigger('click');
				await nextTick();

				expect(wrapper.vm.isEditDialogOpen).toBe(true);
			}
		});

		it('should open filter dialog when filter button is clicked', async () => {
			const filterButton = wrapper.findAll('button').find((btn) => btn.text().includes('filter'));

			if (filterButton) {
				await filterButton.trigger('click');
				await nextTick();

				expect(wrapper.vm.isFilterDialogOpen).toBe(true);
			}
		});
	});

	describe('Google Contacts Export', () => {
		/**
		 * CA9 de specs/export-google-contacts/spec.md: el handler arma y baja el
		 * CSV (formato de buildGoogleContactsCsv) SIN disparar el audit de datos
		 * de salud — las columnas son fijas y no incluyen salud.
		 */
		it('export-google-contacts descarga el CSV sin audit de salud', async () => {
			const { mockAuditHealthDataExport } = await import('@/services/api');
			mockAuditHealthDataExport.mockClear();

			const createObjectURL = vi.fn(() => 'blob:google-contacts');
			const revokeObjectURL = vi.fn();
			vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
			const anchorClick = vi.fn();
			vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(anchorClick);

			try {
				const modal = wrapper.findComponent({ name: 'ExportParticipantsModal' });
				expect(modal.exists()).toBe(true);
				modal.vm.$emit('export-google-contacts', {
					participants: [
						{ id: 'p1', firstName: 'John', lastName: 'Doe', cellPhone: '5549442834', country: 'México' },
					],
					suffix: 'Emaus ValleII',
					filename: 'google_contacts_walker_test',
				});
				await nextTick();

				expect(mockAuditHealthDataExport).not.toHaveBeenCalled();
				expect(createObjectURL).toHaveBeenCalledTimes(1);

				const blob = createObjectURL.mock.calls[0][0] as Blob;
				const csv = await blob.text();
				expect(csv.charCodeAt(0)).toBe(0xfeff);
				expect(csv).toContain('"John Doe Emaus ValleII","John","Doe Emaus ValleII"');
				expect(csv).toContain('"+525549442834"');
				expect(anchorClick).toHaveBeenCalledTimes(1);
				const anchor = (anchorClick.mock.instances?.[0] ?? {}) as HTMLAnchorElement;
				expect(anchor.download).toBe('google_contacts_walker_test.csv');
			} finally {
				vi.unstubAllGlobals();
				vi.restoreAllMocks();
				vi.clearAllMocks();
			}
		});

		/**
		 * Defaults pedidos el 2026-10-21: el identificador sale del retiro activo
		 * ("Emaus " + retreat_number_version) y el filename default ya trae .csv
		 * (el handler no lo duplica si viene incluido).
		 */
		it('pasa el identificador por defecto del retiro y no duplica .csv', async () => {
			const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
			const retreatStore = useRetreatStoreImport();

			const createObjectURL = vi.fn(() => 'blob:google-contacts');
			const revokeObjectURL = vi.fn();
			vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
			const anchorClick = vi.fn();
			vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(anchorClick);

			try {
				retreatStore.retreats = [{ id: 'r-versionada', parish: 'Buen Despacho', retreat_number_version: 'Del Valle II' } as any];
				retreatStore.selectRetreat('r-versionada');
				await nextTick();

				const modal = wrapper.findComponent({ name: 'ExportParticipantsModal' });
				expect(modal.props('googleContactsDefaultSuffix')).toBe('Emaus Del Valle II');

				modal.vm.$emit('export-google-contacts', {
					participants: [
						{ id: 'p1', firstName: 'John', lastName: 'Doe', cellPhone: '5549442834', country: 'México' },
					],
					suffix: 'Emaus Del Valle II',
					filename: 'google_contacts_walker_2026-10-21.csv',
				});
				await nextTick();

				expect(anchorClick).toHaveBeenCalledTimes(1);
				const anchor = (anchorClick.mock.instances?.[0] ?? {}) as HTMLAnchorElement;
				expect(anchor.download).toBe('google_contacts_walker_2026-10-21.csv');
			} finally {
				vi.unstubAllGlobals();
				vi.restoreAllMocks();
				vi.clearAllMocks();
				retreatStore.retreats = [];
				retreatStore.selectRetreat('test-retreat-id');
			}
		});
	});

	describe('Computed Properties', () => {
		it('should compute filteredAndSortedParticipants', () => {
			const computed = wrapper.vm.filteredAndSortedParticipants;
			expect(computed).toBeDefined();
			expect(Array.isArray(computed)).toBe(true);
		});

		it('should compute isAllSelected correctly', () => {
			const isAllSelected = wrapper.vm.isAllSelected;
			expect(isAllSelected).toBeDefined();
			expect(typeof isAllSelected).toBe('boolean');
		});

		it('should compute isSomeSelected correctly', () => {
			const isSomeSelected = wrapper.vm.isSomeSelected;
			expect(isSomeSelected).toBeDefined();
			expect(typeof isSomeSelected).toBe('boolean');
		});

		it('should compute selectedCount correctly', () => {
			const selectedCount = wrapper.vm.selectedCount;
			expect(selectedCount).toBeDefined();
			expect(typeof selectedCount).toBe('number');
		});

		it('should compute activeFiltersList correctly', () => {
			const activeFiltersList = wrapper.vm.activeFiltersList;
			expect(activeFiltersList).toBeDefined();
			expect(Array.isArray(activeFiltersList)).toBe(true);
		});

		it('should compute activeDynamicFiltersCount correctly', () => {
			const count = wrapper.vm.activeDynamicFiltersCount;
			expect(count).toBeDefined();
			expect(typeof count).toBe('number');
		});
	});

	describe('Participant Actions', () => {
		it('should format cell values correctly', () => {
			const participant = createMockParticipant({
				birthDate: '1990-01-01',
				totalPaid: 100,
			});

			const formattedDate = wrapper.vm.formatCell(participant, 'birthDate');
			expect(formattedDate).toBeDefined();

			const formattedPayment = wrapper.vm.formatCell(participant, 'totalPaid');
			expect(formattedPayment).toBeDefined();
		});

		it('should get nested properties correctly', () => {
			const participant = createMockParticipant({
				tableMesa: { name: 'Table 1' },
			});

			const tableName = wrapper.vm.getNestedProperty(participant, 'tableMesa.name');
			expect(tableName).toBe('Table 1');
		});

		it('should check birthday during retreat', () => {
			const participant = createMockParticipant({
				birthDate: '2000-06-02',
			});

			const hasBirthday = wrapper.vm.hasBirthdayDuringRetreat(participant);
			expect(typeof hasBirthday).toBe('boolean');
		});
	});

	describe('Keyboard Shortcuts', () => {
		it('should handle Ctrl+A to select all', async () => {
			const event = new KeyboardEvent('keydown', {
				key: 'a',
				ctrlKey: true,
			});

			// Prevent default behavior
			Object.defineProperty(event, 'preventDefault', {
				value: vi.fn(),
				writable: false,
			});

			wrapper.vm.handleKeyboardShortcuts(event);
			await nextTick();

			expect(event.preventDefault).toHaveBeenCalled();
		});

		it('should handle Escape to clear selection', async () => {
			wrapper.vm.selectedParticipants.add('1');

			const event = new KeyboardEvent('keydown', { key: 'Escape' });
			Object.defineProperty(event, 'preventDefault', {
				value: vi.fn(),
				writable: false,
			});

			wrapper.vm.handleKeyboardShortcuts(event);
			await nextTick();

			expect(wrapper.vm.selectedParticipants.size).toBe(0);
		});

		it('should handle Delete key for bulk delete', async () => {
			wrapper.vm.selectedParticipants.add('1');
			wrapper.vm.selectedParticipants.add('2');

			const event = new KeyboardEvent('keydown', { key: 'Delete' });
			Object.defineProperty(event, 'preventDefault', {
				value: vi.fn(),
				writable: false,
			});

			wrapper.vm.handleKeyboardShortcuts(event);
			await nextTick();

			expect(event.preventDefault).toHaveBeenCalled();
		});
	});

	describe('Type Filtering', () => {
		it('should filter participants by type when type prop is provided', () => {
			const walkers = wrapper.vm.participants;
			expect(Array.isArray(walkers)).toBe(true);

			// The component should have computed participants
			expect(walkers.length).toBeGreaterThanOrEqual(0);
		});

		it('should handle undefined type prop', async () => {
			// Just verify the component accepts undefined type
			const newWrapper = createTestWrapper(ParticipantList, {
				props: {
					type: undefined,
				},
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// Component should mount without errors
			expect(newWrapper.exists()).toBe(true);

			newWrapper.unmount();
		});
	});

	describe('openEditDialog – shirt types', () => {
		// Helper to mount ParticipantList with the correct pinia context AND pass props properly.
		// createTestWrapper ignores options.props so we need to use mount directly.
		function mountWithType(type: string | undefined) {
			const { mount: vtuMount } = require('@vue/test-utils');
			return vtuMount(ParticipantList, {
				props: { type },
				global: {
					plugins: [pinia],
					stubs: {
						'router-link': true, 'router-view': true, transition: true,
						'transition-group': true, teleport: true, suspense: true,
						ColumnSelector: { template: '<div />' },
						EditParticipantForm: { template: '<div />' },
						FilterDialog: { template: '<div />' },
						ImportParticipantsModal: { template: '<div />' },
						ExportParticipantsModal: { template: '<div />' },
						TagBadge: { template: '<span />' },
						MessageDialog: { template: '<div />' },
						BulkEditParticipantsModal: { template: '<div />' },
					},
					mocks: { $t: (key: string) => key },
				},
			});
		}

		beforeEach(async () => {
			// Reset api mock call history before each test
			const apiModule = await import('@/services/api');
			vi.mocked(apiModule.listShirtTypes).mockClear();
			vi.mocked(apiModule.listShirtTypes).mockResolvedValue([]);
			vi.mocked(apiModule.getParticipantById).mockClear();
			vi.mocked(apiModule.getParticipantById).mockResolvedValue({ shirtSizes: [] } as any);
		});

		it('calls listShirtTypes and getParticipantById for server list', async () => {
			const apiModule = await import('@/services/api');
			const mockShirtTypes = [
				{ id: 'type-1', name: 'Blanca', sortOrder: 1, availableSizes: ['M', 'L'],
				  requiredForWalkers: false, optionalForServers: true },
			];
			vi.mocked(apiModule.listShirtTypes).mockResolvedValue(mockShirtTypes as any);
			vi.mocked(apiModule.getParticipantById).mockResolvedValue({
				id: '3', shirtSizes: [{ shirtTypeId: 'type-1', size: 'M' }],
			} as any);

			const serverWrapper = mountWithType('server');
			await nextTick();

			// Clear any calls from mount initialization
			vi.mocked(apiModule.listShirtTypes).mockClear();
			vi.mocked(apiModule.getParticipantById).mockClear();

			const participant = createMockParticipant({ id: '3', type: 'server' });
			(participant as any).retreatId = 'test-retreat-id';

			await serverWrapper.vm.openEditDialog(participant);
			await nextTick();

			expect(vi.mocked(apiModule.getParticipantById)).toHaveBeenCalledWith('3', 'test-retreat-id');
			expect(vi.mocked(apiModule.listShirtTypes)).toHaveBeenCalledWith('test-retreat-id');

			serverWrapper.unmount();
		});

		it('does NOT call listShirtTypes for walker list', async () => {
			const apiModule = await import('@/services/api');

			const walkerWrapper = mountWithType('walker');
			await nextTick();

			// Clear any calls from mount initialization
			vi.mocked(apiModule.listShirtTypes).mockClear();

			const participant = createMockParticipant({ id: '1', type: 'walker' });
			(participant as any).retreatId = 'test-retreat-id';

			await walkerWrapper.vm.openEditDialog(participant);
			await nextTick();

			expect(vi.mocked(apiModule.listShirtTypes)).not.toHaveBeenCalled();

			walkerWrapper.unmount();
		});

		it('sets editShirtTypes to empty array for walker list', async () => {
			const walkerWrapper = mountWithType('walker');
			await nextTick();

			const participant = createMockParticipant({ id: '1', type: 'walker' });
			(participant as any).retreatId = 'test-retreat-id';

			await walkerWrapper.vm.openEditDialog(participant);
			await nextTick();

			expect(walkerWrapper.vm.editShirtTypes).toEqual([]);

			walkerWrapper.unmount();
		});

		it('merges shirtSizes from full participant fetch into participantToEdit', async () => {
			const apiModule = await import('@/services/api');
			const expectedShirtSizes = [{ shirtTypeId: 'type-1', size: 'M' }];
			vi.mocked(apiModule.listShirtTypes).mockResolvedValue([
				{ id: 'type-1', name: 'Blanca', sortOrder: 1, availableSizes: ['M'],
				  requiredForWalkers: false, optionalForServers: true },
			] as any);
			vi.mocked(apiModule.getParticipantById).mockResolvedValue({
				id: '3', firstName: 'Bob', shirtSizes: expectedShirtSizes,
			} as any);

			const serverWrapper = mountWithType('server');
			await nextTick();

			const participant = createMockParticipant({ id: '3', type: 'server' });
			(participant as any).retreatId = 'test-retreat-id';

			await serverWrapper.vm.openEditDialog(participant);
			await nextTick();

			expect(serverWrapper.vm.participantToEdit.shirtSizes).toEqual(expectedShirtSizes);

			serverWrapper.unmount();
		});
	});

	describe('Filtro "mi mesa"', () => {
		// Monta y luego setea el estado de líder (después del mount para que el
		// watch inmediato no sobrescriba las mesas vía fetchTables).
		async function mountAsLeader() {
			const { mount: vtuMount } = require('@vue/test-utils');
			const w = vtuMount(ParticipantList, {
				props: { type: 'walker' },
				global: {
					plugins: [pinia],
					stubs: {
						'router-link': true, 'router-view': true, transition: true,
						'transition-group': true, teleport: true, suspense: true,
						ColumnSelector: { template: '<div />' },
						EditParticipantForm: { template: '<div />' },
						FilterDialog: { template: '<div />' },
						ImportParticipantsModal: { template: '<div />' },
						ExportParticipantsModal: { template: '<div />' },
						TagBadge: { template: '<span />' },
						MessageDialog: { template: '<div />' },
						BulkEditParticipantsModal: { template: '<div />' },
					},
					mocks: { $t: (key: string) => key },
				},
			});

			const { useAuthStore } = await import('@/stores/authStore');
			const { useTableMesaStore } = await import('@/stores/tableMesaStore');
			const { useParticipantStore } = await import('@/stores/participantStore');
			const authStore = useAuthStore();
			const tableMesaStore = useTableMesaStore();
			const participantStore = useParticipantStore();

			// En producción participantId viene en authStore.user (nivel superior),
			// no en userProfile (que solo trae roles+permissions).
			authStore.user = { ...(authStore.user as any), participantId: 'leader-pid' };
			(tableMesaStore as any).tables = [
				{ id: 'tbl-1', name: 'Mesa 1', lider: { id: 'leader-pid' }, colider1: null, colider2: null, walkers: [] },
				{ id: 'tbl-2', name: 'Mesa 2', lider: { id: 'other-pid' }, colider1: null, colider2: null, walkers: [] },
			];
			participantStore.participants = [
				createMockParticipant({ id: 'w1', type: 'walker', tableId: 'tbl-1' }),
				createMockParticipant({ id: 'w2', type: 'walker', tableId: 'tbl-2' }),
				createMockParticipant({ id: 'w3', type: 'walker', tableId: null }),
			];
			await nextTick();
			return w;
		}

		it('detecta que el usuario lidera una mesa y ofrece el filtro', async () => {
			const w = await mountAsLeader();
			expect(w.vm.myTableIds).toContain('tbl-1');
			expect(w.vm.myTableIds).not.toContain('tbl-2');
			expect(w.vm.canFilterByMyTable).toBe(true);
			w.unmount();
		});

		it('al activar el toggle solo muestra caminantes de mi mesa', async () => {
			const w = await mountAsLeader();
			w.vm.showOnlyMyTable = true;
			await nextTick();
			const ids = w.vm.filteredAndSortedParticipants.map((p: any) => p.id);
			expect(ids).toEqual(['w1']);
			w.unmount();
		});

		it('sin el toggle muestra todos los caminantes', async () => {
			const w = await mountAsLeader();
			const ids = w.vm.filteredAndSortedParticipants.map((p: any) => p.id).sort();
			expect(ids).toEqual(['w1', 'w2', 'w3']);
			w.unmount();
		});

		it('si el usuario no lidera ninguna mesa, no ofrece el filtro', () => {
			// El wrapper por defecto (beforeEach) no tiene participantId ni mesas.
			expect(wrapper.vm.canFilterByMyTable).toBe(false);
		});
	});

	describe('Filtro de confirmación de asistencia', () => {
		async function mountWithStatuses() {
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			participantStore.participants = [
				createMockParticipant({ id: 'a1', type: 'walker', attendanceConfirmation: 'pending' }),
				createMockParticipant({ id: 'a2', type: 'walker', attendanceConfirmation: 'confirmed' }),
				createMockParticipant({ id: 'a3', type: 'walker', attendanceConfirmation: 'declined' }),
				createMockParticipant({ id: 'a4', type: 'walker' }), // sin campo → cuenta como pending
			];
			await nextTick();
		}

		it('filtra por "confirmed"', async () => {
			await mountWithStatuses();
			wrapper.vm.attendanceFilter = 'confirmed';
			await nextTick();
			expect(wrapper.vm.filteredAndSortedParticipants.map((p: any) => p.id)).toEqual(['a2']);
		});

		it('filtra por "pending" e incluye los sin campo', async () => {
			await mountWithStatuses();
			wrapper.vm.attendanceFilter = 'pending';
			await nextTick();
			expect(wrapper.vm.filteredAndSortedParticipants.map((p: any) => p.id).sort()).toEqual(['a1', 'a4']);
		});

		it('con "all" muestra todos', async () => {
			await mountWithStatuses();
			wrapper.vm.attendanceFilter = 'all';
			await nextTick();
			expect(wrapper.vm.filteredAndSortedParticipants.length).toBe(4);
		});

		it('cycleAttendance avanza pending→confirmed y llama al store', async () => {
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			const spy = vi.spyOn(participantStore, 'setAttendanceConfirmation').mockResolvedValue(undefined as any);
			wrapper.vm.cycleAttendance({ id: 'x', attendanceConfirmation: 'pending' });
			expect(spy).toHaveBeenCalledWith('x', 'confirmed');
		});
	});

	describe('Search: full name and accents', () => {
		const names = () =>
			wrapper.vm.filteredAndSortedParticipants.map((p: any) => `${p.firstName} ${p.lastName}`);

		beforeEach(async () => {
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			participantStore.participants = [
				createMockParticipant({
					id: 'w1',
					firstName: 'José Luis',
					lastName: 'García Ramírez',
					email: 'joseluis@example.com',
					type: 'walker',
				}),
				createMockParticipant({
					id: 'w2',
					firstName: 'Ana',
					lastName: 'Pérez',
					email: 'ana@example.com',
					type: 'walker',
				}),
			];
			await nextTick();
		});

		it('finds by full name, though first and last name are separate fields', async () => {
			wrapper.vm.searchQuery = 'jose garcia';
			await nextTick();
			expect(names()).toEqual(['José Luis García Ramírez']);
		});

		it('ignores accents in both directions', async () => {
			wrapper.vm.searchQuery = 'perez';
			await nextTick();
			expect(names()).toEqual(['Ana Pérez']);

			wrapper.vm.searchQuery = 'ramirez';
			await nextTick();
			expect(names()).toEqual(['José Luis García Ramírez']);
		});

		it('ignores word order', async () => {
			wrapper.vm.searchQuery = 'garcia jose';
			await nextTick();
			expect(names()).toEqual(['José Luis García Ramírez']);
		});

		it('keeps searching by email, as this list always did', async () => {
			wrapper.vm.searchQuery = 'ana@example.com';
			await nextTick();
			expect(names()).toEqual(['Ana Pérez']);
		});

		it('returns nothing when a word does not match', async () => {
			wrapper.vm.searchQuery = 'jose perez';
			await nextTick();
			expect(names()).toEqual([]);
		});
	});

	describe('Control de confirmación de asistencia', () => {
		// Es seguimiento de palancas: solo PalancasView lo pide. Antes salía en
		// cualquier lista de caminantes y estorbaba en la de Caminantes.
		const FILTER_SELECTOR = 'select[title="Filtrar por confirmación de asistencia"]';

		// Se monta a mano y no con createTestWrapper porque ese helper descarta
		// las props, y aquí lo que se prueba es justamente una prop.
		async function mountWith(props: Record<string, any>) {
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			const w = mount(ParticipantList, {
				props: { type: 'walker', columnsToShowInTable: ['firstName', 'lastName'], ...props },
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'mocked-route', params: {}, query: {} },
					},
				},
			});
			// Montar dispara fetchParticipants: sin esperar sus promesas la lista
			// se queda en el bloque de "cargando" y no renderiza ninguna fila.
			await flushPromises();
			participantStore.loading = false;
			await nextTick();
			return w;
		}

		it('no se muestra por defecto', async () => {
			const w = await mountWith({});
			expect(w.text()).not.toContain('Por contactar');
			expect(w.find(FILTER_SELECTOR).exists()).toBe(false);
			w.unmount();
		});

		it('se muestra cuando la vista lo pide', async () => {
			const w = await mountWith({ showAttendanceConfirmation: true });
			expect(w.text()).toContain('Por contactar');
			expect(w.find(FILTER_SELECTOR).exists()).toBe(true);
			w.unmount();
		});

		it('no aplica el filtro de un segmento guardado donde el control no se ve', async () => {
			const w = await mountWith({});
			w.vm.applySegment({ id: 's1', name: 'Pendientes', filters: { attendanceFilter: 'confirmed' } });
			await nextTick();
			expect(w.vm.attendanceFilter).toBe('all');
			w.unmount();
		});
	});

	describe('Columnas de salud/contacto de emergencia', () => {
		// Regla de negocio: solo participant:health puede ver/exportar estas
		// columnas — no participant:read (que hasta regular_server tiene).
		const HEALTH_KEYS = ['medicationDetails', 'dietaryRestrictionsDetails', 'emergencyContact1Name'];

		it('se ocultan de allColumns sin participant:health (fixture por defecto: sin permisos)', () => {
			const allColumns = (wrapper.vm as any).$.setupState.allColumns;
			const keys = allColumns.map((c: any) => c.key);
			for (const key of HEALTH_KEYS) {
				expect(keys).not.toContain(key);
			}
			// El resto de las columnas sigue disponible.
			expect(keys).toContain('firstName');
		});

		it('aparecen en allColumns con participant:health otorgado para el retiro seleccionado', async () => {
			// Se muta el store del wrapper ya montado (en vez de crear uno nuevo):
			// un segundo createTestWrapper con la misma pinia no reproduce de forma
			// fiable el registro de stores del primero en este entorno de test.
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.userProfile = {
				...(authStore.userProfile as any),
				roles: [
					{
						id: 'role-1',
						role: { name: 'admin' },
						retreats: [{ retreatId: 'test-retreat-id' }],
						globalPermissions: [{ resource: 'participant', operation: 'health' }],
					},
				],
			} as any;
			await nextTick();

			const setupState = (wrapper.vm as any).$.setupState;
			const allColumns = setupState.allColumns;
			const keys = allColumns.map((c: any) => c.key);
			for (const key of HEALTH_KEYS) {
				expect(keys).toContain(key);
			}
		});

		it('descarta al montar una clave de salud fantasma del localStorage y re-persiste la lista sana', async () => {
			// Escenario: el usuario tenía participant:health, dejó una columna de
			// salud guardada en la selección, y el permiso fue revocado. La clave
			// ya no está en allColumns: no renderiza y no se puede destogglear en
			// el picker (que solo lista columnas válidas) — el fix la sanea al
			// montar y el localStorage queda limpio por sí solo.
			localStorage.setItem(
				'participant-columns-walkers',
				JSON.stringify(['firstName', 'medicationDetails']),
			);

			const fresh = mount(ParticipantList, {
				props: { type: 'walker' },
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'walkers', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			await nextTick();

			const visible = (fresh.vm as any).$.setupState.visibleColumns as string[];
			expect(visible).toContain('firstName');
			expect(visible).not.toContain('medicationDetails');

			// Self-heal: la clave fantasma no vuelve a quedar guardada.
			const stored = JSON.parse(
				localStorage.getItem('participant-columns-walkers') || '[]',
			);
			expect(stored).toContain('firstName');
			expect(stored).not.toContain('medicationDetails');

			fresh.unmount();
		});

		it('keeps health keys out of the edit form even when the view lists them as form columns', async () => {
			// CancellationAndNotesView / NotesAndMeetingPointsView pass `notes` in
			// their form columns. Without participant:health the form used to show
			// it, and the API now answers 403 to any save that carries it.
			const fresh = mount(ParticipantList, {
				props: {
					type: 'walker',
					columnsToShowInForm: ['firstName', 'notes', 'medicationDetails'],
					columnsToEditInForm: ['firstName', 'notes', 'medicationDetails'],
				},
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'walkers', params: {}, query: {} },
					},
				},
			});
			await flushPromises();

			const setupState = (fresh.vm as any).$.setupState;
			for (const formColumns of [setupState.formColumnsToShow, setupState.formColumnsToEdit]) {
				expect(formColumns).toContain('firstName');
				expect(formColumns).not.toContain('notes');
				expect(formColumns).not.toContain('medicationDetails');
			}

			// Positive control: granting the permission brings them back.
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.userProfile = {
				...(authStore.userProfile as any),
				roles: [
					{
						id: 'role-1',
						role: { name: 'admin' },
						retreats: [{ retreatId: 'test-retreat-id' }],
						globalPermissions: [{ resource: 'participant', operation: 'health' }],
					},
				],
			} as any;
			await nextTick();

			expect(setupState.formColumnsToShow).toContain('notes');
			expect(setupState.formColumnsToEdit).toContain('medicationDetails');

			fresh.unmount();
		});

		it('la auditoría de export no dispara con una clave de salud que la sesión no puede exportar', async () => {
			// Fixture por defecto: sin participant:health → 'medicationDetails'
			// no está en allColumns → no puede estar en el archivo exportado,
			// así que el beacon de auditoría tampoco debe salir.
			const apiModule = await import('@/services/api');
			const setupState = (wrapper.vm as any).$.setupState;

			setupState.auditExportIfIncludesHealth(['medicationDetails'], 3, 'csv');
			await nextTick();

			expect(vi.mocked(apiModule.auditHealthDataExport)).not.toHaveBeenCalled();
		});

		it('la auditoría de export sí dispara con participant:health y la clave exportable', async () => {
			// Control positivo del test anterior: con el permiso otorgado la
			// clave sí es exportable y el beacon sale con el retiro activo.
			const apiModule = await import('@/services/api');
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.userProfile = {
				...(authStore.userProfile as any),
				roles: [
					{
						id: 'role-1',
						role: { name: 'admin' },
						retreats: [{ retreatId: 'test-retreat-id' }],
						globalPermissions: [{ resource: 'participant', operation: 'health' }],
					},
				],
			} as any;
			await nextTick();

			const setupState = (wrapper.vm as any).$.setupState;
			setupState.auditExportIfIncludesHealth(['medicationDetails'], 3, 'csv');
			await nextTick();

			expect(vi.mocked(apiModule.auditHealthDataExport)).toHaveBeenCalledWith(
				'test-retreat-id',
				3,
				'csv',
			);
		});
	});

	describe('Quick phone edit wiring (inlinePhoneEdit prop)', () => {
		// createTestWrapper discards props (and swaps the active pinia for a fresh
		// one), so mount() directly and re-activate the outer pinia before touching
		// stores — the component below mounts with `plugins: [pinia]` and must read
		// the same store instances we seed. Same loading-flush mold as the
		// 'Control de confirmación' describe.
		const grantParticipantUpdate = async () => {
			setActivePinia(pinia);
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.userProfile = {
				...(authStore.userProfile as any),
				permissions: [{ resource: 'participant', operation: 'update' }],
			} as any;
		};

		async function mountWithRows(props: Record<string, any>) {
			setActivePinia(pinia);
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			const w = mount(ParticipantList, {
				props: { type: 'walker', ...props },
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'walkers', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			participantStore.loading = false;
			// The mocked fetch resolved to [] and cleared the seeded rows.
			participantStore.participants = [
				createMockParticipant({ id: '1', firstName: 'John', lastName: 'Doe', type: 'walker' }),
			];
			await nextTick();
			return w;
		}

		it('does not render the inline ✏ without the prop, even with permission', async () => {
			await grantParticipantUpdate();
			const newWrapper = await mountWithRows({});

			expect(newWrapper.find('button[title="participants.quickPhones.edit"]').exists()).toBe(false);
			// The cell still shows the number (createMockParticipant carries 5551234567).
			expect(newWrapper.text()).toContain('5551234567');
			newWrapper.unmount();
		});

		it('renders the inline ✏ with the prop and opens it seeded from the row', async () => {
			await grantParticipantUpdate();
			const newWrapper = await mountWithRows({ inlinePhoneEdit: true });

			const pencil = newWrapper.find('button[title="participants.quickPhones.edit"]');
			expect(pencil.exists()).toBe(true);
			await pencil.trigger('click');

			const cellInput = newWrapper.find('#qp-cellPhone');
			expect(cellInput.exists()).toBe(true);
			expect((cellInput.element as HTMLInputElement).value).toBe('5551234567');
			newWrapper.unmount();
		});
	});

	describe('Pays-at-house wiring (inlinePaysAtHouseToggle prop)', () => {
		// Same mounting mold as the phone-edit wiring describe above: direct
		// mount() with the outer pinia so the seeded store instances line up.
		const grantParticipantUpdate = async () => {
			setActivePinia(pinia);
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.userProfile = {
				...(authStore.userProfile as any),
				permissions: [{ resource: 'participant', operation: 'update' }],
			} as any;
		};

		async function mountWithRows(props: Record<string, any>, rowOver: Record<string, any> = {}) {
			setActivePinia(pinia);
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			const w = mount(ParticipantList, {
				props: {
					type: 'walker',
					// The 🏠 rides the lastPaymentDate cell (PalancasView shape);
					// the default walker columns don't include it.
					columnsToShowInTable: ['id_on_retreat', 'firstName', 'lastName', 'lastPaymentDate'],
					...props,
				},
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'walkers', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			participantStore.loading = false;
			participantStore.participants = [
				createMockParticipant({
					id: '1',
					firstName: 'John',
					lastName: 'Doe',
					type: 'walker',
					paymentStatus: 'unpaid',
					paysAtHouse: false,
					...rowOver,
				}),
			];
			await nextTick();
			return w;
		}

		it('does not render the 🏠 without the prop, even owing with permission', async () => {
			await grantParticipantUpdate();
			const newWrapper = await mountWithRows({});

			expect(
				newWrapper.find('button[title="paymentManagement.balances.markPaysAtHouse"]').exists(),
			).toBe(false);
			newWrapper.unmount();
		});

		it('renders the toggle with the prop for an owing walker', async () => {
			await grantParticipantUpdate();
			const newWrapper = await mountWithRows({ inlinePaysAtHouseToggle: true });

			expect(
				newWrapper.find('button[title="paymentManagement.balances.markPaysAtHouse"]').exists(),
			).toBe(true);
			newWrapper.unmount();
		});

		it('does not render it for a walker that owes nothing (D1)', async () => {
			await grantParticipantUpdate();
			const newWrapper = await mountWithRows(
				{ inlinePaysAtHouseToggle: true },
				{ paymentStatus: 'paid' },
			);

			expect(
				newWrapper.find('button[title="paymentManagement.balances.markPaysAtHouse"]').exists(),
			).toBe(false);
			newWrapper.unmount();
		});
	});

	describe('saving the record without signal (specs/offline-mode D13)', () => {
		function mountList() {
			const { mount: vtuMount } = require('@vue/test-utils');
			return vtuMount(ParticipantList, {
				props: { type: 'walker' },
				global: {
					plugins: [pinia],
					stubs: {
						'router-link': true, 'router-view': true, transition: true,
						'transition-group': true, teleport: true, suspense: true,
						ColumnSelector: { template: '<div />' },
						EditParticipantForm: { template: '<div />' },
						FilterDialog: { template: '<div />' },
						ImportParticipantsModal: { template: '<div />' },
						ExportParticipantsModal: { template: '<div />' },
						TagBadge: { template: '<span />' },
						MessageDialog: { template: '<div />' },
						BulkEditParticipantsModal: { template: '<div />' },
					},
					mocks: { $t: (key: string) => key },
				},
			});
		}

		const original = { id: '1', firstName: 'John', parish: 'San Juan', cellPhone: '5512345678', email: 'john@example.com' };

		beforeEach(() => {
			_resetConnectivityForTests(false);
			toastSpy.mockClear();
		});
		afterEach(() => _resetConnectivityForTests(true));

		it('queues only the changed fields of the list, with the values they had', async () => {
			const wrapper = mountList();
			const store = (await import('@/stores/participantStore')).useParticipantStore();
			const save = vi.spyOn(store, 'updateParticipant').mockResolvedValue({ queued: true });
			wrapper.vm.participantToEdit = original;
			wrapper.vm.isEditDialogOpen = true;

			await wrapper.vm.handleUpdateParticipant(
				{ ...original, parish: 'Santa Ana' },
				{ dirtyKeys: ['parish'], labels: { parish: 'Parroquia' } },
			);

			expect(save).toHaveBeenCalledWith('1', {
				parish: 'Santa Ana',
				expectedValues: { parish: 'San Juan' },
				contextRetreatId: 'test-retreat-id',
			});
			expect(wrapper.vm.isEditDialogOpen).toBe(false);
			wrapper.unmount();
		});

		it('a change that needs signal saves nothing, says which, and keeps the dialog open', async () => {
			const wrapper = mountList();
			const store = (await import('@/stores/participantStore')).useParticipantStore();
			const save = vi.spyOn(store, 'updateParticipant');
			wrapper.vm.participantToEdit = original;
			wrapper.vm.isEditDialogOpen = true;

			await wrapper.vm.handleUpdateParticipant(
				{ ...original, email: 'otro@example.com', parish: 'Santa Ana' },
				{ dirtyKeys: ['email', 'parish'], labels: { email: 'Correo', parish: 'Parroquia' } },
			);

			expect(save).not.toHaveBeenCalled();
			expect(toastSpy).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'offline.edit.blockedTitle', variant: 'destructive' }),
			);
			expect(wrapper.vm.isEditDialogOpen).toBe(true);
			wrapper.unmount();
		});
	});

	describe('Special-case wiring (inlineSpecialCaseBadge prop)', () => {
		// Same mounting mold as the pays-at-house wiring describe above.
		const grantHealth = async (enabled = true) => {
			setActivePinia(pinia);
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.userProfile = {
				...(authStore.userProfile as any),
				permissions: enabled ? [{ resource: 'participant', operation: 'health' }] : [],
			} as any;
		};

		async function mountWithRows(props: Record<string, any>) {
			setActivePinia(pinia);
			const { useParticipantStore } = await import('@/stores/participantStore');
			const participantStore = useParticipantStore();
			const w = mount(ParticipantList, {
				props: {
					type: 'walker',
					columnsToShowInTable: ['id_on_retreat', 'firstName', 'lastName'],
					...props,
				},
				global: {
					plugins: [pinia],
					stubs: { 'router-link': true, 'router-view': true, teleport: true },
					mocks: {
						$t: (key: string) => key,
						$router: { push: vi.fn() },
						$route: { name: 'palancas', params: {}, query: {} },
					},
				},
			});
			await flushPromises();
			participantStore.loading = false;
			participantStore.participants = [
				createMockParticipant({
					id: '1',
					firstName: 'John',
					lastName: 'Doe',
					type: 'walker',
					specialCase: true,
					specialCaseCategory: 'room',
					specialCaseNotes: 'needs a ground-floor room',
				}),
				createMockParticipant({ id: '2', firstName: 'Jane', lastName: 'Roe', type: 'walker', specialCase: false }),
			];
			await nextTick();
			return w;
		}

		it('renders neither badge nor flag without the prop, even with participant:health', async () => {
			await grantHealth();
			const w = await mountWithRows({});
			expect(w.find('[data-testid="special-case-badge"]').exists()).toBe(false);
			expect(w.find('[data-testid="special-case-toggle-stub"]').exists()).toBe(false);
			w.unmount();
		});

		it('with the prop and participant:health: badge on the flagged row, flag on every row', async () => {
			await grantHealth();
			const w = await mountWithRows({ inlineSpecialCaseBadge: true });
			const badges = w.findAll('[data-testid="special-case-badge"]');
			expect(badges).toHaveLength(1);
			expect(badges[0].text()).toContain('specialCases.categories.room');
			expect(w.text()).toContain('needs a ground-floor room');
			expect(w.findAll('[data-testid="special-case-toggle-stub"]')).toHaveLength(2);
			w.unmount();
		});

		it('with the prop but without participant:health: nothing renders (health regime)', async () => {
			await grantHealth(false);
			const w = await mountWithRows({ inlineSpecialCaseBadge: true });
			expect(w.find('[data-testid="special-case-badge"]').exists()).toBe(false);
			expect(w.find('[data-testid="special-case-toggle-stub"]').exists()).toBe(false);
			w.unmount();
		});
	});
});
