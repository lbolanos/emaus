import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick, ref } from 'vue';

// ---- Mocks (must be hoisted before importing the component) ----

const mockMeetings = ref<any[]>([]);
const mockCurrentCommunity = ref<any>({ id: 'comm-1', name: 'Test Community' });
const mockLoadingCommunity = ref(false);
const mockFetchCommunity = vi.fn();
const mockFetchMeetings = vi.fn();
const mockDeleteMeeting = vi.fn();
const mockCreateNextMeetingInstance = vi.fn();
const mockSetMeetingPhoto = vi.fn();
const mockDeleteMeetingPhoto = vi.fn();
const mockPublishAlbum = vi.fn();
const mockUnpublishAlbum = vi.fn();
const mockPush = vi.fn();
const mockResizeAnalysis = vi.fn();

// El selector de archivos ya no es un <input> del template: se crea al vuelo
// para que no lo rompan Safari (display:none) ni el hot-reload (referencia a
// un nodo desconectado). Se mockea el helper para decidir qué se "elige".
const mockPickFile = vi.fn();
vi.mock('@/utils/filePicker', () => ({
	pickFile: (...args: any[]) => mockPickFile(...args),
	pickFiles: (...args: any[]) => mockPickFile(...args),
}));

// The attendance link carries a token only the API issues (round 5, B2).
const mockGetAttendanceLink = vi.fn();
vi.mock('@/services/api', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/services/api')>()),
	getAttendanceLink: (...args: any[]) => mockGetAttendanceLink(...args),
}));

// The real resize draws on a <canvas>, which happy-dom lacks; the size
// constants stay real because the view imports them from the same module.
const mockResize = vi.fn();
vi.mock('@/utils/imageResize', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/utils/imageResize')>()),
	resizeImageToDataUrl: (...args: any[]) => mockResize(...args),
	resizeImageForAnalysis: (...args: any[]) => mockResizeAnalysis(...args),
}));

vi.mock('@/stores/communityStore', () => ({
	useCommunityStore: () => ({
		currentCommunity: mockCurrentCommunity,
		meetings: mockMeetings,
		loadingCommunity: mockLoadingCommunity,
		fetchCommunity: mockFetchCommunity,
		fetchMeetings: mockFetchMeetings,
		deleteMeeting: mockDeleteMeeting,
		createNextMeetingInstance: mockCreateNextMeetingInstance,
		setMeetingPhoto: mockSetMeetingPhoto,
		deleteMeetingPhoto: mockDeleteMeetingPhoto,
		publishAlbum: mockPublishAlbum,
		unpublishAlbum: mockUnpublishAlbum,
	}),
}));

// router-replace para verificar persistencia URL
const mockReplace = vi.fn();
vi.mock('vue-router', () => ({
	useRoute: () => ({ query: {} }),
	useRouter: () => ({ replace: mockReplace, push: mockPush }),
}));

// Stub child component pesado
vi.mock('@/components/community/MeetingFormModal.vue', () => ({
	default: { name: 'MeetingFormModal', template: '<div />' },
}));

// Iconos lucide-vue-next que el componente importa pero no están en el mock global.
vi.mock('lucide-vue-next', async () => {
	const actual: any = await vi.importActual('lucide-vue-next');
	const stub = (name: string) => ({ name, template: '<svg></svg>' });
	return {
		...actual,
		Calendar: stub('Calendar'),
		CalendarPlus: stub('CalendarPlus'),
		Clock: stub('Clock'),
		CheckSquare: stub('CheckSquare'),
		ChevronRight: stub('ChevronRight'),
		Pencil: stub('Pencil'),
		Trash2: stub('Trash2'),
		RefreshCw: stub('RefreshCw'),
		Share: stub('Share'),
		FileText: stub('FileText'),
		UserCheck: stub('UserCheck'),
		UserX: stub('UserX'),
		Search: stub('Search'),
		Loader2: stub('Loader2'),
		ImagePlus: stub('ImagePlus'),
	};
});

// Extender @repo/ui con Tabs reactivos para que v-model funcione en el test.
vi.mock('@repo/ui', async () => {
	const actual: any = await vi.importActual('@repo/ui');
	return {
		...actual,
		Tabs: {
			name: 'Tabs',
			template: '<div><slot /></div>',
			props: ['modelValue'],
			emits: ['update:modelValue'],
			provide() {
				return {
					setTabValue: (v: string) => (this as any).$emit('update:modelValue', v),
				};
			},
		},
		TabsList: { name: 'TabsList', template: '<div><slot /></div>' },
		TabsTrigger: {
			name: 'TabsTrigger',
			template:
				'<button :data-value="value" @click="setTabValue(value)"><slot /></button>',
			props: ['value'],
			inject: ['setTabValue'],
		},
		Input: {
			name: 'Input',
			template:
				'<input :value="modelValue" :type="type" :placeholder="placeholder" @input="$emit(\'update:modelValue\', $event.target.value)" />',
			props: ['modelValue', 'placeholder', 'type'],
			emits: ['update:modelValue'],
		},
		Card: { name: 'Card', template: '<div class="card"><slot /></div>' },
		CardHeader: { name: 'CardHeader', template: '<div><slot /></div>' },
		CardTitle: { name: 'CardTitle', template: '<div><slot /></div>' },
		CardDescription: { name: 'CardDescription', template: '<div><slot /></div>' },
		Badge: { name: 'Badge', template: '<span><slot /></span>' },
		Button: { name: 'Button', template: '<button><slot /></button>' },
		Dialog: {
			name: 'Dialog',
			template: '<div v-if="open"><slot /></div>',
			props: ['open'],
		},
		DialogContent: { name: 'DialogContent', template: '<div><slot /></div>' },
		DialogHeader: { name: 'DialogHeader', template: '<div><slot /></div>' },
		DialogTitle: { name: 'DialogTitle', template: '<div><slot /></div>' },
		DialogDescription: { name: 'DialogDescription', template: '<div><slot /></div>' },
		DialogFooter: { name: 'DialogFooter', template: '<div><slot /></div>' },
		Tooltip: { name: 'Tooltip', template: '<div><slot /></div>' },
		TooltipContent: { name: 'TooltipContent', template: '<div><slot /></div>' },
		TooltipProvider: { name: 'TooltipProvider', template: '<div><slot /></div>' },
		TooltipTrigger: { name: 'TooltipTrigger', template: '<div><slot /></div>' },
		RadioGroup: {
			name: 'RadioGroup',
			template: '<div><slot /></div>',
			props: ['modelValue'],
			emits: ['update:modelValue'],
		},
		RadioGroupItem: { name: 'RadioGroupItem', template: '<input type="radio" />' },
		Label: { name: 'Label', template: '<label><slot /></label>' },
		useToast: () => ({ toast: vi.fn() }),
	};
});

import CommunityMeetingsView from '../CommunityMeetingsView.vue';
import { takeGroupPhoto } from '@/composables/useMeetingPhotoUpload';

const daysFromNow = (n: number) => {
	const d = new Date();
	d.setDate(d.getDate() + n);
	return d;
};

const baseMeeting = (overrides: Partial<any> = {}): any => ({
	id: crypto.randomUUID(),
	communityId: 'comm-1',
	title: 'Meeting',
	description: '',
	startDate: daysFromNow(7),
	durationMinutes: 60,
	isAnnouncement: false,
	isRecurrenceTemplate: false,
	parentMeetingId: null,
	exceptionType: null,
	...overrides,
});

const factory = () =>
	mount(CommunityMeetingsView, {
		props: { id: 'comm-1' },
		global: {
			mocks: { $t: (key: string) => key },
			stubs: {
				'router-link': { template: '<a><slot /></a>' },
			},
		},
	});

describe('CommunityMeetingsView — filters and view logic', () => {
	beforeEach(() => {
		mockMeetings.value = [];
		mockFetchCommunity.mockClear();
		mockFetchMeetings.mockClear();
		mockReplace.mockClear();
	});

	it('default tab is "upcoming" and counts past vs upcoming correctly', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Past 1', startDate: daysFromNow(-7) }),
			baseMeeting({ title: 'Past 2', startDate: daysFromNow(-14) }),
			baseMeeting({ title: 'Upcoming 1', startDate: daysFromNow(3) }),
			baseMeeting({ title: 'Upcoming 2', startDate: daysFromNow(10) }),
			baseMeeting({ title: 'Upcoming 3', startDate: daysFromNow(20) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		// Counts visibles en triggers: (3) upcoming, (2) past, (5) all.
		const text = wrapper.text();
		expect(text).toContain('(3)'); // upcoming
		expect(text).toContain('(2)'); // past
		expect(text).toContain('(5)'); // all

		// Default tab muestra solo upcomings (3 cards visibles).
		const cards = wrapper.findAll('.card');
		expect(cards.length).toBe(3);
	});

	it('switching to past tab shows past meetings only', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Past A', startDate: daysFromNow(-5) }),
			baseMeeting({ title: 'Upcoming B', startDate: daysFromNow(5) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		// Click en TabsTrigger value="past".
		const pastTrigger = wrapper.find('button[data-value="past"]');
		await pastTrigger.trigger('click');
		await nextTick();

		const cards = wrapper.findAll('.card');
		expect(cards.length).toBe(1);
		expect(cards[0].text()).toContain('Past A');
	});

	it('switching to all tab shows everything', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'P', startDate: daysFromNow(-1) }),
			baseMeeting({ title: 'U1', startDate: daysFromNow(1) }),
			baseMeeting({ title: 'U2', startDate: daysFromNow(2) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		await wrapper.find('button[data-value="all"]').trigger('click');
		await nextTick();

		expect(wrapper.findAll('.card').length).toBe(3);
	});

	it('search filters by title (case-insensitive)', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Reunión Domingo', startDate: daysFromNow(3) }),
			baseMeeting({ title: 'Estudio Bíblico', startDate: daysFromNow(7) }),
			baseMeeting({ title: 'reunión miércoles', startDate: daysFromNow(10) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		const searchInput = wrapper.find('input[type="search"]');
		await searchInput.setValue('reunión');
		await nextTick();

		const cards = wrapper.findAll('.card');
		expect(cards.length).toBe(2);
		const titles = cards.map((c) => c.text());
		expect(titles.some((t) => t.includes('Domingo'))).toBe(true);
		expect(titles.some((t) => t.includes('miércoles'))).toBe(true);
	});

	it('search also matches description content', async () => {
		mockMeetings.value = [
			baseMeeting({
				title: 'M1',
				description: 'Discutiremos el libro de Hechos',
				startDate: daysFromNow(3),
			}),
			baseMeeting({
				title: 'M2',
				description: 'Otro tema',
				startDate: daysFromNow(5),
			}),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		await wrapper.find('input[type="search"]').setValue('hechos');
		await nextTick();

		const cards = wrapper.findAll('.card');
		expect(cards.length).toBe(1);
		expect(cards[0].text()).toContain('M1');
	});

	it('upcoming tab sorts ascending (closest first)', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Far', startDate: daysFromNow(30) }),
			baseMeeting({ title: 'Near', startDate: daysFromNow(2) }),
			baseMeeting({ title: 'Mid', startDate: daysFromNow(15) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		const cards = wrapper.findAll('.card');
		expect(cards.length).toBe(3);
		expect(cards[0].text()).toContain('Near');
		expect(cards[1].text()).toContain('Mid');
		expect(cards[2].text()).toContain('Far');
	});

	it('past tab sorts descending (most recent first)', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Old', startDate: daysFromNow(-30) }),
			baseMeeting({ title: 'Recent', startDate: daysFromNow(-2) }),
			baseMeeting({ title: 'Mid', startDate: daysFromNow(-15) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();
		await wrapper.find('button[data-value="past"]').trigger('click');
		await nextTick();

		const cards = wrapper.findAll('.card');
		expect(cards.length).toBe(3);
		expect(cards[0].text()).toContain('Recent');
		expect(cards[2].text()).toContain('Old');
	});

	it('updates URL query when changing tab away from default', async () => {
		mockMeetings.value = [baseMeeting()];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		await wrapper.find('button[data-value="past"]').trigger('click');
		await nextTick();

		// Replace recibe `filter: 'past'`.
		expect(mockReplace).toHaveBeenCalled();
		const lastCall = mockReplace.mock.calls[mockReplace.mock.calls.length - 1][0];
		expect(lastCall.query.filter).toBe('past');
	});

	it('returning to upcoming tab clears the URL filter param', async () => {
		mockMeetings.value = [baseMeeting()];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		await wrapper.find('button[data-value="past"]').trigger('click');
		await wrapper.find('button[data-value="upcoming"]').trigger('click');
		await nextTick();

		const lastCall = mockReplace.mock.calls[mockReplace.mock.calls.length - 1][0];
		expect(lastCall.query.filter).toBeUndefined();
	});

	it('shows "no meetings match" state when search yields nothing', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Existing', startDate: daysFromNow(3) }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		await wrapper.find('input[type="search"]').setValue('zzzz-nothing');
		await nextTick();

		expect(wrapper.findAll('.card').length).toBe(0);
		expect(wrapper.text()).toContain('community.meeting.noMeetingsMatch');
	});

	it('clicking edit on a past meeting opens the past-edit confirmation dialog', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Historic', startDate: daysFromNow(-3) }),
		];
		const wrapper = factory();
		await flushPromises();
		// Switch to past tab to see the historic meeting.
		await wrapper.find('button[data-value="past"]').trigger('click');
		await nextTick();

		// The "edit" button is the one with the Pencil icon (svg). Use index: in the
		// stub, the action buttons render in order; we click the last visible action
		// that's NOT a router-link-wrapped one. Simpler: query inside the card the
		// button preceding the destructive one.
		const card = wrapper.find('.card');
		expect(card.exists()).toBe(true);

		// Buscamos el botón cuyo siguiente sibling es el destructivo (delete).
		const buttons = card.findAll('button');
		// El segundo a último botón (antes del delete) es Editar.
		const editButton = buttons[buttons.length - 2];
		await editButton.trigger('click');
		await nextTick();

		// El dialog de confirmación debe estar abierto.
		expect(wrapper.text()).toContain('community.meeting.editPastTitle');
	});
});

describe('CommunityMeetingsView — meeting photo', () => {
	beforeEach(() => {
		mockMeetings.value = [];
		mockSetMeetingPhoto.mockReset();
		mockDeleteMeetingPhoto.mockReset();
		mockPickFile.mockReset();
		mockResize.mockReset();
		mockResize.mockResolvedValue('data:image/jpeg;base64,SMALL');
	});

	it('muestra la miniatura cuando la reunión tiene photoUrl', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Con foto', startDate: daysFromNow(5), photoUrl: 'data:image/png;base64,AAA' }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		expect(wrapper.find('img[src="data:image/png;base64,AAA"]').exists()).toBe(true);
	});

	it('el botón dice "Subir foto" sin foto y "Cambiar foto" con foto', async () => {
		mockMeetings.value = [
			baseMeeting({ title: 'Sin foto', startDate: daysFromNow(5), photoUrl: null }),
			baseMeeting({ title: 'Con foto', startDate: daysFromNow(6), photoUrl: 'data:image/png;base64,AAA' }),
		];
		const wrapper = factory();
		await flushPromises();
		await nextTick();

		expect(wrapper.find('button[aria-label="Subir foto"]').exists()).toBe(true);
		expect(wrapper.find('button[aria-label="Cambiar foto"]').exists()).toBe(true);
	});

	it('al elegir una imagen llama a setMeetingPhoto con el id y un data-URI', async () => {
		const meeting = baseMeeting({ title: 'Sin foto', startDate: daysFromNow(5), photoUrl: null });
		mockMeetings.value = [meeting];
		mockSetMeetingPhoto.mockResolvedValue({ ...meeting, photoUrl: 'data:image/png;base64,AAA' });

		const wrapper = factory();
		await flushPromises();
		await nextTick();

		// La persona elige una imagen en el selector del sistema.
		mockPickFile.mockResolvedValue(new File(['binarycontent'], 'foto.png', { type: 'image/png' }));

		await wrapper.find('button[aria-label="Subir foto"]').trigger('click');
		// FileReader.onload es basado en eventos (no promesa): esperar un tick de macrotask.
		await new Promise((r) => setTimeout(r, 30));
		await flushPromises();

		expect(mockSetMeetingPhoto).toHaveBeenCalledTimes(1);
		expect(mockSetMeetingPhoto.mock.calls[0][0]).toBe(meeting.id);
		expect(mockSetMeetingPhoto.mock.calls[0][1]).toMatch(/^data:/);
	});

	it('rechaza archivos que no son imagen sin llamar a setMeetingPhoto', async () => {
		const meeting = baseMeeting({ title: 'Sin foto', startDate: daysFromNow(5), photoUrl: null });
		mockMeetings.value = [meeting];

		const wrapper = factory();
		await flushPromises();
		await nextTick();

		mockPickFile.mockResolvedValue(new File(['hello'], 'doc.pdf', { type: 'application/pdf' }));

		await wrapper.find('button[aria-label="Subir foto"]').trigger('click');
		await flushPromises();

		expect(mockSetMeetingPhoto).not.toHaveBeenCalled();
	});

	it('shrinks a photo larger than 2MB to 1600px and uploads the shrunk version', async () => {
		const meeting = baseMeeting({ title: 'Sin foto', startDate: daysFromNow(5), photoUrl: null });
		mockMeetings.value = [meeting];
		mockSetMeetingPhoto.mockResolvedValue({ ...meeting, photoUrl: 'data:image/jpeg;base64,SMALL' });

		const wrapper = factory();
		await flushPromises();
		await nextTick();

		const big = new File([new Uint8Array([1, 2, 3])], 'celular.jpg', { type: 'image/jpeg' });
		Object.defineProperty(big, 'size', { value: 8 * 1024 * 1024 });
		mockPickFile.mockResolvedValue(big);

		await wrapper.find('button[aria-label="Subir foto"]').trigger('click');
		await flushPromises();

		expect(mockResize).toHaveBeenCalledWith(big, { maxSide: 1600 });
		expect(mockSetMeetingPhoto).toHaveBeenCalledWith(meeting.id, 'data:image/jpeg;base64,SMALL');
	});

	it('rejects a file larger than 30MB without shrinking or uploading it', async () => {
		const meeting = baseMeeting({ title: 'Sin foto', startDate: daysFromNow(5), photoUrl: null });
		mockMeetings.value = [meeting];

		const wrapper = factory();
		await flushPromises();
		await nextTick();

		const huge = new File([new Uint8Array([1, 2, 3])], 'enorme.jpg', { type: 'image/jpeg' });
		Object.defineProperty(huge, 'size', { value: 31 * 1024 * 1024 });
		mockPickFile.mockResolvedValue(huge);

		await wrapper.find('button[aria-label="Subir foto"]').trigger('click');
		await flushPromises();

		expect(mockResize).not.toHaveBeenCalled();
		expect(mockSetMeetingPhoto).not.toHaveBeenCalled();
	});
});

describe('CommunityMeetingsView — face review and public album', () => {
	const writeText = vi.fn();

	beforeEach(() => {
		mockMeetings.value = [];
		mockCurrentCommunity.value = { id: 'comm-1', name: 'Test Community' };
		mockSetMeetingPhoto.mockReset();
		mockPublishAlbum.mockReset();
		mockUnpublishAlbum.mockReset();
		mockPickFile.mockReset();
		mockResize.mockReset();
		mockResizeAnalysis.mockReset();
		mockPush.mockReset();
		writeText.mockReset();
		writeText.mockResolvedValue(undefined);
		Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
		mockResize.mockResolvedValue('data:cover');
		mockResizeAnalysis.mockResolvedValue('data:analysis');
	});

	const mountWithMeeting = async (overrides: Partial<any> = {}) => {
		const meeting = baseMeeting({ title: 'Reunión', startDate: daysFromNow(5), photoUrl: null, ...overrides });
		mockMeetings.value = [meeting];
		const wrapper = factory();
		await flushPromises();
		await nextTick();
		return { wrapper, meeting };
	};

	const pickPhoto = async (wrapper: any) => {
		mockPickFile.mockResolvedValue(new File([new Uint8Array([1])], 'grupo.jpg', { type: 'image/jpeg' }));
		await wrapper.find('button[aria-label="Subir foto"]').trigger('click');
		await flushPromises();
	};

	it('with face recognition on, uploads the cover and takes the photo to the attendance view', async () => {
		mockCurrentCommunity.value = { id: 'comm-1', name: 'Test Community', faceRecognitionEnabled: true };
		const { wrapper, meeting } = await mountWithMeeting();
		mockSetMeetingPhoto.mockResolvedValue({ ...meeting, photoUrl: 'https://x/cover.jpg' });

		await pickPhoto(wrapper);

		expect(mockSetMeetingPhoto).toHaveBeenCalledWith(meeting.id, 'data:cover');
		expect(mockPush).toHaveBeenCalledWith({
			name: 'community-attendance',
			params: { id: 'comm-1', meetingId: meeting.id },
		});
		// The 3200 px version waits in memory for the attendance view.
		expect(takeGroupPhoto('comm-1', meeting.id)?.image).toBe('data:analysis');
	});

	it('with face recognition off, uploads the cover and stays on the list', async () => {
		const { wrapper, meeting } = await mountWithMeeting();
		mockSetMeetingPhoto.mockResolvedValue({ ...meeting, photoUrl: 'https://x/cover.jpg' });

		await pickPhoto(wrapper);

		expect(mockSetMeetingPhoto).toHaveBeenCalledTimes(1);
		expect(mockResizeAnalysis).not.toHaveBeenCalled();
		expect(mockPush).not.toHaveBeenCalled();
	});

	it('does not leave the list when the cover upload fails', async () => {
		mockCurrentCommunity.value = { id: 'comm-1', name: 'Test Community', faceRecognitionEnabled: true };
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { wrapper } = await mountWithMeeting();
		mockSetMeetingPhoto.mockRejectedValue(new Error('boom'));

		await pickPhoto(wrapper);

		expect(mockPush).not.toHaveBeenCalled();
	});

	it('offers "Publicar álbum" only when the meeting has a photo', async () => {
		const { wrapper } = await mountWithMeeting();
		expect(wrapper.find('button[aria-label="Publicar álbum"]').exists()).toBe(false);
	});

	it('publishes the album and copies its link', async () => {
		const { wrapper, meeting } = await mountWithMeeting({ photoUrl: 'https://x/cover.jpg' });
		mockPublishAlbum.mockResolvedValue({ albumToken: 'abc123', albumPublishedAt: '2026-10-22T10:00:00Z' });

		await wrapper.find('button[aria-label="Publicar álbum"]').trigger('click');
		await flushPromises();

		expect(mockPublishAlbum).toHaveBeenCalledWith('comm-1', meeting.id);
		expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/album/abc123`);
		// Now published: the buttons switch to copy / unpublish.
		expect(wrapper.find('button[aria-label="Publicar álbum"]').exists()).toBe(false);
		expect(wrapper.find('button[aria-label="Copiar enlace del álbum"]').exists()).toBe(true);
		expect(wrapper.find('button[aria-label="Despublicar álbum"]').exists()).toBe(true);
	});

	it('copies the link of an already published album without calling the server', async () => {
		const { wrapper } = await mountWithMeeting({ photoUrl: 'https://x/cover.jpg', albumToken: 'tok999' });

		await wrapper.find('button[aria-label="Copiar enlace del álbum"]').trigger('click');
		await flushPromises();

		expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/album/tok999`);
		expect(mockPublishAlbum).not.toHaveBeenCalled();
	});

	it('unpublishes the album and goes back to "Publicar álbum"', async () => {
		const { wrapper, meeting } = await mountWithMeeting({ photoUrl: 'https://x/cover.jpg', albumToken: 'tok999' });
		mockUnpublishAlbum.mockResolvedValue(undefined);

		await wrapper.find('button[aria-label="Despublicar álbum"]').trigger('click');
		await flushPromises();

		expect(mockUnpublishAlbum).toHaveBeenCalledWith('comm-1', meeting.id);
		expect(wrapper.find('button[aria-label="Publicar álbum"]').exists()).toBe(true);
	});

	it('names the attendance-link button and copies the link the API issues', async () => {
		const { wrapper, meeting } = await mountWithMeeting();
		const link = `${window.location.origin}/public/attendance/comm-1/${meeting.id}?t=${'f'.repeat(32)}`;
		mockGetAttendanceLink.mockReset();
		mockGetAttendanceLink.mockResolvedValue(link);

		// An icon-only button: without the label, screen readers and getByRole find nothing.
		const button = wrapper.find('button[aria-label="community.attendance.copyPublicLink"]');
		expect(button.exists()).toBe(true);
		await button.trigger('click');
		await flushPromises();

		expect(mockGetAttendanceLink).toHaveBeenCalledWith('comm-1', meeting.id);
		expect(writeText).toHaveBeenCalledWith(link);
	});
});
