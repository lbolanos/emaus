import { afterAll, vi } from 'vitest';
import { config } from '@vue/test-utils';
import { cancelPendingTimers, trackTimers } from './pendingTimers';

trackTimers();
afterAll(cancelPendingTimers);

// Mock Vue Router
vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: vi.fn(),
		replace: vi.fn(),
		go: vi.fn(),
		back: vi.fn(),
		forward: vi.fn(),
		resolve: vi.fn((to: any) => ({ href: `/mocked-route/${to}` })),
		addRoute: vi.fn(),
		hasRoute: vi.fn(),
		getRoutes: vi.fn(() => []),
		onBeforeRouteLeave: vi.fn(),
		onBeforeRouteUpdate: vi.fn(),
	}),
	useRoute: () => ({
		path: '/mocked-path',
		name: 'mocked-route',
		params: {},
		query: {},
		hash: '',
		fullPath: '/mocked-path',
		matched: [],
		meta: {},
		redirectedFrom: undefined,
	}),
	createRouter: vi.fn(),
	createWebHistory: vi.fn(),
	createWebHashHistory: vi.fn(),
}));

// Do NOT mock Pinia - it's needed for store tests
// vi.mock('pinia', () => ({
// 	createPinia: vi.fn(() => ({
// 		_s: new Map(),
// 		state: {},
// 		_p: [],
// 		install: vi.fn(),
// 	})),
// 	storeToRefs: vi.fn((store) =>
// 		Object.keys(store).reduce((acc: Record<string, any>, key) => {
// 			if (typeof store[key] === 'function') return acc;
// 			acc[key] = { value: store[key] };
// 			return acc;
// 		}, {}),
// 	),
// 	defineStore: vi.fn((id, options) => {
// 		const store = {
// 			id,
// 			_p: [],
// 			$state: {},
// 			$patch: vi.fn(),
// 			$reset: vi.fn(),
// 			$subscribe: vi.fn(),
// 			$onAction: vi.fn(),
// 			$dispose: vi.fn(),
// 		};
//
// 		if (typeof options === 'function') {
// 			const result = options(() => store);
// 			Object.assign(store, result);
// 		} else if (options && typeof options.state === 'function') {
// 			Object.assign(store, options.state());
// 			if (options.getters) {
// 				Object.assign(store, options.getters);
// 			}
// 			if (options.actions) {
// 				Object.assign(store, options.actions);
// 			}
// 		}
//
// 		return store;
// 	}),
// }));

// Mock Vue i18n
vi.mock('vue-i18n', () => ({
	createI18n: vi.fn(() => ({
		global: {
			locale: { value: 'es' },
			availableLocales: ['es', 'en'],
			t: vi.fn((key: string) => key),
			mergeLocaleMessage: vi.fn(),
		},
		install: vi.fn(),
	})),
	useI18n: () => ({
		locale: { value: 'es' },
		availableLocales: ['es', 'en'],
		t: vi.fn((key: string) => key),
		te: vi.fn(() => true),
		tm: vi.fn(() => ({})),
		rt: vi.fn((key: string) => key),
		d: vi.fn((value: any) => value),
		n: vi.fn((value: number) => value.toString()),
		setLocale: vi.fn(),
		mergeLocaleMessage: vi.fn(),
	}),
}));

// Mock localStorage
const localStorageMock = (() => {
	let store: Record<string, string> = {};
	return {
		getItem: (key: string) => store[key] ?? null,
		setItem: (key: string, value: string) => {
			store[key] = value;
		},
		removeItem: (key: string) => {
			delete store[key];
		},
		clear: () => {
			store = {};
		},
		get length() {
			return Object.keys(store).length;
		},
		key: (index: number) => Object.keys(store)[index] ?? null,
		// Reset method for testing
		_reset: () => {
			store = {};
		},
	};
})();
Object.defineProperty(window, 'localStorage', {
	value: localStorageMock,
});

// Mock sessionStorage
const sessionStorageMock = (() => {
	let store: Record<string, string> = {};
	return {
		getItem: (key: string) => store[key] ?? null,
		setItem: (key: string, value: string) => {
			store[key] = value;
		},
		removeItem: (key: string) => {
			delete store[key];
		},
		clear: () => {
			store = {};
		},
		get length() {
			return Object.keys(store).length;
		},
		key: (index: number) => Object.keys(store)[index] ?? null,
		// Reset method for testing
		_reset: () => {
			store = {};
		},
	};
})();
Object.defineProperty(window, 'sessionStorage', {
	value: sessionStorageMock,
});

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
	writable: true,
	value: vi.fn().mockImplementation((query) => ({
		matches: false,
		media: query,
		onchange: null,
		addListener: vi.fn(), // deprecated
		removeListener: vi.fn(), // deprecated
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		dispatchEvent: vi.fn(),
	})),
});

// happy-dom has no blocking dialogs, and vi.spyOn() needs an existing function.
// Calling one without stubbing it first fails, as it did when they were undefined.
for (const name of ['alert', 'confirm', 'prompt', 'print'] as const) {
	if (typeof window[name] === 'function') continue;
	Object.defineProperty(window, name, {
		configurable: true,
		writable: true,
		value: () => {
			throw new Error(`window.${name}() was called without a stub`);
		},
	});
}

// Observers are built with `new`, so the doubles cannot be arrow functions.
// Mock ResizeObserver
global.ResizeObserver = vi.fn(function () {
	return {
		observe: vi.fn(),
		unobserve: vi.fn(),
		disconnect: vi.fn(),
	};
}) as unknown as typeof ResizeObserver;

// Mock IntersectionObserver
global.IntersectionObserver = vi.fn(function () {
	return {
		observe: vi.fn(),
		unobserve: vi.fn(),
		disconnect: vi.fn(),
	};
}) as unknown as typeof IntersectionObserver;

// Mock window.getComputedStyle
Object.defineProperty(window, 'getComputedStyle', {
	value: vi.fn(() => ({
		getPropertyValue: vi.fn(() => ''),
	})),
});

// Mock HTMLElement.prototype.scrollIntoView
HTMLElement.prototype.scrollIntoView = vi.fn();

// Mock console methods to reduce noise in tests
global.console = {
	...console,
	warn: vi.fn(),
	error: vi.fn(),
};

// Configure Vue Test Utils
config.global.stubs = {
	'router-link': {
		template: '<a><slot /></a>',
		props: ['to', 'custom'],
	},
	'router-view': {
		template: '<div><slot /></div>',
	},
	transition: {
		template: '<div><slot /></div>',
	},
	'transition-group': {
		template: '<div><slot /></div>',
	},
	teleport: {
		template: '<div><slot /></div>',
	},
	Suspense: {
		template: '<div><slot /></div>',
	},
	ClientOnly: {
		template: '<div><slot /></div>',
	},
};

// Mock @repo/ui components
vi.mock('@repo/ui', () => ({
	Button: {
		name: 'Button',
		// `disabled` is bound through, so a test clicking a disabled button gets the
		// same nothing a user would.
		template: '<button :disabled="disabled"><slot /></button>',
		// `onClick` must NOT be declared here: declaring it turns `@click` into a prop,
		// so Vue stops treating it as a native listener and the stub swallows every
		// click — no test could ever verify what a <Button @click> does.
		props: ['variant', 'size', 'disabled'],
	},
	Input: {
		// Una sola raíz y sin <slot />: `<input>` es un elemento void, así que
		// `'<input><slot /></input>'` compilaba a DOS nodos raíz y Vue dejaba de
		// heredar atributos — el stub salía pelado y los tests no veían el
		// binding real. Emite `update:modelValue` como el componente de verdad.
		name: 'Input',
		template:
			'<input :value="modelValue" :placeholder="placeholder" :type="type" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
		props: ['modelValue', 'placeholder', 'type', 'disabled'],
		emits: ['update:modelValue'],
	},
	Dialog: {
		name: 'Dialog',
		template: '<div><slot /></div>',
		props: ['open'],
	},
	DialogContent: {
		name: 'DialogContent',
		template: '<div><slot /></div>',
	},
	DialogTitle: {
		name: 'DialogTitle',
		template: '<h2><slot /></h2>',
	},
	DialogDescription: {
		name: 'DialogDescription',
		template: '<p><slot /></p>',
	},
	DialogFooter: {
		name: 'DialogFooter',
		template: '<div><slot /></div>',
	},
	// Dropdown* (menú de acciones): los items renderizan SIEMPRE en línea y
	// emiten `select` en su click nativo — así un test puede disparar la acción
	// del item sin montar reka-ui real.
	DropdownMenu: {
		name: 'DropdownMenu',
		template: '<div><slot /></div>',
	},
	DropdownMenuTrigger: {
		name: 'DropdownMenuTrigger',
		template: '<div><slot /></div>',
	},
	DropdownMenuContent: {
		name: 'DropdownMenuContent',
		template: '<div><slot /></div>',
	},
	DropdownMenuItem: {
		name: 'DropdownMenuItem',
		// El click nativo emite `select` (contrato reka) Y `click` — así un test
		// puede disparar items que el componente real maneja con cualquiera de
		// los dos (acciones simples con @click; dialogs vía @select+deferOpen).
		methods: {
			emitBoth() {
				this.$emit('select');
				this.$emit('click');
			},
		},
		template: '<div role="menuitem" @click="emitBoth"><slot /></div>',
	},
	DropdownMenuSeparator: {
		name: 'DropdownMenuSeparator',
		template: '<hr />',
	},
	DropdownMenuLabel: {
		name: 'DropdownMenuLabel',
		template: '<div><slot /></div>',
	},
	DialogHeader: {
		name: 'DialogHeader',
		template: '<div><slot /></div>',
	},
	Table: {
		name: 'Table',
		template: '<table><slot /></table>',
	},
	TableHeader: {
		name: 'TableHeader',
		template: '<thead><slot /></thead>',
	},
	TableBody: {
		name: 'TableBody',
		template: '<tbody><slot /></tbody>',
	},
	TableRow: {
		name: 'TableRow',
		template: '<tr><slot /></tr>',
	},
	TableHead: {
		name: 'TableHead',
		template: '<th><slot /></th>',
	},
	TableCell: {
		name: 'TableCell',
		template: '<td><slot /></td>',
	},
	Tooltip: {
		name: 'Tooltip',
		template: '<div><slot /></div>',
	},
	TooltipContent: {
		name: 'TooltipContent',
		template: '<div><slot /></div>',
	},
	TooltipProvider: {
		name: 'TooltipProvider',
		template: '<div><slot /></div>',
	},
	TooltipTrigger: {
		name: 'TooltipTrigger',
		template: '<div><slot /></div>',
	},
	Popover: {
		name: 'Popover',
		template: '<div><slot /></div>',
		props: ['open'],
	},
	PopoverContent: {
		name: 'PopoverContent',
		template: '<div><slot /></div>',
	},
	PopoverTrigger: {
		name: 'PopoverTrigger',
		template: '<div><slot /></div>',
	},
	Toast: {
		name: 'Toast',
		template: '<div><slot /></div>',
	},
	Badge: {
		name: 'Badge',
		template: '<span><slot /></span>',
		props: ['variant'],
	},
	Progress: {
		name: 'Progress',
		template: '<div class="progress"></div>',
		props: ['value', 'class'],
	},
	Card: {
		name: 'Card',
		template: '<div class="card"><slot /></div>',
		props: ['class'],
	},
	CardHeader: {
		name: 'CardHeader',
		template: '<div><slot /></div>',
		props: ['class'],
	},
	CardTitle: {
		name: 'CardTitle',
		template: '<h3><slot /></h3>',
		props: ['class'],
	},
	CardDescription: {
		name: 'CardDescription',
		template: '<p><slot /></p>',
	},
	CardContent: {
		name: 'CardContent',
		template: '<div><slot /></div>',
		props: ['class'],
	},
	CardFooter: {
		name: 'CardFooter',
		template: '<div><slot /></div>',
	},
	Label: {
		name: 'Label',
		template: '<label><slot /></label>',
	},
	Textarea: {
		name: 'Textarea',
		props: ['modelValue', 'placeholder', 'rows', 'disabled'],
		emits: ['update:modelValue'],
		template:
			'<textarea :value="modelValue" :placeholder="placeholder" :rows="rows" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
	},
	Switch: {
		name: 'Switch',
		props: ['modelValue'],
		emits: ['update:modelValue'],
		template:
			'<button role="switch" :aria-checked="String(modelValue)" @click="$emit(\'update:modelValue\', !modelValue)"><slot /></button>',
	},
	// The tab stubs render every panel at once: hiding panels the way reka-ui does
	// would make the inactive ones unreachable from tests.
	Tabs: {
		name: 'Tabs',
		template: '<div><slot /></div>',
	},
	TabsList: {
		name: 'TabsList',
		template: '<div role="tablist"><slot /></div>',
	},
	TabsTrigger: {
		name: 'TabsTrigger',
		template: '<button role="tab"><slot /></button>',
	},
	TabsContent: {
		name: 'TabsContent',
		template: '<div role="tabpanel"><slot /></div>',
	},
	Select: {
		name: 'Select',
		template: '<div><slot /></div>',
	},
	SelectContent: {
		name: 'SelectContent',
		template: '<div><slot /></div>',
	},
	SelectItem: {
		name: 'SelectItem',
		template: '<div><slot /></div>',
	},
	SelectTrigger: {
		name: 'SelectTrigger',
		template: '<div><slot /></div>',
	},
	SelectValue: {
		name: 'SelectValue',
		template: '<div><slot /></div>',
	},
	useToast: () => ({
		toast: vi.fn(),
	}),
}));

// Mock lucide-vue-next icons
vi.mock('lucide-vue-next', () => ({
	Cake: { name: 'Cake', template: '<svg></svg>' },
	FolderOpen: { name: 'FolderOpen', template: '<svg></svg>' },
	Inbox: { name: 'Inbox', template: '<svg></svg>' },
	Paperclip: { name: 'Paperclip', template: '<svg></svg>' },
	FileSpreadsheet: { name: 'FileSpreadsheet', template: '<svg></svg>' },
	Presentation: { name: 'Presentation', template: '<svg></svg>' },
	File: { name: 'File', template: '<svg></svg>' },
	ChevronLeft: { name: 'ChevronLeft', template: '<svg></svg>' },
	LogOut: { name: 'LogOut', template: '<svg></svg>' },
	Users: { name: 'Users', template: '<svg></svg>' },
	UtensilsCrossed: { name: 'UtensilsCrossed', template: '<svg></svg>' },
	LayoutDashboard: { name: 'LayoutDashboard', template: '<svg></svg>' },
	LayoutTemplate: { name: 'LayoutTemplate', template: '<svg></svg>' },
	Home: { name: 'Home', template: '<svg></svg>' },
	Ban: { name: 'Ban', template: '<svg></svg>' },
	Bed: { name: 'Bed', template: '<svg></svg>' },
	HandHeart: { name: 'HandHeart', template: '<svg></svg>' },
	DollarSign: { name: 'DollarSign', template: '<svg></svg>' },
	NotebookPen: { name: 'NotebookPen', template: '<svg></svg>' },
	Building: { name: 'Building', template: '<svg></svg>' },
	UsersRound: { name: 'UsersRound', template: '<svg></svg>' },
	Salad: { name: 'Salad', template: '<svg></svg>' },
	FileX: { name: 'FileX', template: '<svg></svg>' },
	UserCheck: { name: 'UserCheck', template: '<svg></svg>' },
	Wallet: { name: 'Wallet', template: '<svg></svg>' },
	GraduationCap: { name: 'GraduationCap', template: '<svg></svg>' },
	Columns3: { name: 'Columns3', template: '<svg></svg>' },
	MessageCircle: { name: 'MessageCircle', template: '<svg></svg>' },
	Scale: { name: 'Scale', template: '<svg></svg>' },
	Share2: { name: 'Share2', template: '<svg></svg>' },
	ShoppingBag: { name: 'ShoppingBag', template: '<svg></svg>' },
	Pill: { name: 'Pill', template: '<svg></svg>' },
	UserCog: { name: 'UserCog', template: '<svg></svg>' },
	Table: { name: 'Table', template: '<svg></svg>' },
	Settings: { name: 'Settings', template: '<svg></svg>' },
	Package: { name: 'Package', template: '<svg></svg>' },
	PackageCheck: { name: 'PackageCheck', template: '<svg></svg>' },
	Globe: { name: 'Globe', template: '<svg></svg>' },
	Facebook: { name: 'Facebook', template: '<svg></svg>' },
	Instagram: { name: 'Instagram', template: '<svg></svg>' },
	Briefcase: { name: 'Briefcase', template: '<svg></svg>' },
	Search: { name: 'Search', template: '<svg></svg>' },
	X: { name: 'X', template: '<svg></svg>' },
	RefreshCw: { name: 'RefreshCw', template: '<svg></svg>' },
	// specs/offline-mode: offline banner, pending-sync panel
	CloudUpload: { name: 'CloudUpload', template: '<svg></svg>' },
	CloudOff: { name: 'CloudOff', template: '<svg></svg>' },
	ListChecks: { name: 'ListChecks', template: '<svg></svg>' },
	MoreVertical: { name: 'MoreVertical', template: '<svg></svg>' },
	ArrowRight: { name: 'ArrowRight', template: '<svg></svg>' },
	ChevronDown: { name: 'ChevronDown', template: '<svg></svg>' },
	ChevronUp: { name: 'ChevronUp', template: '<svg></svg>' },
	ChevronRight: { name: 'ChevronRight', template: '<svg></svg>' },
	AlignLeft: { name: 'AlignLeft', template: '<svg></svg>' },
	AlignCenter: { name: 'AlignCenter', template: '<svg></svg>' },
	AlignRight: { name: 'AlignRight', template: '<svg></svg>' },
	Lock: { name: 'Lock', template: '<svg></svg>' },
	CreditCard: { name: 'CreditCard', template: '<svg></svg>' },
	FileUp: { name: 'FileUp', template: '<svg></svg>' },
	FileCheck: { name: 'FileCheck', template: '<svg></svg>' },
	Loader2: { name: 'Loader2', template: '<svg class="animate-spin"></svg>' },
	AlertCircle: { name: 'AlertCircle', template: '<svg></svg>' },
	Download: { name: 'Download', template: '<svg></svg>' },
	AlertTriangle: { name: 'AlertTriangle', template: '<svg></svg>' },
	Flag: { name: 'Flag', template: '<svg></svg>' },
	CheckCircle: { name: 'CheckCircle', template: '<svg></svg>' },
	XCircle: { name: 'XCircle', template: '<svg></svg>' },
	MessageSquare: { name: 'MessageSquare', template: '<svg></svg>' },
	BookOpen: { name: 'BookOpen', template: '<svg></svg>' },
	HelpCircle: { name: 'HelpCircle', template: '<svg></svg>' },
	CalendarPlus: { name: 'CalendarPlus', template: '<svg></svg>' },
	CalendarOff: { name: 'CalendarOff', template: '<svg></svg>' },
	FileDown: { name: 'FileDown', template: '<svg></svg>' },
	Link2: { name: 'Link2', template: '<svg></svg>' },
	Upload: { name: 'Upload', template: '<svg></svg>' },
	CalendarDays: { name: 'CalendarDays', template: '<svg></svg>' },
	Camera: { name: 'Camera', template: '<svg></svg>' },
	ClipboardPaste: { name: 'ClipboardPaste', template: '<svg></svg>' },
	Clock: { name: 'Clock', template: '<svg></svg>' },
	Copy: { name: 'Copy', template: '<svg></svg>' },
	ExternalLink: { name: 'ExternalLink', template: '<svg></svg>' },
	FileText: { name: 'FileText', template: '<svg></svg>' },
	Link: { name: 'Link', template: '<svg></svg>' },
	Mail: { name: 'Mail', template: '<svg></svg>' },
	// Cartas de familias (specs/letters-email)
	Mailbox: { name: 'Mailbox', template: '<svg></svg>' },
	Stamp: { name: 'Stamp', template: '<svg></svg>' },
	ImageOff: { name: 'ImageOff', template: '<svg></svg>' },
	Check: { name: 'Check', template: '<svg></svg>' },
	MailCheck: { name: 'MailCheck', template: '<svg></svg>' },
	MapPin: { name: 'MapPin', template: '<svg></svg>' },
	Navigation: { name: 'Navigation', template: '<svg></svg>' },
	Phone: { name: 'Phone', template: '<svg></svg>' },
	PhoneMissed: { name: 'PhoneMissed', template: '<svg></svg>' },
	Info: { name: 'Info', template: '<svg></svg>' },
	Backpack: { name: 'Backpack', template: '<svg></svg>' },
	EllipsisVertical: { name: 'EllipsisVertical', template: '<svg></svg>' },
	ArrowLeft: { name: 'ArrowLeft', template: '<svg></svg>' },
	RotateCcw: { name: 'RotateCcw', template: '<svg></svg>' },
	Redo2: { name: 'Redo2', template: '<svg></svg>' },
	Eye: { name: 'Eye', template: '<svg></svg>' },
	EyeOff: { name: 'EyeOff', template: '<svg></svg>' },
	GripVertical: { name: 'GripVertical', template: '<svg></svg>' },
	Wand2: { name: 'Wand2', template: '<svg></svg>' },
	Undo2: { name: 'Undo2', template: '<svg></svg>' },
	Palette: { name: 'Palette', template: '<svg></svg>' },
	Save: { name: 'Save', template: '<svg></svg>' },
	Music: { name: 'Music', template: '<svg></svg>' },
	QrCode: { name: 'QrCode', template: '<svg></svg>' },
	UserPlus: { name: 'UserPlus', template: '<svg></svg>' },
	SlidersHorizontal: { name: 'SlidersHorizontal', template: '<svg></svg>' },
	BedDouble: { name: 'BedDouble', template: '<svg></svg>' },
	ClipboardList: { name: 'ClipboardList', template: '<svg></svg>' },
	Heart: { name: 'Heart', template: '<svg></svg>' },
	Layers: { name: 'Layers', template: '<svg></svg>' },
	LayoutGrid: { name: 'LayoutGrid', template: '<svg></svg>' },
	UserMinus: { name: 'UserMinus', template: '<svg></svg>' },
	Printer: { name: 'Printer', template: '<svg></svg>' },
	Minus: { name: 'Minus', template: '<svg></svg>' },
	Plus: { name: 'Plus', template: '<svg></svg>' },
	Pencil: { name: 'Pencil', template: '<svg></svg>' },
	Star: { name: 'Star', template: '<svg></svg>' },
	Trash2: { name: 'Trash2', template: '<svg></svg>' },
	StickyNote: { name: 'StickyNote', template: '<svg></svg>' },
	ArrowRightLeft: { name: 'ArrowRightLeft', template: '<svg></svg>' },
	MailOpen: { name: 'MailOpen', template: '<svg></svg>' },
	CheckSquare: { name: 'CheckSquare', template: '<svg></svg>' },
	CalendarCheck: { name: 'CalendarCheck', template: '<svg></svg>' },
	Image: { name: 'Image', template: '<svg></svg>' },
	ImagePlus: { name: 'ImagePlus', template: '<svg></svg>' },
	Maximize2: { name: 'Maximize2', template: '<svg></svg>' },
	Minimize2: { name: 'Minimize2', template: '<svg></svg>' },
	ClipboardCheck: { name: 'ClipboardCheck', template: '<svg></svg>' },
	Calendar: { name: 'Calendar', template: '<svg></svg>' },
	Square: { name: 'Square', template: '<svg></svg>' },
	ChevronsUpDown: { name: 'ChevronsUpDown', template: '<svg></svg>' },
	ArrowUp: { name: 'ArrowUp', template: '<svg></svg>' },
	ArrowDown: { name: 'ArrowDown', template: '<svg></svg>' },
	ArrowUpDown: { name: 'ArrowUpDown', template: '<svg></svg>' },
	Send: { name: 'Send', template: '<svg></svg>' },
	Bookmark: { name: 'Bookmark', template: '<svg></svg>' },
	Play: { name: 'Play', template: '<svg></svg>' },
	Power: { name: 'Power', template: '<svg></svg>' },
	// specs/mcp-server, A8: the refusal mark of a participant ficha.
	ShieldOff: { name: 'ShieldOff', template: '<svg></svg>' },
	TrendingUp: { name: 'TrendingUp', template: '<svg></svg>' },
	Percent: { name: 'Percent', template: '<svg></svg>' },
}));

// Mock axios
vi.mock('axios', () => ({
	default: {
		get: vi.fn(),
		post: vi.fn(),
		put: vi.fn(),
		delete: vi.fn(),
		patch: vi.fn(),
		// defaults/interceptors: csrf.ts y api.ts los tocan al importarse
		defaults: { baseURL: '', withCredentials: false, headers: { common: {} } },
		interceptors: {
			request: { use: vi.fn() },
			response: { use: vi.fn() },
		},
		create: vi.fn(() => ({
			get: vi.fn(),
			post: vi.fn(),
			put: vi.fn(),
			delete: vi.fn(),
			patch: vi.fn(),
			defaults: { headers: { common: {} } },
			interceptors: {
				request: { use: vi.fn() },
				response: { use: vi.fn() },
			},
		})),
	},
}));

// Mock ExcelJS
vi.mock('exceljs', () => ({
	Workbook: vi.fn(function () {
		return {
			addWorksheet: vi.fn().mockReturnValue({
				addRow: vi.fn(),
				getRow: vi.fn().mockReturnValue({
					eachCell: vi.fn(),
				}),
				rowCount: 1,
			}),
			xlsx: {
				load: vi.fn(),
				writeBuffer: vi.fn().mockResolvedValue(Buffer.from('')),
			},
		};
	}),
}));

// Global test utilities
declare global {
	namespace Vi {
		interface JestAssertion<T = any> {
			toBeInTheDocument(): T;
			toHaveClass(className: string): T;
			toBeVisible(): T;
			toHaveTextContent(text: string): T;
			toBeDisabled(): T;
			toBeEnabled(): T;
			toHaveAttribute(attr: string, value?: string): T;
			toHaveStyle(style: Record<string, string>): T;
		}
	}
}

// Custom matchers
expect.extend({
	toBeInTheDocument(received) {
		const pass = received && document.body.contains(received);
		return {
			message: () =>
				pass
					? `expected element not to be in the document`
					: `expected element to be in the document`,
			pass,
		};
	},
	toHaveClass(received, className) {
		const pass = received && received.classList && received.classList.contains(className);
		return {
			message: () =>
				pass
					? `expected element not to have class "${className}"`
					: `expected element to have class "${className}"`,
			pass,
		};
	},
	toBeVisible(received) {
		const pass =
			received &&
			received.style &&
			received.style.display !== 'none' &&
			received.style.visibility !== 'hidden' &&
			received.style.opacity !== '0';
		return {
			message: () =>
				pass ? `expected element not to be visible` : `expected element to be visible`,
			pass,
		};
	},
	toHaveTextContent(received, text) {
		const pass = received && received.textContent && received.textContent.includes(text);
		return {
			message: () =>
				pass
					? `expected element not to have text content "${text}"`
					: `expected element to have text content "${text}"`,
			pass,
		};
	},
	toBeDisabled(received) {
		const pass = received && received.hasAttribute('disabled');
		return {
			message: () =>
				pass ? `expected element not to be disabled` : `expected element to be disabled`,
			pass,
		};
	},
	toBeEnabled(received) {
		const pass = received && !received.hasAttribute('disabled');
		return {
			message: () =>
				pass ? `expected element not to be enabled` : `expected element to be enabled`,
			pass,
		};
	},
	toHaveAttribute(received, name, value) {
		const pass =
			received &&
			received.hasAttribute(name) &&
			(value === undefined || received.getAttribute(name) === value);
		return {
			message: () =>
				pass
					? `expected element not to have attribute "${name}"${value !== undefined ? ` with value "${value}"` : ''}`
					: `expected element to have attribute "${name}"${value !== undefined ? ` with value "${value}"` : ''}`,
			pass,
		};
	},
	toHaveStyle(received, styles) {
		const pass =
			received &&
			Object.entries(styles).every(([prop, val]) => received.style[prop as any] === val);
		return {
			message: () =>
				pass
					? `expected element not to have styles ${JSON.stringify(styles)}`
					: `expected element to have styles ${JSON.stringify(styles)}`,
			pass,
		};
	},
});
