import { createRouter, createWebHistory } from 'vue-router';

// All views lazy-loaded to prevent Safari iOS stack overflow from deep module evaluation
const AppLayout = () => import('@/layouts/AppLayout.vue');
const WalkersView = () => import('../views/WalkersView.vue');
const ServersView = () => import('../views/ServersView.vue');
const AngelitosView = () => import('../views/AngelitosView.vue');
const CanceledView = () => import('../views/CanceledView.vue');
const HousesView = () => import('../views/HousesView.vue');
const PalancasView = () => import('../views/PalancasView.vue');
const LettersView = () => import('../views/LettersView.vue');
const SpecialCasesView = () => import('../views/SpecialCasesView.vue');
const WaInboxView = () => import('../views/WaInboxView.vue');
const PaymentsView = () => import('../views/PaymentsView.vue');
const DomainAuditView = () => import('../views/DomainAuditView.vue');
const NotesAndMeetingPointsView = () => import('../views/NotesAndMeetingPointsView.vue');
const RoomsView = () => import('../views/RoomsView.vue');
const UserTypeAndTableView = () => import('../views/UserTypeAndTableView.vue');
const FoodView = () => import('../views/FoodView.vue');
const CancellationAndNotesView = () => import('../views/CancellationAndNotesView.vue');
const WaitingListView = () => import('../views/WaitingListView.vue');
const BagsReportView = () => import('../views/BagsReportView.vue');
const MedicinesReportView = () => import('../views/MedicinesReportView.vue');
const ShirtsReportView = () => import('../views/ShirtsReportView.vue');
const LoginView = () => import('../views/LoginView.vue');
const RequestPasswordResetView = () => import('../views/RequestPasswordResetView.vue');
const ResetPasswordView = () => import('../views/ResetPasswordView.vue');
const VerifyEmailView = () => import('../views/VerifyEmailView.vue');
// Dispatcher: monta el wizard individual o el de pareja según retreat_type.
const RegistrationEntryView = () => import('../views/RegistrationEntryView.vue');
const RetreatDashboardView = () => import('../views/RetreatDashboardView.vue');
const BedAssignmentsView = () => import('../views/BedAssignmentsView.vue');
const TablesView = () => import('../views/TablesView.vue');
const BadgesView = () => import('../views/BadgesView.vue');
const MessageTemplatesView = () => import('../views/MessageTemplatesView.vue');
const GlobalMessageTemplatesView = () => import('../views/GlobalMessageTemplatesView.vue');
const GlobalMessageSequencesView = () => import('../views/GlobalMessageSequencesView.vue');
const MessageSequencesView = () => import('../views/MessageSequencesView.vue');
const CommunicationDashboardView = () => import('../views/CommunicationDashboardView.vue');
const FollowUpView = () => import('../views/FollowUpView.vue');
const InventoryView = () => import('../views/InventoryView.vue');
const InventoryItemsView = () => import('../views/InventoryItemsView.vue');
const RetreatRoleManagementView = () => import('../views/RetreatRoleManagementView.vue');
const AcceptInvitationView = () => import('../views/AcceptInvitationView.vue');
const TelemetryDashboardView = () => import('../views/TelemetryDashboardView.vue');
const RetreatFlyerView = () => import('../views/RetreatFlyerView.vue');
const RetreatFlyerEditView = () => import('../views/RetreatFlyerEditView.vue');
const HelpView = () => import('../views/HelpView.vue');
const LandingView = () => import('../views/LandingView.vue');
const SantisimoAdminView = () => import('../views/SantisimoAdminView.vue');
const MinuteByMinuteView = () => import('../views/MinuteByMinuteView.vue');
const PreRetreatTasksView = () => import('../views/PreRetreatTasksView.vue');
const PreRetreatTaskTemplateView = () => import('../views/PreRetreatTaskTemplateView.vue');
const MyScheduleView = () => import('../views/MyScheduleView.vue');
const ScheduleTemplateView = () => import('../views/ScheduleTemplateView.vue');
const AssignResponsiblesView = () => import('../views/AssignResponsiblesView.vue');
const PublicSantisimoView = () => import('../views/PublicSantisimoView.vue');
const PublicSantisimoServerView = () => import('../views/PublicSantisimoServerView.vue');
const PublicReceiptClaimView = () => import('../views/PublicReceiptClaimView.vue');
const PublicMinuteByMinuteView = () => import('../views/PublicMinuteByMinuteView.vue');
const RecepcionView = () => import('../views/RecepcionView.vue');
const RetreatShirtTypesView = () => import('../views/RetreatShirtTypesView.vue');

import { useAuthStore } from '@/stores/authStore';
import { useRetreatStore } from '@/stores/retreatStore';
import { useAuthPermissions } from '@/composables/useAuthPermissions';
import type { Permission } from '@/utils/permissions';
import { trackPageView } from '@/services/telemetryService';
import { shouldReloadForChunkError, isChunkLoadError } from '@/utils/chunkErrorRecovery';

// Handle chunk preload failures (stale cache after deployment).
// Uses window.location.reload() because the current URL is already the destination.
if (typeof window !== 'undefined') {
	interface VitePreloadErrorEvent extends Event {
		payload?: Error;
	}
	window.addEventListener('vite:preloadError', (event: Event) => {
		const payload = (event as VitePreloadErrorEvent).payload;
		if ((window as any)._L) (window as any)._L('PRELOAD_ERR:' + payload?.message);
		event.preventDefault();
		if (shouldReloadForChunkError()) {
			window.location.reload();
		}
	});
}

const router = createRouter({
	history: createWebHistory(import.meta.env.BASE_URL),
	routes: [
		{
			path: '/login',
			name: 'login',
			component: LoginView,
			meta: { requiresAuth: false },
		},
		{
			path: '/request-password-reset',
			name: 'request-password-reset',
			component: RequestPasswordResetView,
			meta: { requiresAuth: false },
		},
		{
			path: '/reset-password',
			name: 'reset-password',
			component: ResetPasswordView,
			meta: { requiresAuth: false },
		},
		{
			path: '/verify-email',
			name: 'verify-email',
			component: VerifyEmailView,
			meta: { requiresAuth: false },
		},
		{
			path: '/register/:type/:retreatId',
			name: 'registration',
			component: RegistrationEntryView,
			props: true,
			meta: { requiresAuth: false },
		},
		{
			path: '/:slug([a-z0-9]+)',
			name: 'registration-slug-walker',
			component: RegistrationEntryView,
			props: (route) => ({ slug: route.params.slug, type: 'walker' }),
			meta: { requiresAuth: false },
		},
		{
			path: '/:slug([a-z0-9]+)/server',
			name: 'registration-slug-server',
			component: RegistrationEntryView,
			props: (route) => ({ slug: route.params.slug, type: 'server' }),
			meta: { requiresAuth: false },
		},
		{
			path: '/accept-invitation/:token',
			name: 'accept-invitation',
			component: AcceptInvitationView,
			props: true,
			meta: { requiresAuth: false },
		},
		{
			path: '/accept-community-invitation/:token',
			name: 'accept-community-invitation',
			component: () => import('../views/AcceptCommunityInvitationView.vue'),
			props: true,
			meta: { requiresAuth: false },
		},
		{
			path: '/public/attendance/:communityId/:meetingId',
			name: 'public-attendance',
			component: () => import('../views/PublicAttendanceView.vue'),
			props: true,
			meta: { requiresAuth: false },
		},
		{
			// Álbum público no listado de una reunión de comunidad (specs/community-attendance-faces, D13)
			path: '/album/:token',
			name: 'public-meeting-album',
			component: () => import('../views/PublicMeetingAlbumView.vue'),
			props: true,
			meta: { requiresAuth: false },
		},
		{
			// Enlace personal cifrado de guardia para un servidor específico
			// (specs/santisimo-guardia-links). Debe declararse antes que
			// /santisimo/:slug para que "servidor" nunca se capture como slug.
			path: '/santisimo/servidor/:token',
			name: 'public-santisimo-server',
			component: PublicSantisimoServerView,
			props: true,
			meta: { requiresAuth: false },
		},
		{
			// Enlace de capacidad para que una familia envíe el comprobante de pago
			// del participante (specs: comprobantes por link). Público, sin login.
			path: '/comprobante/:token',
			name: 'public-receipt-claim',
			component: PublicReceiptClaimView,
			props: true,
			meta: { requiresAuth: false },
		},
		{
			path: '/santisimo/:slug',
			name: 'public-santisimo',
			component: PublicSantisimoView,
			props: true,
			meta: { requiresAuth: false },
		},
		{
			// Calendario público de preparaciones semanales previas al retiro.
			// Auth-less; el backend solo expone retiros con `isPublic=true`.
			path: '/preparaciones/:slug',
			name: 'public-preparations',
			component: () => import('../views/PublicPreparationsView.vue'),
			props: true,
			meta: { requiresAuth: false },
		},
		{
			// Big-screen public view of the minuto a minuto for projecting in
			// the salon during a retreat. Auth-less; only retreats with
			// `isPublic=true` are exposed by the backend.
			path: '/mam/:slug',
			name: 'public-mam',
			component: PublicMinuteByMinuteView,
			props: true,
			meta: { requiresAuth: false },
		},
		{
			path: '/',
			name: 'landing',
			component: LandingView,
			meta: { requiresAuth: false },
		},
		{
			path: '/registrar-comunidad',
			name: 'register-community',
			component: () => import('../views/RegisterCommunityView.vue'),
			meta: { requiresAuth: false },
		},
		{
			path: '/privacy',
			name: 'privacy',
			component: () => import('../views/PrivacyPolicyView.vue'),
			meta: { requiresAuth: false },
		},
		{
			path: '/eliminar-datos/:token',
			name: 'data-delete',
			component: () => import('../views/DataDeleteRequestView.vue'),
			props: true,
			meta: { requiresAuth: false },
		},
		{
			path: '/terms',
			name: 'terms',
			component: () => import('../views/TermsView.vue'),
			meta: { requiresAuth: false },
		},
		{
			path: '/app',
			component: AppLayout,
			meta: { requiresAuth: true },
			children: [
				{
					path: '',
					name: 'home',
					component: WalkersView, // Default component for '/'
					meta: { requiresRetreat: true },
				},
				{
					path: 'walkers',
					name: 'walkers',
					component: WalkersView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'servers',
					name: 'servers',
					component: ServersView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'angelitos',
					name: 'angelitos',
					component: AngelitosView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'tables',
					name: 'tables',
					component: TablesView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'audit',
					name: 'domain-audit',
					component: DomainAuditView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'walker-badges',
					name: 'walker-badges',
					component: BadgesView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'palancas',
					name: 'palancas',
					component: PalancasView,
					meta: { requiresRetreat: true },
				},
				{
					// Casos especiales (specs/special-case): health regime, like the
					// medical views — the API only sends the fields to that set.
					path: 'special-cases',
					name: 'special-cases',
					component: SpecialCasesView,
					meta: { requiresRetreat: true, requiresPermission: 'participant:health' },
				},
				{
					// Read-only WhatsApp inbox (specs/whatsapp-inbox).
					path: 'wa-inbox',
					name: 'wa-inbox',
					component: WaInboxView,
					meta: { requiresRetreat: true, requiresPermission: 'whatsappInbox:read' },
				},
				{
					path: 'payments',
					name: 'payments',
					component: PaymentsView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'notes-and-meeting-points',
					name: 'notes-and-meeting-points',
					component: NotesAndMeetingPointsView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'rooms',
					name: 'rooms',
					component: RoomsView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'user-type-and-table',
					name: 'user-type-and-table',
					component: UserTypeAndTableView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'food',
					name: 'food',
					component: FoodView,
					meta: { requiresRetreat: true, requiresPermission: 'participant:health' },
				},
				{
					path: 'cancellation-and-notes',
					name: 'cancellation-and-notes',
					component: CancellationAndNotesView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'waiting-list',
					name: 'waiting-list',
					component: WaitingListView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'bags-report',
					name: 'bags-report',
					component: BagsReportView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'shirts-report',
					name: 'shirts-report',
					component: ShirtsReportView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'medicines-report',
					name: 'medicines-report',
					component: MedicinesReportView,
					meta: { requiresRetreat: true, requiresPermission: 'participant:health' },
				},
				{
					path: 'canceled',
					name: 'canceled',
					component: CanceledView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'houses',
					name: 'houses',
					component: HousesView,
					meta: { requiresRetreat: false },
				},
				{
					path: 'retreats/:id/dashboard',
					name: 'retreat-dashboard',
					component: RetreatDashboardView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/flyer',
					name: 'retreat-flyer',
					component: RetreatFlyerView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/flyer/edit',
					name: 'retreat-flyer-edit',
					component: RetreatFlyerEditView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/bed-assignments',
					name: 'bed-assignments',
					component: BedAssignmentsView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/reception',
					name: 'reception',
					component: RecepcionView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/responsibilities',
					name: 'responsibilities',
					component: () => import('../views/ResponsabilitiesView.vue'),
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'service-teams',
					name: 'service-teams',
					component: () => import('../views/ServiceTeamsView.vue'),
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/inventory',
					name: 'inventory',
					component: InventoryView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/santisimo',
					name: 'santisimo',
					component: SantisimoAdminView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					// Cartas de familias por email (specs/letters-email). La bandeja
					// exige letter:read a nivel API; el meta filtra la ruta en el menú.
					path: 'retreats/:id/letters',
					name: 'letters',
					component: LettersView,
					props: true,
					meta: { requiresRetreat: true, requiresPermission: 'letter:read' },
				},
				{
					path: 'settings/inventory-items',
					name: 'inventory-items',
					component: InventoryItemsView,
					meta: { requiresRetreat: false },
				},
				{
					path: 'retreats/:id/minuto-a-minuto',
					name: 'minuto-a-minuto',
					component: MinuteByMinuteView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/servidores-minuto',
					name: 'server-briefing',
					component: () => import('../views/ServerBriefingView.vue'),
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/tareas-pre-retiro',
					name: 'pre-retreat-tasks',
					component: PreRetreatTasksView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/preparaciones',
					name: 'retreat-preparations',
					component: () => import('../views/RetreatPreparationsView.vue'),
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'retreats/:id/asignar-responsables',
					name: 'asignar-responsables',
					component: AssignResponsiblesView,
					props: true,
					meta: { requiresRetreat: true },
				},
				{
					path: 'my-schedule',
					name: 'my-schedule',
					component: MyScheduleView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'my-briefing',
					name: 'my-briefing',
					component: () => import('../views/MyBriefingView.vue'),
					meta: { requiresRetreat: true },
				},
				{
					path: 'settings/schedule-template',
					name: 'schedule-template',
					component: ScheduleTemplateView,
					meta: { requiresRetreat: false },
				},
				{
					path: 'settings/pre-retreat-task-template',
					name: 'pre-retreat-task-template',
					component: PreRetreatTaskTemplateView,
					meta: { requiresRetreat: false },
				},
				{
					path: 'settings/message-templates',
					name: 'message-templates',
					component: MessageTemplatesView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'settings/message-sequences',
					name: 'message-sequences',
					component: MessageSequencesView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'settings/communication-dashboard',
					name: 'communication-dashboard',
					component: CommunicationDashboardView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'follow-up',
					name: 'follow-up',
					component: FollowUpView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'settings/shirt-types',
					name: 'retreat-shirt-types',
					component: RetreatShirtTypesView,
					meta: { requiresRetreat: true },
				},
				{
					path: 'settings/global-message-templates',
					name: 'global-message-templates',
					component: GlobalMessageTemplatesView,
					meta: { requiresRetreat: false, requiresAdmin: true },
				},
				{
					path: 'settings/global-message-sequences',
					name: 'global-message-sequences',
					component: GlobalMessageSequencesView,
					meta: { requiresRetreat: false, requiresAdmin: true },
				},
				{
					path: 'settings/change-password',
					name: 'change-password',
					component: () => import('../views/ChangePasswordView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'settings/claude-access',
					name: 'claude-access',
					component: () => import('../views/ClaudeAccessView.vue'),
					meta: { requiresRetreat: false, requiresAdmin: true },
				},
				{
					path: 'retreats/:id/role-management',
					name: 'role-management',
					component: RetreatRoleManagementView,
					props: true,
					meta: { requiresRetreat: true, requiresAdmin: true },
				},
				{
					path: 'telemetry',
					name: 'telemetry',
					component: TelemetryDashboardView,
					meta: { requiresSuperadmin: true, requiresRetreat: false },
				},
				{
					path: 'help',
					name: 'help',
					component: HelpView,
					meta: { requiresRetreat: false },
				},
				{
					path: 'help/:section',
					name: 'help-section',
					component: HelpView,
					props: true,
					meta: { requiresRetreat: false },
				},
				// Community Routes
				{
					path: 'communities',
					name: 'communities',
					component: () => import('../views/CommunityListView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/pending',
					name: 'pending-communities',
					component: () => import('../views/PendingCommunitiesView.vue'),
					meta: { requiresRetreat: false, requiresSuperadmin: true },
				},
				{
					path: 'my-communities',
					name: 'my-communities',
					component: () => import('../views/MyCommunitiesView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id',
					name: 'community-dashboard',
					component: () => import('../views/CommunityDashboardView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/members',
					name: 'community-members',
					component: () => import('../views/CommunityMembersView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/meetings',
					name: 'community-meetings',
					component: () => import('../views/CommunityMeetingsView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/meetings/:meetingId/flyer',
					name: 'community-meeting-flyer',
					component: () => import('../views/CommunityMeetingFlyerView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/meetings/:meetingId/flyer/edit',
					name: 'community-meeting-flyer-edit',
					component: () => import('../views/CommunityMeetingFlyerEditView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/attendance/:meetingId',
					name: 'community-attendance',
					component: () => import('../views/CommunityAttendanceView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/attendance-stats',
					name: 'community-attendance-stats',
					component: () => import('../views/CommunityAttendanceStatsView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'communities/:id/admins',
					name: 'community-admins',
					component: () => import('../views/CommunityAdminsView.vue'),
					props: true,
					meta: { requiresRetreat: false, requiresAdmin: true },
				},
				{
					path: 'communities/:id/templates',
					name: 'community-templates',
					component: () => import('../views/CommunityMessageTemplatesView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				// Social Routes
				{
					path: 'profile',
					name: 'profile',
					component: () => import('../views/social/ProfileView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'profile/:id',
					name: 'public-profile',
					component: () => import('../views/social/PublicProfileView.vue'),
					props: true,
					meta: { requiresRetreat: false },
				},
				{
					path: 'social/search',
					name: 'search-users',
					component: () => import('../views/social/SearchUsersView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'social/friends',
					name: 'friends',
					component: () => import('../views/social/FriendsView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'social/followers',
					name: 'followers',
					component: () => import('../views/social/FollowersView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'testimonials',
					name: 'testimonials',
					component: () => import('../views/social/TestimonialsView.vue'),
					meta: { requiresRetreat: false },
				},
				{
					path: 'my-retreats',
					name: 'my-retreats',
					component: () => import('../views/social/MyRetreatsView.vue'),
					meta: { requiresRetreat: false },
				},
			],
		},
		// Catch stale/bookmarked URLs missing the /app prefix
		{
			path: '/retreats/:id/:section',
			redirect: (to) => ({
				path: `/app/retreats/${String(to.params.id)}/${String(to.params.section)}`,
			}),
		},
	],
});

// Handle chunk load failures that bypass vite:preloadError (e.g., direct navigation errors).
// Uses window.location.href (not reload) to navigate to the intended destination with fresh index.html.
router.onError((error, to) => {
	if (isChunkLoadError(error)) {
		const destination = to?.fullPath ?? '/';
		if (shouldReloadForChunkError()) {
			window.location.href = destination;
		}
	}
});

// Re-check auth status at most once every 5 minutes to detect expired sessions
// without hammering the API on every navigation.
let lastAuthCheck = 0;
const AUTH_RECHECK_INTERVAL = 5 * 60 * 1000; // 5 minutes

router.beforeEach(async (to, from, next) => {
	const auth = useAuthStore();

	// URL → store sync for retreat-scoped routes.
	// Without this, opening a bookmark/shared link to /app/retreats/<id>/<section>
	// while localStorage holds a different `selectedRetreatId` causes the
	// Sidebar's `immediate: true` watcher to router.replace() back to the
	// stored id, silently overriding the URL the user explicitly opened.
	// Treat the URL as source of truth so the store follows.
	const requiresRetreat = to.matched.some((record) => record.meta?.requiresRetreat);
	if (requiresRetreat && typeof to.params.id === 'string' && to.params.id) {
		const retreatStore = useRetreatStore();
		if (retreatStore.selectedRetreatId !== to.params.id) {
			retreatStore.selectRetreat(to.params.id);
		}
	}

	// Check if route explicitly doesn't require auth
	const requiresAuth = to.matched.some((record) => record.meta.requiresAuth !== false);
	const requiresSuperadmin = to.matched.some((record) => record.meta.requiresSuperadmin);

	// Debounced auth re-check: only call the API if enough time has passed.
	// Initial check happens in main.ts; this catches expired sessions mid-use.
	if (requiresAuth && Date.now() - lastAuthCheck > AUTH_RECHECK_INTERVAL) {
		await auth.checkAuthStatus();
		lastAuthCheck = Date.now();
	}

	if (requiresAuth && !auth.isAuthenticated) {
		next({ name: 'login' });
		return;
	}

	if (requiresSuperadmin) {
		const isSuperadmin = auth.userProfile?.roles?.some(
			(r: { role?: { name?: string } }) => r.role?.name === 'superadmin',
		);
		if (!auth.isAuthenticated || !isSuperadmin) {
			next({ name: 'login' });
			return;
		}
	}

	const requiresAdmin = to.matched.some((record) => record.meta.requiresAdmin);
	if (requiresAdmin) {
		const isAdmin = auth.userProfile?.roles?.some((r: { role?: { name?: string } }) =>
			['admin', 'superadmin', 'region_admin'].includes(r.role?.name ?? ''),
		);
		if (!auth.isAuthenticated || !isAdmin) {
			next({ name: 'login' });
			return;
		}
	}

	// Defensa en profundidad: el Sidebar ya oculta estos enlaces, pero una URL
	// escrita a mano no pasa por ahí. `requiresPermission` es 'resource:operation'
	// (hoy solo 'participant:health' en food/medicines-report/special-cases).
	const requiredPermission = to.matched
		.map((record) => record.meta?.requiresPermission as string | undefined)
		.find(Boolean);
	if (requiredPermission && auth.isAuthenticated) {
		// Mismo set combinado (global + rol del retiro) contra el que valida el
		// API: hasPermission, no retreatOnlyPermissions — ese restringía al rol
		// del retiro y redirigía a usuarios con un permiso global (p.ej.
		// participant:health) a los que el backend sí sirve.
		const { hasPermission, isSuperadmin } = useAuthPermissions();
		if (!isSuperadmin.value && !hasPermission(requiredPermission as Permission)) {
			next(
				typeof to.params.id === 'string' && to.params.id
					? { name: 'retreat-dashboard', params: { id: to.params.id } }
					: { name: 'home' },
			);
			return;
		}
	}

	if (to.name === 'login' && auth.isAuthenticated) {
		// Let the login handler handle the redirect after successful login
		next();
		return;
	}

	if (to.name === 'home' && auth.isAuthenticated) {
		// Redirect authenticated users to the most recent retreat's dashboard
		const retreatStore = useRetreatStore();
		try {
			await retreatStore.fetchRetreats();
		} catch (error) {
			console.error('Failed to fetch retreats during root path redirect:', error);
			// Fallback if fetching retreats fails - let the route render normally
			next();
			return;
		}

		if (retreatStore.mostRecentRetreat) {
			// Redirect to the most recent retreat's dashboard
			next({ name: 'retreat-dashboard', params: { id: retreatStore.mostRecentRetreat.id } });
			return;
		}

		// Fallback to walkers if no retreats exist
		next({ name: 'walkers' });
		return;
	}

	next();
});

// Track page views for telemetry
router.afterEach((to) => {
	const pageName = (to.name as string) || to.path;
	trackPageView(pageName);
});

export default router;
