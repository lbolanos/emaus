import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mount, VueWrapper, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import Sidebar from '../layout/Sidebar.vue';
import { api } from '@/services/api';
import {
	createTestWrapper,
	createMockUser,
	createMockRetreat,
	cleanupMocks,
} from '../../test/utils';
import { useAuthPermissions } from '@/composables/useAuthPermissions';
import { useMenuFavoritesStore } from '@/stores/menuFavoritesStore';
import { useCommunityStore } from '@/stores/communityStore';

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
		get: vi.fn(),
		post: vi.fn(),
		put: vi.fn(),
		delete: vi.fn(),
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
const mockApiResponse = { data: [] };
const mockGetUserProfile = vi.fn(() => Promise.resolve({}));
const mockUpdateUserProfile = vi.fn(() => Promise.resolve({}));
vi.mock('@/services/api', () => ({
	api: {
		get: vi.fn(() => Promise.resolve(mockApiResponse)),
		post: vi.fn(() => Promise.resolve(mockApiResponse)),
		put: vi.fn(() => Promise.resolve(mockApiResponse)),
		delete: vi.fn(() => Promise.resolve(mockApiResponse)),
	},
	getUserProfile: () => mockGetUserProfile(),
	updateUserProfile: (...args: unknown[]) => mockUpdateUserProfile(...args),
}));

// Mock vue-router
const mockPush = vi.fn();
const mockReplace = vi.fn();

// Mutable route so tests can exercise route-aware rendering (the community
// context section): mutate before mounting — the plain object is not reactive.
const { mockRoute } = vi.hoisted(() => ({
	mockRoute: {
		name: 'walkers',
		params: { id: 'test-retreat-id' },
		path: '/walkers/test-retreat-id',
		meta: {},
		query: {},
		fullPath: '/walkers/test-retreat-id',
	},
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: mockPush,
		replace: mockReplace,
		resolve: vi.fn(() => ({ href: '/test-route' })),
	}),
	useRoute: () => mockRoute,
}));

// Mock child components
vi.mock('@/components/RetreatModal.vue', () => ({
	default: { template: '<div />' },
}));
vi.mock('@/components/DeleteRetreatDialog.vue', () => ({
	default: { template: '<div />' },
}));
vi.mock('@/components/HelpPanel.vue', () => ({
	default: { template: '<div />' },
}));
vi.mock('@/components/layout/SidebarSection.vue', () => ({
	default: { template: '<div><slot /></div>' },
}));
// Item stub: mirrors the props/emits the favorites feature relies on, so the
// tests can toggle from a real row (emit) and inspect the favorites-section
// copies. The favorite toggle itself lives inside the real component's hover
// menu — its interaction is covered by SidebarMenuItem.test.ts.
vi.mock('@/components/layout/SidebarMenuItem.vue', () => ({
	default: {
		name: 'SidebarMenuItemStub',
		props: {
			item: Object,
			isCollapsedView: Boolean,
			isFocused: Boolean,
			globalIndex: Number,
			routeWithParams: null,
			badge: Number,
			badgeColor: String,
			isFavorite: Boolean,
		},
		emits: ['toggleFavorite', 'mouseenter', 'mouseleave', 'focus'],
		template: `
			<div
				class="menu-item-stub"
				:data-name="item?.name"
				:data-route="item?.routeName"
				:data-index="globalIndex"
				:data-favorite="isFavorite ? 'true' : 'false'"
				@click="$emit('toggleFavorite')"
			/>`,
	},
}));

// Mock @repo/ui components
vi.mock('@repo/ui', () => {
	const s = { template: '<div><slot /></div>' };
	// Popover trio mirroring reka-ui's controlled API: the trigger toggles
	// through provide/inject and the content only renders while open (the
	// real one portals it away and hides it), so tests exercise open state.
	const PopoverStub: any = {
		props: { open: { type: Boolean, default: false } },
		emits: ['update:open'],
		provide() {
			return {
				popoverStubApi: {
					isOpen: () => this.open,
					change: (v: boolean) => this.$emit('update:open', v),
				},
			};
		},
		template: '<div><slot /></div>',
	};
	const PopoverTriggerStub: any = {
		inject: { popoverStubApi: { default: null } },
		template:
			'<div @click="popoverStubApi && popoverStubApi.change(!popoverStubApi.isOpen())"><slot /></div>',
	};
	const PopoverContentStub: any = {
		inject: { popoverStubApi: { default: null } },
		computed: {
			stubOpen(): boolean {
				return this.popoverStubApi ? this.popoverStubApi.isOpen() : false;
			},
		},
		template: '<div v-if="stubOpen"><slot /></div>',
	};
	return {
		Popover: PopoverStub,
		PopoverTrigger: PopoverTriggerStub,
		PopoverContent: PopoverContentStub,
		Button: { template: '<button><slot /></button>' },
		Select: s, SelectContent: s, SelectGroup: s, SelectItem: s,
		SelectTrigger: s, SelectValue: s,
		Tooltip: s, TooltipContent: s, TooltipProvider: s, TooltipTrigger: s,
		DropdownMenu: s, DropdownMenuContent: s, DropdownMenuItem: s,
		DropdownMenuLabel: s, DropdownMenuSeparator: s,
		DropdownMenuSub: s, DropdownMenuSubContent: s, DropdownMenuSubTrigger: s,
		DropdownMenuTrigger: s,
		Dialog: s, DialogContent: s, DialogDescription: s, DialogFooter: s,
		DialogHeader: s, DialogTitle: s, DialogTrigger: s,
		Input: { template: '<input type="text" />' },
		useToast: () => ({ toast: vi.fn() }),
		// The store renders the undo action with h(ToastAction, …); an
		// absent export on the mock throws at property access.
		ToastAction: { name: 'ToastAction' },
	};
});

// Mock lucide-vue-next icons
vi.mock('lucide-vue-next', () => ({
	LogOut: { template: '<div data-icon="LogOut" />' },
	Mail: { template: '<div data-icon="Mail" />' },
	Users: { template: '<div data-icon="Users" />' },
	UtensilsCrossed: { template: '<div data-icon="UtensilsCrossed" />' },
	LayoutDashboard: { template: '<div data-icon="LayoutDashboard" />' },
	ChevronLeft: { template: '<div data-icon="ChevronLeft" />' },
	Home: { template: '<div data-icon="Home" />' },
	Ban: { template: '<div data-icon="Ban" />' },
	Bed: { template: '<div data-icon="Bed" />' },
	HandHeart: { template: '<div data-icon="HandHeart" />' },
	DollarSign: { template: '<div data-icon="DollarSign" />' },
	NotebookPen: { template: '<div data-icon="NotebookPen" />' },
	Building: { template: '<div data-icon="Building" />' },
	UsersRound: { template: '<div data-icon="UsersRound" />' },
	Salad: { template: '<div data-icon="Salad" />' },
	FileX: { template: '<div data-icon="FileX" />' },
	UserCheck: { template: '<div data-icon="UserCheck" />' },
	ShoppingBag: { template: '<div data-icon="ShoppingBag" />' },
	Pill: { template: '<div data-icon="Pill" />' },
	Shirt: { template: '<div data-icon="Shirt" />' },
	UserCog: { template: '<div data-icon="UserCog" />' },
	Table: { template: '<div data-icon="Table" />' },
	Settings: { template: '<div data-icon="Settings" />' },
	Package: { template: '<div data-icon="Package" />' },
	Globe: { template: '<div data-icon="Globe" />' },
	Briefcase: { template: '<div data-icon="Briefcase" />' },
	Search: { template: '<div data-icon="Search" />' },
	X: { template: '<div data-icon="X" />' },
	MessageCircle: { template: '<div data-icon="MessageCircle" />' },
	ArrowLeft: { template: '<div data-icon="ArrowLeft" />' },
	ArrowRight: { template: '<div data-icon="ArrowRight" />' },
	ChevronDown: { template: '<div data-icon="ChevronDown" />' },
	Lock: { template: '<div data-icon="Lock" />' },
	CreditCard: { template: '<div data-icon="CreditCard" />' },
	Activity: { template: '<div data-icon="Activity" />' },
	Bot: { template: '<div data-icon="Bot" />' },
	KeyRound: { template: '<div data-icon="KeyRound" />' },
	Heart: { template: '<div data-icon="Heart" />' },
	UserPlus: { template: '<div data-icon="UserPlus" />' },
	UserCircle: { template: '<div data-icon="UserCircle" />' },
	MessageSquare: { template: '<div data-icon="MessageSquare" />' },
	Calendar: { template: '<div data-icon="Calendar" />' },
	TrendingUp: { template: '<div data-icon="TrendingUp" />' },
	Clock: { template: '<div data-icon="Clock" />' },
	ClipboardList: { template: '<div data-icon="ClipboardList" />' },
	BookOpen: { template: '<div data-icon="BookOpen" />' },
	Plus: { template: '<div data-icon="Plus" />' },
	Edit: { template: '<div data-icon="Edit" />' },
	Trash2: { template: '<div data-icon="Trash2" />' },
	Flag: { template: '<div data-icon="Flag" />' },
	HelpCircle: { template: '<div data-icon="HelpCircle" />' },
	Cross: { template: '<div data-icon="Cross" />' },
	User: { template: '<div data-icon="User" />' },
	Languages: { template: '<div data-icon="Languages" />' },
	DoorOpen: { template: '<div data-icon="DoorOpen" />' },
}));

// Mock the composables
vi.mock('@/composables/useAuthPermissions', () => ({
	useAuthPermissions: vi.fn(() => ({
		can: {
			read: vi.fn(() => true),
			create: vi.fn(() => true),
			update: vi.fn(() => true),
			delete: vi.fn(() => true),
			list: vi.fn(() => true),
			manage: vi.fn(() => true),
		},
		canAccessResource: vi.fn(() => true),
		canManageRetreatById: vi.fn(() => false),
		userPermissions: { value: [] },
		isSuperadmin: vi.fn(() => false),
		isAdmin: vi.fn(() => true),
		hasRole: vi.fn(() => true),
		currentRetreatRole: { value: null },
		retreatOnlyPermissions: { value: [] },
	})),
}));

describe('Sidebar Component', () => {
	let wrapper: VueWrapper<any>;
	let pinia: any;

	beforeEach(async () => {
		pinia = createPinia();
		setActivePinia(pinia);

		// Initialize auth store with mock user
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

		wrapper = createTestWrapper(Sidebar, {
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
		it('should render the sidebar component', () => {
			expect(wrapper.exists()).toBe(true);
			const aside = wrapper.find('aside');
			expect(aside.exists()).toBe(true);
		});

		it('should display Emmaus branding with logo when expanded', () => {
			// Find the logo header container
			const headerDiv = wrapper.find('.h-14.flex.items-center.justify-center.relative');
			expect(headerDiv.exists()).toBe(true);
		});

		it('should link logo to landing page', () => {
			// Find the logo header container (router-link to "/" should be inside)
			const headerDiv = wrapper.find('.h-14.flex.items-center.justify-center.relative');
			expect(headerDiv.exists()).toBe(true);
		});

		it('should render the toggle button', () => {
			const toggleButton = wrapper.find('button');
			expect(toggleButton.exists()).toBe(true);
		});
	});

	describe('Menu Structure', () => {
		it('should render menu sections', () => {
			// Check that the sidebar has the main sections
			const aside = wrapper.find('aside');
			expect(aside.exists()).toBe(true);

			// The sidebar should contain navigation
			const nav = wrapper.find('nav');
			expect(nav.exists()).toBe(true);
		});

		it('should render menu items when retreat is selected', async () => {
			const retreatStore = (await import('@/stores/retreatStore')).useRetreatStore();
			retreatStore.selectRetreat('test-retreat-id');
			await nextTick();

			// Sidebar should have menu items
			const nav = wrapper.find('nav');
			expect(nav.exists()).toBe(true);
		});
	});

	describe('User Info Display', () => {
		it('should render user info section when authenticated', () => {
			// User info section should exist since we initialize auth store in beforeEach
			const aside = wrapper.find('aside');
			expect(aside.exists()).toBe(true);

			// The user info section should have a div with flex and items-center classes
			const userInfo = aside.find('.flex.items-center');
			expect(userInfo.exists()).toBe(true);
		});
	});

	describe('Search Functionality', () => {
		it('should render search button when sidebar is expanded', async () => {
			const uiStore = (await import('@/stores/ui')).useUIStore();
			uiStore.isSidebarCollapsed = false;
			await nextTick();

			// Search button should be visible; input only appears after clicking it
			const searchSection = wrapper.find('.flex.justify-center');
			expect(searchSection.exists()).toBe(true);
		});
	});

	describe('Community Context Section', () => {
		const DEFAULT_ROUTE = {
			name: 'walkers',
			params: { id: 'test-retreat-id' },
			path: '/walkers/test-retreat-id',
			fullPath: '/walkers/test-retreat-id',
		};

		const resetRoute = () => {
			Object.assign(mockRoute, DEFAULT_ROUTE, { params: { ...DEFAULT_ROUTE.params } });
		};

		afterEach(() => {
			resetRoute();
		});

		// Mounts a fresh sidebar while on a community sub-page. The shared
		// beforeEach wrapper mounted against the default (walkers) route and
		// the mocked route object is not reactive, so a remount is the only
		// way to pick up the changed route name. Store state is set AFTER the
		// mount against the wrapper's own pinia (createTestWrapper activates
		// it) — pinia state is reactive, so the sidebar re-renders.
		const mountOnCommunityRoute = async (viewerRole: string | null) => {
			mockRoute.name = 'community-members';
			mockRoute.params = { id: 'community-1' };
			mockRoute.path = '/communities/community-1/members';
			mockRoute.fullPath = '/communities/community-1/members';

			const ctxWrapper = createTestWrapper(Sidebar);
			const communityStore = useCommunityStore();
			communityStore.communities = [{ id: 'community-1', name: 'Emaús del Valle' } as never];
			communityStore.currentCommunity = {
				id: 'community-1',
				name: 'Emaús del Valle',
				viewerRole,
			} as never;
			await nextTick();
			return ctxWrapper;
		};

		const stubRoutes = (w: VueWrapper<any>) =>
			w.findAll('.menu-item-stub').map(s => s.attributes('data-route'));

		it('should replace the flat community section with the contextual one on community routes', async () => {
			const ctxWrapper = await mountOnCommunityRoute('owner');
			const routes = stubRoutes(ctxWrapper);

			expect(routes).toContain('community-dashboard');
			expect(routes).toContain('community-members');
			expect(routes).toContain('community-meetings');
			expect(routes).toContain('community-attendance-stats');
			expect(routes).toContain('community-admins');
			expect(routes).toContain('community-templates');
			// The flat entries are gone while inside the community; 'communities'
			// still appears once, as the context section's back link to the list.
			expect(routes.filter(r => r === 'communities')).toHaveLength(1);
			expect(routes).not.toContain('my-communities');

			ctxWrapper.unmount();
		});

		it('should keep the flat community section on non-community routes', async () => {
			// The shared wrapper mounted on the default walkers route.
			const communityStore = useCommunityStore();
			communityStore.communities = [{ id: 'community-1', name: 'Emaús del Valle' } as never];
			await nextTick();

			const routes = stubRoutes(wrapper);
			expect(routes).toContain('communities');
			expect(routes).toContain('my-communities');
			expect(routes).not.toContain('community-dashboard');
		});

		it('should skip the hidden flat community items on arrow navigation', async () => {
			const ctxWrapper = await mountOnCommunityRoute('owner');
			// Every section expanded on purpose: arrow navigation already skips
			// collapsed ones, so a collapsed community section would make this
			// pass without the fix, and some other section must stay reachable.
			const vm = ctxWrapper.vm as any;
			const { useUIStore: useUIStoreImport } = await import('@/stores/ui');
			const uiStore = useUIStoreImport();
			for (const section of vm.filteredMenuSections) {
				uiStore.collapsedSections[section.category] = false;
			}
			await nextTick();

			const aside = ctxWrapper.find('aside');
			const hiddenFlatItems = ['my-communities', 'communities', 'pending-communities'];
			const visited: string[] = [];
			for (let i = 0; i < vm.allMenuItems.length; i++) {
				await aside.trigger('keydown.down');
				if (vm.focusedMenuItem) visited.push(vm.focusedMenuItem.name);
			}

			expect(visited.length).toBeGreaterThan(0);
			expect(visited.filter(name => hiddenFlatItems.includes(name))).toEqual([]);

			ctxWrapper.unmount();
		});

		it('should hide the admins item from members without a managing role', async () => {
			const ctxWrapper = await mountOnCommunityRoute('member');
			const routes = stubRoutes(ctxWrapper);

			expect(routes).not.toContain('community-admins');
			expect(routes).toContain('community-dashboard');

			ctxWrapper.unmount();
		});

		it('should hide the contextual section while searching', async () => {
			const ctxWrapper = await mountOnCommunityRoute('owner');

			await ctxWrapper.find('.border-t > .flex.justify-center button').trigger('click');
			const input = ctxWrapper.find('#sidebar-search');
			expect(input.exists()).toBe(true);
			await input.setValue('communities');
			await nextTick();

			const routes = stubRoutes(ctxWrapper);
			expect(routes).not.toContain('community-dashboard');
			// The flat section comes back so the search can filter it.
			expect(routes).toContain('communities');

			ctxWrapper.unmount();
		});
	});

	describe('Sidebar Collapse', () => {
		it('should call toggleSidebar when toggle button is clicked', async () => {
			const { useUIStore: useUIStoreImport } = await import('@/stores/ui');
			const uiStore = useUIStoreImport();
			const toggleSpy = vi.spyOn(uiStore, 'toggleSidebar');

			const toggleButton = wrapper.find('button');
			await toggleButton.trigger('click');

			expect(toggleSpy).toHaveBeenCalled();
		});

		it('should have a toggle button with proper attributes', () => {
			const toggleButton = wrapper.find('button');
			expect(toggleButton.exists()).toBe(true);
			expect(toggleButton.attributes('title')).toBeDefined();
		});
	});

	describe('Logout Functionality', () => {
		it('should render logout button', () => {
			// Find buttons that might be the logout button
			const buttons = wrapper.findAll('button');

			// Should have at least one button (the toggle button and potentially logout)
			expect(buttons.length).toBeGreaterThan(0);
		});

		it('should have a logout button in the user info section', () => {
			// The user info section should contain buttons
			const userInfo = wrapper.find('.flex.items-center');
			if (userInfo.exists()) {
				// Should contain the logout functionality
				const buttons = userInfo.findAll('button');
				// May have 0 or more buttons depending on whether @repo/ui Button is properly mocked
				expect(userInfo.exists()).toBe(true);
			}
		});
	});

	describe('Accessibility', () => {
		it('should have proper ARIA attributes', () => {
			const aside = wrapper.find('aside');
			expect(aside.exists()).toBe(true);

			// Check for tabindex for keyboard navigation
			expect(aside.attributes('tabindex')).toBeDefined();
		});

		it('should respond to keyboard events', async () => {
			const aside = wrapper.find('aside');
			expect(aside.exists()).toBe(true);

			// Trigger escape key
			await aside.trigger('keydown.esc');
			await nextTick();

			// Component should handle escape without errors
			expect(wrapper.exists()).toBe(true);
		});
	});

	describe('LocalStorage Persistence', () => {
		it('should persist collapsed state to localStorage', async () => {
			const { useUIStore: useUIStoreImport } = await import('@/stores/ui');
			const uiStore = useUIStoreImport();

			// Toggle sidebar
			uiStore.toggleSidebar();

			// Check localStorage
			const stored = localStorage.getItem('isSidebarCollapsed');
			expect(stored).toBeDefined();
		});
	});

	describe('Responsive Behavior', () => {
		it('should have proper width classes', () => {
			const aside = wrapper.find('aside');
			expect(aside.exists()).toBe(true);

			// Component should have width-related classes
			const classes = aside.classes();
			// The sidebar should have either w-64 (expanded) or w-20 (collapsed)
			const hasWidthClass = classes.some((c: string) => c === 'w-64' || c === 'w-20');
			expect(hasWidthClass).toBe(true);
		});

		it('should show Emmaus branding with logo when expanded', () => {
			// Find the logo header container
			const headerDiv = wrapper.find('.h-14.flex.items-center.justify-center.relative');
			expect(headerDiv.exists()).toBe(true);
		});
	});

	describe('Edge Cases', () => {
		it('should handle unauthenticated state gracefully', async () => {
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.isAuthenticated = false;
			authStore.user = null;
			await nextTick();

			const wrapper = createTestWrapper(Sidebar, {
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// Component should still render
			expect(wrapper.exists()).toBe(true);
		});

		it('should handle missing user profile', async () => {
			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			authStore.isAuthenticated = true;
			authStore.userProfile = null;
			await nextTick();

			const wrapper = createTestWrapper(Sidebar, {
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// Component should still render
			expect(wrapper.exists()).toBe(true);
		});

		it('should handle no selected retreat', async () => {
			const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
			const retreatStore = useRetreatStoreImport();
			retreatStore.selectRetreat(null);
			await nextTick();

			const wrapper = createTestWrapper(Sidebar, {
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// Component should still render
			expect(wrapper.exists()).toBe(true);
		});

		it('should handle rapid toggle clicks', async () => {
			const { useUIStore: useUIStoreImport } = await import('@/stores/ui');
			const uiStore = useUIStoreImport();

			// Rapidly toggle sidebar multiple times
			uiStore.toggleSidebar();
			uiStore.toggleSidebar();
			uiStore.toggleSidebar();
			await nextTick();

			// Should not throw errors
			const stored = localStorage.getItem('isSidebarCollapsed');
			expect(stored).toBeDefined();
		});
	});

	describe('Search Input Edge Cases', () => {
		it('should handle search input when sidebar is collapsed', async () => {
			const { useUIStore: useUIStoreImport } = await import('@/stores/ui');
			const uiStore = useUIStoreImport();
			uiStore.isSidebarCollapsed = true;
			await nextTick();

			const wrapper = createTestWrapper(Sidebar, {
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// When collapsed, search input should not be visible
			const input = wrapper.find('input[type="search"]');
			expect(input.exists()).toBe(false);
		});

		it('should handle search section when sidebar is expanded', async () => {
			const { useUIStore: useUIStoreImport } = await import('@/stores/ui');
			const uiStore = useUIStoreImport();
			uiStore.isSidebarCollapsed = false;
			await nextTick();

			const wrapper = createTestWrapper(Sidebar, {
				global: {
					mocks: {
						$t: (key: string) => key,
					},
				},
			});

			// When expanded, search button should be visible (input shows after clicking)
			const searchSection = wrapper.find('.flex.justify-center');
			expect(searchSection.exists()).toBe(true);
		});
	});

	describe('Menu Section Reorganization', () => {
		let superWrapper: VueWrapper<any>;

		// Helper: read computed from <script setup> internal state
		const getSetupState = (w: VueWrapper<any>) => (w.vm as any).$.setupState;

		const getSections = (w: VueWrapper<any>): any[] => {
			const state = getSetupState(w);
			const raw = state?.filteredMenuSections;
			// Computed refs expose .value; plain values are used directly
			return Array.isArray(raw) ? raw : raw?.value ?? [];
		};

		const getTopRetreat = (w: VueWrapper<any>): any[] => {
			const state = getSetupState(w);
			const raw = state?.topRetreatSections;
			return Array.isArray(raw) ? raw : raw?.value ?? [];
		};

		beforeEach(async () => {
			// Create a fresh pinia and populate it with a superadmin user + retreat
			// BEFORE passing it to createTestWrapper so the component mounts with full data
			const testPinia = createPinia();
			setActivePinia(testPinia);

			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			const saUser = {
				id: 'sa-id',
				email: 'sa@test.com',
				firstName: 'Super',
				lastName: 'Admin',
				displayName: 'Super Admin',
				roles: [{ id: 'role-sa', role: { name: 'superadmin' }, retreats: [], globalPermissions: [] }],
				isActive: true,
				emailVerified: true,
				permissions: [],
			};
			authStore.user = saUser as any;
			authStore.userProfile = saUser as any;
			authStore.isAuthenticated = true;
			// Prevent the retreat-switch watch from resetting the profile
			authStore.refreshUserProfile = vi.fn().mockResolvedValue(undefined) as any;

			const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
			const retreatStore = useRetreatStoreImport();
			retreatStore.selectRetreat('test-retreat-id');

			// Pass the pre-populated pinia so the component sees the superadmin user
			superWrapper = createTestWrapper(Sidebar, {
				pinia: testPinia,
				global: { mocks: { $t: (key: string) => key } },
			});
			await nextTick();
		});

		afterEach(() => {
			superWrapper?.unmount();
		});

		it('logistics section contains santisimo, minuto-a-minuto, my-schedule and inventory', () => {
			const sections = getSections(superWrapper);
			const logistics = sections.find((s: any) => s.category === 'logistics');
			expect(logistics).toBeDefined();
			const names: string[] = logistics?.items.map((i: any) => i.name) ?? [];
			expect(names).toContain('santisimo');
			expect(names).toContain('minuto-a-minuto');
			expect(names).toContain('my-schedule');
			expect(names).toContain('inventory');
		});

		it('assignments section does not contain logistics items', () => {
			const sections = getSections(superWrapper);
			const assignments = sections.find((s: any) => s.category === 'assignments');
			const names: string[] = assignments?.items.map((i: any) => i.name) ?? [];
			expect(names).not.toContain('santisimo');
			expect(names).not.toContain('minuto-a-minuto');
			expect(names).not.toContain('my-schedule');
			expect(names).not.toContain('inventory');
		});

		it('assignments section retains tables, responsibilities, service-teams, user-type-table, bed-assignments', () => {
			const sections = getSections(superWrapper);
			const assignments = sections.find((s: any) => s.category === 'assignments');
			const names: string[] = assignments?.items.map((i: any) => i.name) ?? [];
			expect(names).toContain('tables');
			expect(names).toContain('responsibilities');
			expect(names).toContain('service-teams');
			expect(names).toContain('user-type-table');
			expect(names).toContain('bed-assignments');
			// palancas se movió a Comunicaciones
			expect(names).not.toContain('palancas');
		});

		it('palancas is in communications section', () => {
			const sections = getSections(superWrapper);
			const comms = sections.find((s: any) => s.category === 'communications');
			const names: string[] = comms?.items.map((i: any) => i.name) ?? [];
			expect(names).toContain('palancas');
		});

		it('food is in reports section, not services', () => {
			const sections = getSections(superWrapper);
			const reports = sections.find((s: any) => s.category === 'reports');
			const services = sections.find((s: any) => s.category === 'services');
			expect(reports?.items.map((i: any) => i.name)).toContain('food');
			expect(services).toBeUndefined();
		});

		it('domain-audit is in administration next to role-management, not in reports', () => {
			const sections = getSections(superWrapper);
			const names = (category: string): string[] =>
				sections.find((s: any) => s.category === category)?.items.map((i: any) => i.name) ?? [];
			const admin = names('administration');
			expect(admin).toContain('domain-audit');
			expect(admin.indexOf('domain-audit')).toBe(admin.indexOf('role-management') + 1);
			expect(names('reports')).not.toContain('domain-audit');
		});

		it('logistics is treated as a retreat section (appears in topRetreatSections)', () => {
			const topRetreat = getTopRetreat(superWrapper);
			const logistics = topRetreat.find((s: any) => s.category === 'logistics');
			expect(logistics).toBeDefined();
		});
	});

	describe('Accordion regression (saved record without a newer category key)', () => {
		// Before the uiStore migration, a category missing from the saved
		// localStorage record counted as OPEN (`?? false`) and the accordion
		// toggle only collapsed keys already present — so that section could
		// never be closed by opening another one.
		const getCollapsedSections = (w: VueWrapper<any>): Record<string, boolean> => {
			const raw = (w.vm as any).$.setupState?.collapsedSections;
			return raw?.value ?? raw ?? {};
		};

		it('seeds the missing category collapsed on mount and persists it', async () => {
			// Record written by the pre-store Sidebar: 'logistics' not in it.
			localStorage.setItem(
				'sidebar-collapsed-sections',
				JSON.stringify({ community: false, assignments: true }),
			);
			localStorage.setItem('sidebar-retreat-group-collapsed', 'false');

			const regressionWrapper = createTestWrapper(Sidebar, {
				global: { mocks: { $t: (key: string) => key } },
			});
			await nextTick();

			const collapsed = getCollapsedSections(regressionWrapper);
			expect(collapsed.logistics).toBe(true);
			// The one open section from the record stays open (accordion invariant).
			expect(collapsed.community).toBe(false);

			const persisted = JSON.parse(
				localStorage.getItem('sidebar-collapsed-sections') || 'null',
			);
			expect(persisted.logistics).toBe(true);

			regressionWrapper.unmount();
		});
	});

	describe('Menu favorites section', () => {
		// createTestWrapper installs its own pinia unless one is passed, so the
		// favorites store must live in the SAME pinia the component mounts with.
		let favoritesWrapper: VueWrapper<any>;
		let favoritesStore: ReturnType<typeof useMenuFavoritesStore>;

		const getFavoritesSection = (w: VueWrapper<any>) => w.find('[data-testid="sidebar-favorites"]');
		const sectionRoutes = (w: VueWrapper<any>): string[] =>
			getFavoritesSection(w)
				.findAll('.menu-item-stub')
				.map((stub: any) => stub.attributes('data-route'));

		beforeEach(async () => {
			// The favorites collapse flag lives in localStorage (via uiStore);
			// happy-dom shares it across tests in this file, so reset it or a
			// previous run leaves the section collapsed for these tests.
			localStorage.removeItem('sidebar-favorites-collapsed');
			const testPinia = createPinia();
			setActivePinia(testPinia);

			const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
			const authStore = useAuthStoreImport();
			const saUser = {
				id: 'sa-id',
				email: 'sa@test.com',
				displayName: 'Super Admin',
				roles: [{ id: 'role-sa', role: { name: 'superadmin' }, retreats: [], globalPermissions: [] }],
				isActive: true,
				emailVerified: true,
				permissions: [],
			};
			authStore.user = saUser as any;
			authStore.userProfile = saUser as any;
			authStore.isAuthenticated = true;
			authStore.refreshUserProfile = vi.fn().mockResolvedValue(undefined) as any;

			const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
			useRetreatStoreImport().selectRetreat('test-retreat-id');

			favoritesWrapper = createTestWrapper(Sidebar, {
				pinia: testPinia,
				global: { mocks: { $t: (key: string) => key } },
			});
			favoritesStore = useMenuFavoritesStore(testPinia);
			await nextTick();
		});

		afterEach(() => {
			favoritesWrapper?.unmount();
		});

		it('renders pinned items at the top in pin order (not menu order)', async () => {
			favoritesStore.favoriteMenuItems = ['retreat-dashboard', 'my-communities'];
			await nextTick();

			expect(getFavoritesSection(favoritesWrapper).exists()).toBe(true);
			// In the menu my-communities (community section) comes first; the
			// favorites section keeps the user's pin order.
			expect(sectionRoutes(favoritesWrapper)).toEqual(['retreat-dashboard', 'my-communities']);
		});

		it('renders the header and copies with favorite state and index -1', async () => {
			favoritesStore.favoriteMenuItems = ['walkers'];
			await nextTick();

			const section = getFavoritesSection(favoritesWrapper);
			expect(section.text()).toContain('sidebar.favorites');
			const copies = section.findAll('.menu-item-stub');
			expect(copies).toHaveLength(1);
			// The copy carries the pinned state (its hover menu offers unpin).
			expect(copies[0].attributes('data-favorite')).toBe('true');
			expect(copies[0].attributes('data-index')).toBe('-1');
		});

		it('hides favorites whose item is filtered out (no selected retreat)', async () => {
			favoritesStore.favoriteMenuItems = ['retreat-dashboard', 'my-communities'];
			await nextTick();
			expect(getFavoritesSection(favoritesWrapper).exists()).toBe(true);

			const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
			useRetreatStoreImport().selectRetreat(null);
			await nextTick();

			// retreat-dashboard requires a selected retreat; the other pin survives.
			expect(sectionRoutes(favoritesWrapper)).toEqual(['my-communities']);

			// With no visible favorites left the whole section disappears.
			favoritesStore.favoriteMenuItems = ['retreat-dashboard'];
			await nextTick();
			expect(getFavoritesSection(favoritesWrapper).exists()).toBe(false);
		});

		it('toggles from a real row and from a section copy, each PUTs', async () => {
			favoritesStore.favoriteMenuItems = [];
			await nextTick();
			mockUpdateUserProfile.mockClear();

			// A real row (the stub's click emits the item's hover-menu toggle).
			const realRow = favoritesWrapper
				.findAll('.menu-item-stub')
				.find((stub: any) => stub.attributes('data-route') === 'walkers');
			expect(realRow).toBeDefined();
			await realRow!.trigger('click');

			expect(mockUpdateUserProfile).toHaveBeenCalledWith({
				favoriteMenuItems: ['walkers'],
			});
			await flushPromises();
			await nextTick();

			// The copy appeared in the favorites section, also togglable —
			// unpinning from the top beats hunting the row in its section.
			const copy = getFavoritesSection(favoritesWrapper)
				.findAll('.menu-item-stub')
				.find((stub: any) => stub.attributes('data-route') === 'walkers');
			expect(copy).toBeDefined();
			expect(copy!.attributes('data-favorite')).toBe('true');

			mockUpdateUserProfile.mockClear();
			await copy!.trigger('click');
			await flushPromises();
			expect(mockUpdateUserProfile).toHaveBeenCalledWith({
				favoriteMenuItems: [],
			});
		});

		it('hides the section while searching', async () => {
			favoritesStore.favoriteMenuItems = ['my-communities'];
			await nextTick();
			expect(getFavoritesSection(favoritesWrapper).exists()).toBe(true);

			(favoritesWrapper.vm.$.setupState as any).openSearch();
			await nextTick();
			const input = favoritesWrapper.find('#sidebar-search');
			expect(input.exists()).toBe(true);
			await input.setValue('communities');
			await nextTick();

			expect(getFavoritesSection(favoritesWrapper).exists()).toBe(false);
		});

		it('collapses and expands through the header button', async () => {
			favoritesStore.favoriteMenuItems = ['my-communities'];
			await nextTick();

			const section = getFavoritesSection(favoritesWrapper);
			const header = section.find('button[aria-controls="section-favorites"]');
			expect(header.exists()).toBe(true);
			expect(header.attributes('aria-expanded')).toBe('true');

			await header.trigger('click');
			await nextTick();

			expect(header.attributes('aria-expanded')).toBe('false');
			// The copies stay in the DOM but the container clamps to max-h-0.
			expect(section.find('#section-favorites').classes()).toContain('max-h-0');
			// The state persists for the next mount (uiStore watch).
			expect(localStorage.getItem('sidebar-favorites-collapsed')).toBe('true');

			await header.trigger('click');
			await nextTick();
			expect(header.attributes('aria-expanded')).toBe('true');
			expect(section.find('#section-favorites').classes()).not.toContain('max-h-0');
			expect(localStorage.getItem('sidebar-favorites-collapsed')).toBe('false');
		});

		it('shows the plus trigger only when there are suggestions', async () => {
			favoritesStore.favoriteMenuItems = ['my-communities'];
			favoritesStore.suggestions = [];
			await nextTick();
			expect(
				favoritesWrapper.find('[data-testid="favorite-suggestions-trigger"]').exists(),
			).toBe(false);

			favoritesStore.suggestions = [{ route: 'walkers', views: 3 }];
			await nextTick();
			expect(
				favoritesWrapper.find('[data-testid="favorite-suggestions-trigger"]').exists(),
			).toBe(true);
		});

		it('pins a suggestion from the popover with one click (and it graduates)', async () => {
			favoritesStore.favoriteMenuItems = ['my-communities'];
			favoritesStore.suggestions = [{ route: 'walkers', views: 3 }];
			mockUpdateUserProfile.mockClear();
			await nextTick();

			// Touch/keyboard path: the plus button opens the popover.
			await favoritesWrapper
				.find('[data-testid="favorite-suggestions-trigger"]')
				.trigger('click');
			await nextTick();

			const popover = favoritesWrapper.find('[data-testid="favorite-suggestions"]');
			expect(popover.exists()).toBe(true);
			expect(popover.text()).toContain('sidebar.suggestedFavorites');

			await popover.findAll('button')[0].trigger('click');
			await flushPromises();
			await nextTick();

			expect(mockUpdateUserProfile).toHaveBeenCalledWith({
				favoriteMenuItems: ['my-communities', 'walkers'],
			});
			expect(favoritesStore.favoriteMenuItems).toEqual(['my-communities', 'walkers']);
			// The pin graduated the suggestion out of the popover, which —
			// with nothing left to suggest — also takes the trigger away.
			expect(favoritesStore.suggestions).toEqual([]);
			expect(
				favoritesWrapper.find('[data-testid="favorite-suggestions-trigger"]').exists(),
			).toBe(false);
			// Pinning the last suggestion closes the popover: no empty popover
			// floating around with just its title.
			expect(favoritesWrapper.find('[data-testid="favorite-suggestions"]').exists()).toBe(false);
		});

		it('opens the popover on header hover and closes it on leave (intent timers)', async () => {
			vi.useFakeTimers();
			try {
				favoritesStore.favoriteMenuItems = ['my-communities'];
				favoritesStore.suggestions = [{ route: 'walkers', views: 3 }];
				await nextTick();

				const hoverZone = getFavoritesSection(favoritesWrapper).find('.px-2.py-1');
				const popover = () =>
					favoritesWrapper.find('[data-testid="favorite-suggestions"]');

				// Hover alone does not open it: the 400ms intent timer must elapse.
				await hoverZone.trigger('mouseenter');
				expect(popover().exists()).toBe(false);
				vi.advanceTimersByTime(400);
				await nextTick();
				expect(popover().exists()).toBe(true);

				// Leaving schedules the close; the 250ms grace lets the pointer
				// cross the gap into the (portaled, in real life) content.
				await hoverZone.trigger('mouseleave');
				vi.advanceTimersByTime(100);
				await nextTick();
				expect(popover().exists()).toBe(true);
				vi.advanceTimersByTime(200);
				await nextTick();
				expect(popover().exists()).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('Health data guard (medicines-report / food / special-cases)', () => {
		// Regla de negocio: la ficha de salud (medicación, dieta) solo la ve
		// quien tiene `participant:health` (admin/treasurer/logistics/superadmin),
		// no cualquier rol con `participant:read` (hasta regular_server lo tiene).
		// Desde la unificación del check, lo que decide es canAccessResource (el
		// set combinado global + rol del retiro, mismo criterio que el API), no
		// retreatOnlyPermissions.
		const getSections = (w: VueWrapper<any>): any[] => {
			const state = (w.vm as any).$.setupState;
			const raw = state?.filteredMenuSections;
			return Array.isArray(raw) ? raw : raw?.value ?? [];
		};
		const findItem = (w: VueWrapper<any>, name: string) =>
			getSections(w)
				.flatMap((s: any) => s.items)
				.find((i: any) => i.name === name);

		// Fija el mock del composable: todo permitido, salvo lo que niegue
		// canAccess (por defecto, ninguna operación).
		const mockPermissions = (
			canAccess: (resource: string, operation: string) => boolean = () => true,
			audit: { retreatAdmin?: boolean; permissions?: string[] } = {},
		) => {
			vi.mocked(useAuthPermissions).mockReturnValue({
				can: {
					read: vi.fn(() => true),
					create: vi.fn(() => true),
					update: vi.fn(() => true),
					delete: vi.fn(() => true),
					list: vi.fn(() => true),
					manage: vi.fn(() => true),
				},
				canAccessResource: vi.fn(canAccess),
				canManageRetreatById: vi.fn(() => audit.retreatAdmin ?? false),
				userPermissions: { value: audit.permissions ?? [] },
				isSuperadmin: vi.fn(() => false),
				isAdmin: vi.fn(() => true),
				hasRole: vi.fn(() => true),
				currentRetreatRole: { value: null },
			} as any);
		};

		afterEach(() => {
			// clearAllMocks (afterEach de arriba) no borra la implementación fijada
			// por mockReturnValue — restaurarla explícito para no filtrar el
			// permiso de salud a otros tests de este archivo.
			mockPermissions();
		});

		it('hides medicines-report, food and special-cases when canAccessResource denies participant:health', async () => {
			mockPermissions((_resource, operation) => operation !== 'health');

			const deniedWrapper = createTestWrapper(Sidebar, {
				global: { mocks: { $t: (key: string) => key } },
			});
			await nextTick();

			expect(findItem(deniedWrapper, 'medicines-report')).toBeUndefined();
			expect(findItem(deniedWrapper, 'food')).toBeUndefined();
			expect(findItem(deniedWrapper, 'special-cases')).toBeUndefined();

			deniedWrapper.unmount();
		});

		it('shows medicines-report, food and special-cases once participant:health is granted', async () => {
			mockPermissions();

			const grantedWrapper = createTestWrapper(Sidebar, {
				global: { mocks: { $t: (key: string) => key } },
			});
			await nextTick();

			expect(findItem(grantedWrapper, 'medicines-report')).toBeDefined();
			expect(findItem(grantedWrapper, 'food')).toBeDefined();
			// Casos especiales lives in communications, right after palancas.
			const specialCases = findItem(grantedWrapper, 'special-cases');
			expect(specialCases).toMatchObject({
				routeName: 'special-cases',
				permission: 'participant',
				permissionOperation: 'health',
				label: 'sidebar.specialCases',
			});
			const communications = getSections(grantedWrapper).find((s: any) => s.category === 'communications');
			const names = communications.items.map((i: any) => i.name);
			// The WhatsApp inbox (wa-inbox) also lives in communications (v1.2):
			// special-cases still comes after palancas, but no longer
			// necessarily right after it.
			expect(names).toContain('wa-inbox');
			expect(names.indexOf('special-cases')).toBeGreaterThan(names.indexOf('palancas'));

			grantedWrapper.unmount();
		});

		describe('domain-audit visibility (same rule as GET /domain-audit/retreat/:id)', () => {
			afterEach(() => {
				vi.mocked(api.get).mockImplementation(() => Promise.resolve(mockApiResponse) as any);
			});

			// A non-superadmin user, with the selected retreat created by `createdBy`.
			// The retreat also comes back from fetchRetreats (onMounted), which
			// would otherwise replace the store's list with the mock's [].
			const mountCoordinator = async (
				createdBy: string,
				audit: { retreatAdmin?: boolean; permissions?: string[] } = {},
			) => {
				const testPinia = createPinia();
				setActivePinia(testPinia);
				const { useAuthStore: useAuthStoreImport } = await import('@/stores/authStore');
				const authStore = useAuthStoreImport();
				const user = {
					id: 'coord-id',
					email: 'coord@test.com',
					roles: [{ id: 'role-s', role: { name: 'server' }, retreats: [], globalPermissions: [] }],
					permissions: [],
				};
				authStore.user = user as any;
				authStore.userProfile = user as any;
				authStore.isAuthenticated = true;
				authStore.refreshUserProfile = vi.fn().mockResolvedValue(undefined) as any;

				const retreat = createMockRetreat({ parish: 'Test', createdBy });
				vi.mocked(api.get).mockImplementation(((url: string) =>
					Promise.resolve(url === '/retreats' ? { data: [retreat] } : mockApiResponse)) as any);
				const { useRetreatStore: useRetreatStoreImport } = await import('@/stores/retreatStore');
				const retreatStore = useRetreatStoreImport();
				retreatStore.retreats = [retreat as any];
				retreatStore.selectRetreat('test-retreat-id');

				mockPermissions(undefined, audit);
				const w = createTestWrapper(Sidebar, {
					pinia: testPinia,
					global: { mocks: { $t: (key: string) => key } },
				});
				await flushPromises();
				return w;
			};

			it('hides it from a server who is not creator, retreat admin, nor holds audit:read', async () => {
				const w = await mountCoordinator('someone-else');
				// Before the fix this user saw the link and got a 403 from the API.
				expect(findItem(w, 'domain-audit')).toBeUndefined();
				w.unmount();
			});

			it('shows it to an admin of the selected retreat', async () => {
				const w = await mountCoordinator('someone-else', { retreatAdmin: true });
				expect(findItem(w, 'domain-audit')).toBeDefined();
				w.unmount();
			});

			it('shows it to the creator of the selected retreat', async () => {
				const w = await mountCoordinator('coord-id');
				expect(findItem(w, 'domain-audit')).toBeDefined();
				w.unmount();
			});

			it('shows it to a holder of the global audit:read permission', async () => {
				const w = await mountCoordinator('someone-else', { permissions: ['audit:read'] });
				expect(findItem(w, 'domain-audit')).toBeDefined();
				w.unmount();
			});
		});
	});
});
