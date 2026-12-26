/**
 * Tests for ParticipantAiAssistantOptOutToggle.vue – mark / unmark a person
 * who asked that AI assistants not be used with their data (specs/mcp-server, A8).
 *
 * Covers:
 *  - gate: needs participant:update
 *  - marking opens a dialog that says what the mark does; cancel writes nothing
 *  - the mark is written with the selected retreat as context and the list is
 *    refetched; the hosting form learns the new state
 *  - unmarking is confirm-gated
 *  - a failed write says so on the screen and emits nothing
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ParticipantAiAssistantOptOutToggle from '../ParticipantAiAssistantOptOutToggle.vue';

// One toast spy for the test and the component. The global mock builds a new
// vi.fn() per useToast() call, so it cannot be asked what was said.
const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));

// Only what the toggle imports. The Dialog honours `open`, so the tests can
// see it open and close.
vi.mock('@repo/ui', () => ({
	Button: {
		name: 'Button',
		props: ['variant', 'disabled', 'type'],
		// Declared, so the parent's @click binds to this event only: an
		// undeclared emit makes it a native listener too and fires it twice.
		emits: ['click'],
		template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
	},
	Dialog: {
		name: 'Dialog',
		props: ['open'],
		template: '<div v-if="open" data-testid="opt-out-dialog"><slot /></div>',
	},
	DialogContent: { name: 'DialogContent', template: '<div><slot /></div>' },
	DialogHeader: { name: 'DialogHeader', template: '<div><slot /></div>' },
	DialogTitle: { name: 'DialogTitle', template: '<h2><slot /></h2>' },
	DialogDescription: { name: 'DialogDescription', template: '<p><slot /></p>' },
	DialogFooter: { name: 'DialogFooter', template: '<div><slot /></div>' },
	useToast: () => ({ toast }),
}));

// Mock axios (not @/services/api) so every api.ts export stays real for the
// stores; no network happens because the store actions are replaced per test.
vi.mock('axios', () => {
	const instance = {
		get: vi.fn(() => Promise.resolve({ data: [] })),
		post: vi.fn(() => Promise.resolve({ data: {} })),
		put: vi.fn(() => Promise.resolve({ data: {} })),
		patch: vi.fn(() => Promise.resolve({ data: {} })),
		delete: vi.fn(() => Promise.resolve({ data: {} })),
		interceptors: {
			request: { use: vi.fn() },
			response: { use: vi.fn() },
		},
	};
	const mockAxios = {
		create: vi.fn(() => instance),
		defaults: { baseURL: '', withCredentials: false },
	};
	return { default: mockAxios, ...mockAxios };
});

vi.mock('@/utils/csrf', () => ({
	setupCsrfInterceptor: vi.fn(),
	getCsrfToken: vi.fn(async () => 'mock-csrf-token'),
}));

vi.mock('@/config/runtimeConfig', () => ({
	getApiUrl: vi.fn(() => 'http://localhost:3001/api'),
}));

vi.mock('@/services/telemetryService', () => ({
	telemetryService: {
		isTelemetryActive: vi.fn(() => false),
		trackApiCallTime: vi.fn(),
		trackError: vi.fn(),
	},
}));

const PERSON = { id: 'p1', firstName: 'Ana', lastName: 'Ruiz', aiAssistantOptOut: false };

let pinia: any;
let participantStore: any;

function mountToggle(participant: Record<string, unknown> = {}) {
	return mount(ParticipantAiAssistantOptOutToggle, {
		props: { participant: { ...PERSON, ...participant } },
		global: { plugins: [pinia], mocks: { t: (k: string) => k } },
	});
}

async function grant(permissions: Array<'update'>) {
	const { useAuthStore } = await import('@/stores/authStore');
	const authStore = useAuthStore();
	authStore.userProfile = {
		permissions: permissions.map((operation) => ({ resource: 'participant', operation })),
		roles: [],
	} as any;

	// hasPermission falls back to [] when no retreat is selected.
	const { useRetreatStore } = await import('@/stores/retreatStore');
	const retreatStore = useRetreatStore();
	if (!retreatStore.selectedRetreatId) retreatStore.selectRetreat('r1');
}

const button = (w: ReturnType<typeof mountToggle>) => w.find('[data-testid="ai-assistant-opt-out-toggle"]');

describe('ParticipantAiAssistantOptOutToggle', () => {
	beforeEach(async () => {
		pinia = createPinia();
		setActivePinia(pinia);
		await grant(['update']);
		const { useParticipantStore } = await import('@/stores/participantStore');
		participantStore = useParticipantStore();
		participantStore.updateParticipant = vi.fn().mockResolvedValue(undefined);
		participantStore.fetchParticipants = vi.fn().mockResolvedValue(undefined);
		toast.mockClear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
		(window.localStorage as any)?._reset?.();
	});

	it('renders nothing without participant:update', async () => {
		await grant([]);
		const w = mountToggle();
		expect(button(w).exists()).toBe(false);
		expect(w.text()).toBe('');
	});

	it('offers to mark a person and to remove the mark of a marked one', () => {
		expect(button(mountToggle()).attributes('title')).toBe('aiAssistantOptOut.mark');
		expect(button(mountToggle()).attributes('aria-pressed')).toBe('false');
		const marked = mountToggle({ aiAssistantOptOut: true });
		expect(button(marked).attributes('title')).toBe('aiAssistantOptOut.remove');
		expect(button(marked).attributes('aria-pressed')).toBe('true');
	});

	it('marking opens a dialog that states the consequence; cancel writes nothing', async () => {
		const w = mountToggle();
		expect(w.find('[data-testid="opt-out-dialog"]').exists()).toBe(false);

		await button(w).trigger('click');
		const dialog = w.find('[data-testid="opt-out-dialog"]');
		expect(dialog.exists()).toBe(true);
		expect(dialog.text()).toContain('aiAssistantOptOut.markTitle');
		expect(dialog.text()).toContain('aiAssistantOptOut.markDescription');

		const cancel = w.findAll('button').find((b) => b.text() === 'common.actions.cancel');
		await cancel!.trigger('click');
		await flushPromises();
		expect(w.find('[data-testid="opt-out-dialog"]').exists()).toBe(false);
		expect(participantStore.updateParticipant).not.toHaveBeenCalled();
		expect(w.emitted('saved')).toBeUndefined();
	});

	it('marks with the selected retreat as context, refetches and reports the new state', async () => {
		const w = mountToggle();
		await button(w).trigger('click');
		const confirm = w.findAll('button').find((b) => b.text() === 'aiAssistantOptOut.confirmMark');
		await confirm!.trigger('click');
		await flushPromises();

		expect(participantStore.updateParticipant).toHaveBeenCalledWith('p1', {
			aiAssistantOptOut: true,
			contextRetreatId: 'r1',
		});
		expect(participantStore.fetchParticipants).toHaveBeenCalled();
		expect(w.emitted('saved')).toEqual([[{ id: 'p1', aiAssistantOptOut: true }]]);
		// Closed before the write, so the body never keeps pointer-events: none.
		expect(w.find('[data-testid="opt-out-dialog"]').exists()).toBe(false);
	});

	it('unmarks with confirm and sends aiAssistantOptOut: false', async () => {
		const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
		const w = mountToggle({ aiAssistantOptOut: true });
		await button(w).trigger('click');
		await flushPromises();

		expect(confirmSpy).toHaveBeenCalledWith('aiAssistantOptOut.confirmRemove');
		expect(participantStore.updateParticipant).toHaveBeenCalledWith('p1', {
			aiAssistantOptOut: false,
			contextRetreatId: 'r1',
		});
		expect(w.emitted('saved')).toEqual([[{ id: 'p1', aiAssistantOptOut: false }]]);
		expect(w.find('[data-testid="opt-out-dialog"]').exists()).toBe(false);
	});

	it('cancelling the unmark confirm keeps the store untouched', async () => {
		vi.spyOn(window, 'confirm').mockReturnValue(false);
		const w = mountToggle({ aiAssistantOptOut: true });
		await button(w).trigger('click');
		await flushPromises();

		expect(participantStore.updateParticipant).not.toHaveBeenCalled();
		expect(w.emitted('saved')).toBeUndefined();
	});

	// A mark that silently failed leaves the person's data reaching the
	// assistant while the coordinator believes it is off.
	it('a failed write is said on the screen, emits nothing and releases the button', async () => {
		participantStore.updateParticipant.mockRejectedValue(new Error('boom'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const w = mountToggle();
		await button(w).trigger('click');
		await w.find('[data-testid="opt-out-dialog"] button:last-of-type').trigger('click');
		await flushPromises();

		expect(w.emitted('saved')).toBeUndefined();
		expect(toast).toHaveBeenCalledWith({ description: 'aiAssistantOptOut.error', variant: 'destructive' });
		expect(button(w).attributes('disabled')).toBeUndefined();
	});

	// specs/offline-mode: a write queued on the phone has not reached the
	// server, so the refusal is not in force yet.
	it('a write queued without signal is said so and does not report the mark as saved', async () => {
		participantStore.updateParticipant.mockResolvedValue({ queued: true });
		const w = mountToggle();
		await button(w).trigger('click');
		await w.find('[data-testid="opt-out-dialog"] button:last-of-type').trigger('click');
		await flushPromises();

		expect(toast).toHaveBeenCalledWith({ description: 'aiAssistantOptOut.queued', variant: 'destructive' });
		expect(w.emitted('saved')).toBeUndefined();
		expect(participantStore.fetchParticipants).not.toHaveBeenCalled();
	});
});
