<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { formatCurrency } from '@repo/utils';
import { useParticipantStore } from '@/stores/participantStore';
import { connectivity } from '@/offline/connectivity';
import { planOfflineEdit } from '@/offline/participantEdit';
import { useRetreatStore } from '@/stores/retreatStore';
import { useMyParticipantId } from '@/composables/useMyParticipantId';
import { useTableMesaStore } from '@/stores/tableMesaStore';
import { getPalanqueroOptions, sendEmailViaBackend, getSmtpConfig, listShirtTypes, getParticipantById, auditHealthDataExport } from '@/services/api';
import { useMessageTemplateStore } from '@/stores/messageTemplateStore';
import { useAuthPermissions } from '@/composables/useAuthPermissions';
import { convertHtmlToEmail, replaceAllVariables } from '@/utils/message';
import { participantMatchesTokens, searchTokens } from '@/utils/participantSearch';
import type { ParticipantData, RetreatData } from '@/utils/message';
import MessageDialog from './MessageDialog.vue';
import WhatsAppSendQueue from './WhatsAppSendQueue.vue';
import BulkEditParticipantsModal from './BulkEditParticipantsModal.vue';
import { useSavedSegmentStore } from '@/stores/savedSegmentStore';
import type { SavedSegment, SegmentFilters } from '@repo/types';
import { SENSITIVE_HEALTH_FIELDS } from '@repo/types';
import { useI18n } from 'vue-i18n';
import ExcelJS from 'exceljs';
import { createLocaleComparator } from '@/utils/sort';
import { hasBirthdayDuringRetreat as hasBirthdayInRetreatDates } from '@/utils/retreatBirthdays';

// Importa los componentes de UI necesarios
import { Button } from '@repo/ui';
import { Input } from '@repo/ui';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableCaption,
  TableFooter,
} from '@repo/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@repo/ui';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@repo/ui';
import ColumnSelector from './ColumnSelector.vue';
import EditParticipantForm from './EditParticipantForm.vue';
import ParticipantQuickPhoneEditor from './ParticipantQuickPhoneEditor.vue';
import ParticipantPaysAtHouseToggle from './ParticipantPaysAtHouseToggle.vue';
import ParticipantSpecialCaseToggle from './ParticipantSpecialCaseToggle.vue';
import FilterDialog from './FilterDialog.vue';
import ImportParticipantsModal from './ImportParticipantsModal.vue';
import ExportParticipantsModal from './ExportParticipantsModal.vue';
import { buildGoogleContactsCsv } from '../utils/googleContactsExport';
import TagBadge from './TagBadge.vue';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@repo/ui';


import { ArrowUpDown, Trash2, Edit, FileUp, FileDown, Columns, ListFilter, MoreVertical, Plus, X, Printer, RefreshCw, Search, Users, MessageSquare, RotateCcw, Send, Bookmark, AlertTriangle } from 'lucide-vue-next';
import { useToast } from '@repo/ui';
import { useRekaDialogFix } from '@/composables/useRekaDialogFix';

// Traducción (simulada, usa tu sistema de i18n)
//const $t = (key: string) => key.split('.').pop()?.replace(/([A-Z])/g, ' $1').replace(/^./, str => str.toUpperCase()) || key;

const props = withDefaults(defineProps<{
    type?: 'walker' | 'server' | 'waiting' | 'partial_server' | undefined,
    isCancelled?: boolean,
    columnsToShowInTable?: string[],
    columnsToShowInForm?: string[],
    columnsToEditInForm?: string[],
    /**
     * Table-visible columns that must NOT become editable in the dialog form.
     * The dialog's edit list unions the table's visible columns, so a column
     * that is visible for reading but owned by another surface needs to be
     * excluded explicitly (cellPhone in Palancas: the quick editor validates
     * it per country; the generic PUT does not).
     */
    columnsExcludedFromFormEdit?: string[],
    defaultFilters?: Record<string, any>,
    /**
     * Shows the attendance-confirmation control (the "Por contactar" button on
     * each row and its filter). It is palancas follow-up, so only PalancasView
     * turns it on; in the other lists it was in the way.
     */
    showAttendanceConfirmation?: boolean,
    /**
     * Shows the quick phone-edit ✏ next to the number in the cellPhone column
     * (walker's cell + both emergency-contact cells). Fixes in 2 clicks the
     * "their spouse registered them and left her own number" case; it is a
     * palancas flow, so only PalancasView turns it on.
     */
    inlinePhoneEdit?: boolean,
    /**
     * Shows the quick "paga en la casa" 🏠 toggle next to lastPaymentDate
     * (specs/pays-at-house): the palanquero marks the walker who committed to
     * pay on arrival. Palancas flow — only PalancasView turns it on.
     */
    inlinePaysAtHouseToggle?: boolean,
    /**
     * Shows the amber "caso especial" badge and its mark/unmark flag next to
     * the walker's first name (specs/special-case). Health regime: both need
     * participant:health. Palancas flow — only PalancasView turns it on.
     */
    inlineSpecialCaseBadge?: boolean,
}>(), {
    isCancelled: false,
    columnsToShowInTable: () => ['id_on_retreat', 'firstName', 'lastName', 'email', 'cellPhone', 'tableMesa.name'],
    columnsToShowInForm: () => [],
    columnsToEditInForm: () => [],
    columnsExcludedFromFormEdit: () => [],
    defaultFilters: () => ({}),
    showAttendanceConfirmation: false,
    inlinePhoneEdit: false,
    inlinePaysAtHouseToggle: false,
    inlineSpecialCaseBadge: false,
});

const { toast } = useToast();
const { t: $t } = useI18n();
// Menu items that open a dialog or print must be deferred past the menu close,
// or reka-ui leaves pointer-events:none on <body> and the page freezes.
const { deferOpen } = useRekaDialogFix();

// Get current route for view identification
const route = useRoute();
const currentViewName = computed(() => route.name as string || 'unknown');

// Stores de Pinia
const participantStore = useParticipantStore();
const { participants: allParticipants, loading, error } = storeToRefs(participantStore);
const retreatStore = useRetreatStore();
const { selectedRetreatId, serverRegistrationLink, walkerRegistrationLink } = storeToRefs(retreatStore);
const { tags } = storeToRefs(participantStore);

// País de la casa del retiro seleccionado: valida los teléfonos del editor
// rápido por país. GET /retreats manda la relation `house`, pero el tipo
// Retreat de @repo/types solo declara houseId (mismo cast que useFlyerContent).
const retreatCountry = computed<string | null>(
    () => (retreatStore.selectedRetreat as any)?.house?.country ?? null,
);

// Default identifier for the Google Contacts export: the retreat edition
// (`retreat_number_version`) prefixed with "Emaus" (e.g. "Emaus Del Valle II"),
// so coordinators don't type it on every export. Empty when the retreat has
// no version set (mismo cast que retreatCountry).
const googleContactsDefaultSuffix = computed(() => {
    const version = ((retreatStore.selectedRetreat as any)?.retreat_number_version ?? '').toString().trim();
    return version ? `Emaus ${version}` : '';
});
const messageTemplateStore = useMessageTemplateStore();
const { templates: allMessageTemplates } = storeToRefs(messageTemplateStore);
const tableMesaStore = useTableMesaStore();

// El participant vinculado al usuario logueado (match por email en el registro).
const myParticipantId = useMyParticipantId();

// Mesas del retiro donde el usuario logueado es líder o colíder.
const myTableIds = computed<string[]>(() => {
    const me = myParticipantId.value;
    if (!me) return [];
    return (tableMesaStore.tables || [])
        .filter((tt: any) => tt.lider?.id === me || tt.colider1?.id === me || tt.colider2?.id === me)
        .map((tt: any) => tt.id);
});

// El filtro "mi mesa" solo se ofrece si el usuario lidera al menos una mesa.
const canFilterByMyTable = computed(() => myTableIds.value.length > 0);
const showOnlyMyTable = ref(false);

// Filtro por estado de confirmación de asistencia (solo aplica a caminantes).
const attendanceFilter = ref<'all' | 'pending' | 'confirmed' | 'declined'>('all');

// Control de confirmación de asistencia por caminante (clic = avanza de estado).
const ATTENDANCE_NEXT: Record<string, 'pending' | 'confirmed' | 'declined'> = {
    pending: 'confirmed',
    confirmed: 'declined',
    declined: 'pending',
};
const attendanceMeta = (status?: string) => {
    const s = status || 'pending';
    if (s === 'confirmed') return { label: 'Confirmado', cls: 'bg-green-100 text-green-700 border-green-300', icon: '✓' };
    if (s === 'declined') return { label: 'No asiste', cls: 'bg-red-100 text-red-700 border-red-300', icon: '✕' };
    return { label: 'Por contactar', cls: 'bg-gray-100 text-gray-600 border-gray-300', icon: '•' };
};
const cycleAttendance = (p: any) => {
    const next = ATTENDANCE_NEXT[(p.attendanceConfirmation as string) || 'pending'];
    participantStore.setAttendanceConfirmation(p.id, next);
};

const palanqueroDisplayMap = ref<Record<string, string>>({});
// Raw options (value + label) kept for the bulk edit modal's Coord. Palancas select.
const palanqueroOptions = ref<{ value: string; label: string }[]>([]);

// Bulk email computed properties
const participantsWithEmail = computed(() =>
    bulkMessageParticipants.value.filter((p: any) => p.email && p.email.trim() !== '')
);
const participantsWithoutEmail = computed(() =>
    bulkMessageParticipants.value.filter((p: any) => !p.email || p.email.trim() === '')
);

const participants = computed(() => {
    if (props.type === undefined) {
        return allParticipants.value || [];
    }
    return (allParticipants.value || []).filter((p: any) => p.type === props.type);
});

// --- ESTADO LOCAL DEL COMPONENTE ---
const searchQuery = ref('');
const sortKey = ref('lastName');
const sortOrder = ref<'asc' | 'desc'>('asc');
const searchTimeoutId = ref<NodeJS.Timeout | null>(null);
const isColumnDialogOpen = ref(false);
const isImportDialogOpen = ref(false);
const isDeleteDialogOpen = ref(false);
const participantToDelete = ref<any>(null);
const isEditDialogOpen = ref(false);
const participantToEdit = ref<any>(null);
const editShirtTypes = ref<any[]>([]);
const isFilterDialogOpen = ref(false);
const isMessageDialogOpen = ref(false);
const messageParticipant = ref<any>(null);
const isBulkMessageDialogOpen = ref(false);
const bulkMessageParticipants = ref<any[]>([]);

// --- COLA DE ENVÍO WHATSAPP ASISTIDA (cada quien con su cuenta) ---
const isWhatsAppQueueOpen = ref(false);
const whatsAppQueueParticipants = ref<any[]>([]);

// --- SEGMENTOS GUARDADOS ---
const savedSegmentStore = useSavedSegmentStore();
const { segments: savedSegments } = storeToRefs(savedSegmentStore);
const isSaveSegmentDialogOpen = ref(false);
const newSegmentName = ref('');

// Bulk email sending state
const bulkEmailTemplate = ref('');
const bulkEmailMessage = ref('');
const bulkEmailSubject = ref('');
const bulkEmailSending = ref(false);
const bulkEmailProgress = ref(0);
const bulkEmailTotal = ref(0);
const bulkEmailResults = ref<{ success: number; failed: number; errors: string[] }>({ success: 0, failed: 0, errors: [] });
const bulkEmailPhase = ref<'compose' | 'sending' | 'results'>('compose');
const smtpConfigured = ref(false);
const isBulkEditDialogOpen = ref(false);
const bulkEditParticipants = ref<any[]>([]);

// --- BULK SELECTION ---
const selectedParticipants = ref<Set<string>>(new Set());
const isBulkDeleteDialogOpen = ref(false);

// --- EXPORT ---
const isExportDialogOpen = ref(false);
const exportSelectedColumns = ref<string[]>([]);

// Computed properties for bulk selection
const isAllSelected = computed(() =>
    filteredAndSortedParticipants.value.length > 0 &&
    selectedParticipants.value.size === filteredAndSortedParticipants.value.length
);

const isSomeSelected = computed(() =>
    selectedParticipants.value.size > 0 &&
    selectedParticipants.value.size < filteredAndSortedParticipants.value.length
);

const selectedCount = computed(() => selectedParticipants.value.size);

// --- FILTERS ---
const filters = ref<Record<string, any>>({});
const filterStatus = ref<'active' | 'canceled'>(props.defaultFilters?.isCancelled ? 'canceled' : 'active');
const isCancelled = computed(() => {
  if (props.isCancelled) {
    return true;
  }
  return filterStatus.value === 'canceled';
});

// Watch for filter changes
watch(filters, (newFilters) => {
  console.log('[Component] ParticipantList - Filters changed:', newFilters);
  // Sync local filters with store filters for API calls
  const actualFilters = extractFilters(newFilters);
  console.log('[Component] ParticipantList - Extracted filters:', actualFilters);
  
  // Merge retreatId which is mandatory
  if (selectedRetreatId.value) {
    actualFilters.retreatId = selectedRetreatId.value;
  }
  
  // Update store filters
  Object.keys(participantStore.filters).forEach(key => {
    delete participantStore.filters[key];
  });
  Object.assign(participantStore.filters, actualFilters);
  
  // Trigger API fetch for server-side filtering
  participantStore.fetchParticipants();
}, { deep: true });

// --- FILTER LOGIC HELPERS ---
const extractFilters = (obj: any): Record<string, any> => {
    if (!obj || typeof obj !== 'object') return {};
    
    // Deep clone to avoid mutating the original
    const result: Record<string, any> = {};
    
    Object.entries(obj).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            // Skip empty arrays (e.g., tagIds: [])
            if (Array.isArray(value) && value.length === 0) return;
            result[key] = value;
        }
    });
    
    return result;
};

const activeDynamicFiltersCount = computed(() => {
    const actualFilters = extractFilters(filters.value);
    return Object.values(actualFilters).filter(v => v !== undefined && v !== null && v !== '').length;
});

const activeFiltersList = computed(() => {
    const list: { key: string; label: string; value: any; type: 'search' | 'status' | 'dynamic' }[] = [];
    
    if (searchQuery.value) {
        list.push({ 
            key: 'search', 
            label: $t('common.searchPlaceholder'), 
            value: searchQuery.value, 
            type: 'search' 
        });
    }
    
    if (filterStatus.value === 'canceled') {
        list.push({ 
            key: 'status', 
            label: $t('participants.status.title'), 
            value: $t('participants.status.canceled'), 
            type: 'status' 
        });
    }
    
    const actualFilters = extractFilters(filters.value);
    Object.entries(actualFilters).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            const col = allColumns.value.find(c => c.key === key);
            const label = col ? $t(col.label) : key;
            let displayValue = value;

            // Handle boolean filters
            if (typeof value === 'boolean') {
                displayValue = value ? $t('common.yes') : $t('common.no');
            }
            // tshirtSize: show raw code as configured per retreat (no i18n mapping).
            else if (key === 'tshirtSize') {
                displayValue = String(value);
            }
            // Handle paymentStatus filter
            else if (key === 'paymentStatus') {
                displayValue = $t(`participants.filters.options.paymentStatus.${value}`);
            }
            // Handle maritalStatus filter
            else if (key === 'maritalStatus') {
                displayValue = $t(`participants.filters.options.maritalStatus.${value}`);
            }
            // Handle unassigned value
            else if (value === 'unassigned') {
                displayValue = $t('participants.filters.options.unassigned');
            }
            // Handle tagIds filter
            else if (key === 'tagIds' && Array.isArray(value) && value.length > 0) {
                const tagNames = value.map(id => {
                    const tag = tags.value.find(t => t.id === id);
                    return tag ? tag.name : id;
                });
                displayValue = tagNames.join(', ');
            }

            list.push({ key, label, value: displayValue, type: 'dynamic' });
        }
    });
    
    return list;
});

const removeFilter = (filterKey: string, type: 'search' | 'status' | 'dynamic') => {
    if (type === 'search') {
        searchQuery.value = '';
    } else if (type === 'status') {
        filterStatus.value = 'active';
    } else {
        const newFilters = { ...filters.value };
        delete newFilters[filterKey];
        filters.value = newFilters;
    }
};

const clearAllFilters = () => {
    searchQuery.value = '';
    filterStatus.value = 'active';
    filters.value = { ...props.defaultFilters };
    
    // Also clear store filters to trigger a fresh fetch
    Object.keys(participantStore.filters).forEach(key => {
        delete participantStore.filters[key];
    });
    if (selectedRetreatId.value) {
        participantStore.filters.retreatId = selectedRetreatId.value;
    }
    participantStore.fetchParticipants();
};


// --- DEFINICIÓN Y VISIBILIDAD DE COLUMNAS ---
const { hasPermission } = useAuthPermissions();
const canViewScholarshipAmount = computed(() =>
    hasPermission('participant:viewScholarshipAmount' as any),
);
const canViewHealthData = computed(() => hasPermission('participant:health'));

// Columnas de salud/contacto de emergencia — solo visibles/seleccionables con
// participant:health (admin/treasurer/logistics/communications/superadmin), no
// con el participant:read general (hasta regular_server lo tiene).
// The list is shared with the API gate (@repo/types): if they drift, the form
// shows a field whose save the API rejects with 403.
const HEALTH_COLUMN_KEYS = new Set<string>(SENSITIVE_HEALTH_FIELDS);

const baseColumns = ref([
    { key: 'id_on_retreat', label: 'participants.fields.id' },
    { key: 'type', label: 'participants.fields.type' },
    { key: 'firstName', label: 'participants.fields.firstName' },
    { key: 'lastName', label: 'participants.fields.lastName' },
    { key: 'nickname', label: 'participants.fields.nickname' },
    { key: 'tableMesa.name', label: 'participants.fields.table' },
    { key: 'birthDate', label: 'participants.fields.birthDate' },
    { key: 'maritalStatus', label: 'participants.fields.maritalStatus' },
    // Retiros de parejas: género (esposo/esposa) y cónyuge vinculado.
    { key: 'gender', label: 'participants.fields.gender' },
    { key: 'spouseName', label: 'participants.fields.spouseName' },
    { key: 'street', label: 'participants.fields.street' },
    { key: 'houseNumber', label: 'participants.fields.houseNumber' },
    { key: 'postalCode', label: 'participants.fields.postalCode' },
    { key: 'neighborhood', label: 'participants.fields.neighborhood' },
    { key: 'city', label: 'participants.fields.city' },
    { key: 'state', label: 'participants.fields.state' },
    { key: 'country', label: 'participants.fields.country' },
    { key: 'parish', label: 'participants.fields.parish' },
    { key: 'homePhone', label: 'participants.fields.homePhone' },
    { key: 'workPhone', label: 'participants.fields.workPhone' },
    { key: 'cellPhone', label: 'participants.fields.cellPhone' },
    { key: 'email', label: 'participants.fields.email' },
    { key: 'occupation', label: 'participants.fields.occupation' },
    { key: 'snores', label: 'participants.fields.snores' },
    { key: 'hasMedication', label: 'participants.fields.hasMedication' },
    { key: 'medicationDetails', label: 'participants.fields.medicationDetails' },
    { key: 'medicationSchedule', label: 'participants.fields.medicationSchedule' },
    { key: 'hasDietaryRestrictions', label: 'participants.fields.hasDietaryRestrictions' },
    { key: 'dietaryRestrictionsDetails', label: 'participants.fields.dietaryRestrictionsDetails' },
    { key: 'disabilitySupport', label: 'participants.fields.disabilitySupport' },
    { key: 'sacraments', label: 'participants.fields.sacraments' },
    { key: 'emergencyContact1Name', label: 'participants.fields.emergencyContact1Name' },
    { key: 'emergencyContact1Relation', label: 'participants.fields.emergencyContact1Relation' },
    { key: 'emergencyContact1HomePhone', label: 'participants.fields.emergencyContact1HomePhone' },
    { key: 'emergencyContact1WorkPhone', label: 'participants.fields.emergencyContact1WorkPhone' },
    { key: 'emergencyContact1CellPhone', label: 'participants.fields.emergencyContact1CellPhone' },
    { key: 'emergencyContact1Email', label: 'participants.fields.emergencyContact1Email' },
    { key: 'emergencyContact2Name', label: 'participants.fields.emergencyContact2Name' },
    { key: 'emergencyContact2Relation', label: 'participants.fields.emergencyContact2Relation' },
    { key: 'emergencyContact2HomePhone', label: 'participants.fields.emergencyContact2HomePhone' },
    { key: 'emergencyContact2WorkPhone', label: 'participants.fields.emergencyContact2WorkPhone' },
    { key: 'emergencyContact2CellPhone', label: 'participants.fields.emergencyContact2CellPhone' },
    { key: 'emergencyContact2Email', label: 'participants.fields.emergencyContact2Email' },
    { key: 'tshirtSize', label: 'participants.fields.tshirtSize' },
    { key: 'invitedBy', label: 'participants.fields.invitedBy' },
    { key: 'isInvitedByEmausMember', label: 'participants.fields.isInvitedByEmausMember' },
    { key: 'inviterHomePhone', label: 'participants.fields.inviterHomePhone' },
    { key: 'inviterWorkPhone', label: 'participants.fields.inviterWorkPhone' },
    { key: 'inviterCellPhone', label: 'participants.fields.inviterCellPhone' },
    { key: 'inviterEmail', label: 'participants.fields.inviterEmail' },
    { key: 'pickupLocation', label: 'participants.fields.pickupLocation' },
    { key: 'arrivesOnOwn', label: 'participants.fields.arrivesOnOwn' },
    { key: 'lastPaymentDate', label: 'participants.fields.lastPaymentDate' },
    { key: 'totalPaid', label: 'participants.fields.totalPaid' },
    { key: 'paymentRemaining', label: 'participants.fields.paymentRemaining' },
    { key: 'paymentStatus', label: 'participants.fields.paymentStatus' },
    { key: 'isScholarship', label: 'participants.fields.isScholarship' },
    { key: 'scholarshipAmount', label: 'participants.fields.scholarshipAmount' },
    { key: 'mealCount', label: 'participants.fields.mealCount' },
    { key: 'takesFridayMeal', label: 'participants.fields.takesFridayMeal' },
    { key: 'palancasCoordinator', label: 'participants.fields.palancasCoordinator' },
    { key: 'palancasRequested', label: 'participants.fields.palancasRequested' },
    // Count field (what the bulk modal and the individual form capture). The legacy
    // `palancasReceived` prose column is gone from the list; formatCell still shows
    // it as a fallback for fichas that were never migrated to a number.
    { key: 'palancasReceivedCount', label: 'participants.fields.palancasReceivedCount' },
    { key: 'palancasNotes', label: 'participants.fields.palancasNotes' },
    { key: 'requestsSingleRoom', label: 'participants.fields.requestsSingleRoom' },
    { key: 'isCancelled', label: 'participants.fields.isCancelled' },
    { key: 'notes', label: 'participants.fields.notes' },
    { key: 'registrationDate', label: 'participants.fields.registrationDate' },
    { key: 'lastUpdatedDate', label: 'participants.fields.lastUpdatedDate' },
    { key: 'retreatId', label: 'participants.fields.retreatId' },
    { key: 'tableId', label: 'participants.fields.tableId' },
    { key: 'tags', label: 'participants.fields.tags' },
    { key: 'retreatBed.roomNumber', label: 'rooms.roomNumber' },
    { key: 'messageCount', label: 'participants.fields.messageCount' },
]);

// Whether the current user may see a column (e.g. scholarshipAmount, health).
// The edit form applies it too: the view's own form columns
// (columnsToShowInForm/columnsToEditInForm) skipped it and showed `notes` to
// users without participant:health, whose save the API rejects with 403.
const isColumnAllowed = (key: string) => {
    if (key === 'scholarshipAmount') return canViewScholarshipAmount.value;
    if (HEALTH_COLUMN_KEYS.has(key)) return canViewHealthData.value;
    return true;
};

const allColumns = computed(() => baseColumns.value.filter((c) => isColumnAllowed(c.key)));

const longTextColumns = new Set([
    'notes', 'palancasNotes', 'medicationDetails',
    'dietaryRestrictionsDetails', 'disabilitySupport', 'medicationSchedule',
    'pickupLocation'
]);

// Initialize visible columns from store or props
const visibleColumns = ref<string[]>([]);

// Load saved columns and initialize state on mount
onMounted(() => {
    console.log('[Component] ParticipantList - Mounted');
    // allColumns (baseColumns filtrado por permisos) es el universo válido: el
    // store descarta del saved las claves que ya no existen (columnas quitadas
    // o de salud tras revocar participant:health). El watcher de abajo
    // re-persiste la lista saneada, así el localStorage se limpia solo.
    const validKeys = allColumns.value.map((c) => c.key);
    const savedColumns = participantStore.getColumnSelection(
        currentViewName.value,
        props.columnsToShowInTable,
        validKeys,
    );
    visibleColumns.value = [...savedColumns];
    filters.value = { ...props.defaultFilters };
    
    if (selectedRetreatId.value) {
        participantStore.fetchTags(selectedRetreatId.value);
        savedSegmentStore.fetchForRetreat(selectedRetreatId.value);
    }

    // Add keyboard shortcuts
    document.addEventListener('keydown', handleKeyboardShortcuts);
});

// Watch for column changes and save to store
watch(visibleColumns, (newColumns) => {
    if (newColumns && newColumns.length > 0) {
        participantStore.saveColumnSelection(currentViewName.value, newColumns);
    }
}, { deep: true });

const toggleColumn = (key: string) => {
    const index = visibleColumns.value.indexOf(key);
    if (index > -1) {
        visibleColumns.value.splice(index, 1);
    } else {
        visibleColumns.value.push(key);
    }
};
// Watch for retreat changes to fetch tags and palanquero options
watch(selectedRetreatId, async (newId) => {
    // Al cambiar de retiro cambian las mesas; resetea el toggle de "mi mesa".
    showOnlyMyTable.value = false;
    if (newId) {
        participantStore.fetchTags(newId);
        savedSegmentStore.fetchForRetreat(newId);
        // Carga las mesas para saber si el usuario es líder/colíder (filtro "mi mesa").
        if (myParticipantId.value) {
            tableMesaStore.fetchTables();
        }
        try {
            const options = await getPalanqueroOptions(newId);
            const map: Record<string, string> = {};
            for (const opt of options) {
                map[opt.value] = opt.label;
            }
            palanqueroDisplayMap.value = map;
            palanqueroOptions.value = options;
        } catch (e) {
            console.error('Error loading palanquero options:', e);
        }
    }
}, { immediate: true });

// --- COMPUTED: PARTICIPANTES FILTRADOS Y ORDENADOS ---
const filteredAndSortedParticipants = computed(() => {
    let result = [...participants.value];

    // 1. Filtrar por búsqueda
    // Matching against the participant's whole text: "juan perez" has to find
    // someone whose first and last name live in separate fields, and "perez"
    // has to find "Pérez".
    const searchWords = searchTokens(searchQuery.value);
    if (searchWords.length > 0) {
        result = result.filter(p => participantMatchesTokens(p, searchWords, { includeEmail: true }));
    }

    // Filtro "solo participantes de mi mesa" (si el usuario es líder/colíder).
    if (showOnlyMyTable.value && myTableIds.value.length > 0) {
        const ids = myTableIds.value;
        result = result.filter((p: any) => p.tableId && ids.includes(p.tableId));
    }

    // Filtro por estado de confirmación de asistencia.
    if (attendanceFilter.value !== 'all') {
        result = result.filter((p: any) => (p.attendanceConfirmation || 'pending') === attendanceFilter.value);
    }

    const actualFilters = extractFilters(filters.value);
    const activeFilters = Object.entries(actualFilters).filter(([, value]) => value !== undefined && value !== null && value !== '');

    if (activeFilters.length > 0) {
        result = result.filter(p => {
            const matches = activeFilters.every(([key, value]) => {
                // Handle tagIds filter
                if (key === 'tagIds' && Array.isArray(value) && value.length > 0) {
                    if (!p.tags || !Array.isArray(p.tags)) return false;
                    const pTags = p.tags as any[];
                    return value.some(tagId => pTags.some((pt: any) => pt.tagId === tagId));
                }

                const participantValue = getNestedProperty(p, key);

                // Handle boolean filters (exact match)
                if (typeof value === 'boolean') {
                    return participantValue === value;
                }

                // Handle "unassigned" special value for relational fields
                if (value === 'unassigned') {
                    if (key === 'tableMesa.name') {
                        return !p.tableMesa || !p.tableMesa.name;
                    }
                    if (key === 'retreatBed.roomNumber') {
                        return !p.retreatBed || !p.retreatBed.roomNumber;
                    }
                    // For other fields, treat null/undefined as unassigned
                    return participantValue === null || participantValue === undefined || participantValue === '';
                }

                // 'owing' no es un estado del getter: es saldo pendiente > 0
                // (unpaid + partial) — mismo criterio que el backend (#32).
                // getNestedProperty: el tipo del store no trae los getters del
                // backend (paymentRemaining llega en el payload del listado).
                if (key === 'paymentStatus' && value === 'owing') {
                    return Number(getNestedProperty(p, 'paymentRemaining') || 0) > 0;
                }

                // Handle text partial matching for city, parish, disabilitySupport
                if (key === 'city' || key === 'parish' || key === 'disabilitySupport') {
                    const filterValue = String(value).toLowerCase();
                    const participantStr = String(participantValue || '').toLowerCase();
                    return participantStr.includes(filterValue);
                }

                // Handle exact match for other fields (tshirtSize, maritalStatus, paymentStatus, etc.)
                return String(participantValue).toLowerCase() === String(value).toLowerCase();
            });
            return matches;
        });
    }

    // 3. Ordenar
    if (sortKey.value) {
        const compare = createLocaleComparator('es', sortOrder.value);
        const key = sortKey.value;
        result.sort((a, b) => {
            let valA = getNestedProperty(a, key);
            let valB = getNestedProperty(b, key);

            // Ordenar palancasCoordinator por su label mostrado, no por el id crudo
            if (key === 'palancasCoordinator') {
                valA = valA ? (palanqueroDisplayMap.value[valA] || valA) : valA;
                valB = valB ? (palanqueroDisplayMap.value[valB] || valB) : valB;
            }
            return compare(valA, valB);
        });
    }

    return result;
});

// Helper para obtener valores de propiedades anidadas (ej. 'tableMesa.name')
const getNestedProperty = (obj: any, path: string) => {
    const result = path.split('.').reduce((acc, part) => acc && acc[part], obj);
    return result;
};

// Función para verificar si el cumpleaños del participante cae durante el retiro
const hasBirthdayDuringRetreat = (participant: any) => {
    const currentRetreat = retreatStore.selectedRetreat || retreatStore.mostRecentRetreat;
    if (!currentRetreat) return false;
    return hasBirthdayInRetreatDates(participant.birthDate, currentRetreat.startDate, currentRetreat.endDate);
};

const formatCell = (participant: any, colKey: string) => {
    const value = getNestedProperty(participant, colKey);

    // Handle tags array - return as comma-separated list for text display
    if (colKey === 'tags') {
        if (!value || !Array.isArray(value) || value.length === 0) return 'N/A';
        return value.map((t: any) => t.tag?.name || t.name || '').filter(Boolean).join(', ');
    }

    // Handle date formatting
    if (['birthDate', 'registrationDate', 'lastUpdatedDate'].includes(colKey)) {
        if (!value) return 'N/A';
        const date = new Date(value);
        const year = date.getUTCFullYear();
        const month = String(date.getUTCMonth() + 1).padStart(2, '0');
        const day = String(date.getUTCDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    // Handle lastPaymentDate field - use computed property from API
    if (colKey === 'lastPaymentDate') {
        const paymentDate = participant.lastPaymentDate;
        if (!paymentDate) return 'N/A';
        // Use existing date formatting logic for consistency
        const date = new Date(paymentDate);
        const year = date.getUTCFullYear();
        const month = String(date.getUTCMonth() + 1).padStart(2, '0');
        const day = String(date.getUTCDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    // Handle totalPaid field - use calculated totalPaid from API
    if (colKey === 'totalPaid') {
        return formatCurrency(participant.totalPaid || 0);
    }

    // Falta por pagar (balance): 0 = paz y salvo; > 0 = aún debe.
    if (colKey === 'paymentRemaining') {
        return formatCurrency(participant.paymentRemaining || 0);
    }

    // Scholarship amount — gated currency field for treasurer/admin.
    if (colKey === 'scholarshipAmount') {
        const raw = participant.scholarshipAmount;
        if (raw === null || raw === undefined || raw === '') return 'N/A';
        const amount = Number(raw);
        if (!Number.isFinite(amount)) return 'N/A';
        return formatCurrency(amount);
    }

    // Letters received: show the numeric count (what the forms capture and the
    // hitos/counters read). The legacy prose stays as a fallback for fichas that
    // were never migrated to a number, mirroring the individual form's hint
    // ("estaba anotado como texto: …").
    if (colKey === 'palancasReceivedCount') {
        if (value !== null && value !== undefined && value !== '') return String(value);
        const legacyProse = participant.palancasReceived;
        return legacyProse ? legacyProse : 'N/A';
    }

    // Handle paymentStatus field - use computed property from API
    if (colKey === 'paymentStatus') {
        const status = participant.paymentStatus || 'unpaid';
        const statusMap: Record<string, string> = {
            'paid': 'Pagado',
            'partial': 'Parcial',
            'unpaid': 'No pagado',
            'overpaid': 'Sobre-pagado',
            'scholarship': 'Becado',
            'pays_at_house': '🏠 Paga en la casa'
        };
        return statusMap[status] || status;
    }

    // Handle boolean values
    if (typeof value === 'boolean') {
        return value ? $t('common.yes') : $t('common.no');
    }

    return value != null && value !== '' ? value : 'N/A';
};

const getCellContent = (participant: any, colKey: string) => {
    const value = getNestedProperty(participant, colKey);

    if (colKey === 'birthDate' && hasBirthdayDuringRetreat(participant)) {
        const formattedDate = formatCell(participant, colKey);
        return {
            value: formattedDate,
            hasBirthday: true,
            hasPaymentStatus: false
        };
    }

    if (colKey === 'firstName' && hasBirthdayDuringRetreat(participant)) {
        return {
            value: value || 'N/A',
            hasBirthday: true,
            hasPaymentStatus: false
        };
    }

    // Add payment status indicator for totalPaid / paymentRemaining amounts
    if (colKey === 'totalPaid' || colKey === 'paymentRemaining') {
        const paymentStatus = participant.paymentStatus || 'unpaid';
        const formattedAmount = formatCell(participant, colKey);

        return {
            value: formattedAmount,
            hasBirthday: false,
            hasPaymentStatus: true,
            paymentStatus
        };
    }

    // Add payment status indicator for paymentStatus column
    if (colKey === 'paymentStatus') {
        const formattedStatus = formatCell(participant, colKey);
        const paymentStatus = participant.paymentStatus || 'unpaid';

        return {
            value: formattedStatus,
            hasBirthday: false,
            hasPaymentStatus: true,
            paymentStatus
        };
    }

    if (colKey === 'palancasCoordinator' && value) {
        return {
            value: palanqueroDisplayMap.value[value] || value,
            hasBirthday: false,
            hasPaymentStatus: false
        };
    }

    return {
        value: formatCell(participant, colKey),
        hasBirthday: false,
        hasPaymentStatus: false
    };
};

const formColumnsToShow = computed(() => {
    const combined = new Set([...props.columnsToShowInForm, ...visibleColumns.value]);
    return Array.from(combined).filter(isColumnAllowed);
});

// The dialog's layout mode is declared by the hosting view through
// columnsToShowInForm (PalancasView always includes 'palancasCoordinator'
// there). It must NOT be derived from formColumnsToShow: that union also
// carries the user's column-picker preferences, so a walker list with the
// palanca columns shown used to flip the whole edit dialog (title included)
// into palancas mode.
const editFormMode = computed<'default' | 'palancas'>(() =>
    props.columnsToShowInForm.includes('palancasCoordinator') ? 'palancas' : 'default',
);

const formColumnsToEdit = computed(() => {
    const combined = new Set([...props.columnsToEditInForm, ...visibleColumns.value]);
    const nonEditableSystemKeys = [
        'id', 'id_on_retreat', 'email', 'registrationDate',
        'lastUpdatedDate', 'retreatId', 'tableId'
    ];
    return Array.from(combined)
        .filter(key => !nonEditableSystemKeys.includes(key) && isColumnAllowed(key))
        .filter(key => !props.columnsExcludedFromFormEdit.includes(key));
});


// --- MANEJO DE ACCIONES ---

const handleSort = (key: string) => {
    if (sortKey.value === key) {
        sortOrder.value = sortOrder.value === 'asc' ? 'desc' : 'asc';
    } else {
        sortKey.value = key;
        sortOrder.value = 'asc';
    }
};

const openRegistrationLink = () => {
    const link = props.type === 'walker' ? walkerRegistrationLink.value : serverRegistrationLink.value;
    if (link) {
        window.open(link, '_blank');
    }
};

const handlePrint = () => {
    window.print();
};

const openDeleteDialog = (participant: any) => {
    participantToDelete.value = participant;
    isDeleteDialogOpen.value = true;
};

const confirmDelete = async () => {
    if (participantToDelete.value) {
        await participantStore.deleteParticipant(participantToDelete.value.id);
        toast({
            title: $t('participants.delete.SuccessTitle'),
            description: `${participantToDelete.value.firstName} ${participantToDelete.value.lastName} ${$t('participants.delete.SuccessDesc')}`,
        });
    }
    isDeleteDialogOpen.value = false;
    participantToDelete.value = null;
};

const reactivateParticipant = async (participant: any) => {
    try {
        // Pass contextRetreatId so the per-retreat row for the active retreat
        // is updated, not the participant's "primary" retreat.
        await participantStore.updateParticipant(participant.id, {
            ...participant,
            isCancelled: false,
            contextRetreatId: selectedRetreatId.value,
        });
        toast({
            title: $t('participants.reactivate.successTitle'),
            description: `${participant.firstName} ${participant.lastName} ${$t('participants.reactivate.successDesc')}`,
        });
    } catch (error) {
        // toast already shown by store
    }
};

// El mini-editor de teléfonos (tabla o diálogo) o el diálogo de corrección de
// correo actualizaron la ficha. Para walkers participantToEdit comparte
// referencia con la fila, así que esto es defensa ante copias (servers abren
// el diálogo con un spread). Cada flujo manda solo sus campos.
const onParticipantPatched = (result: {
    id: string;
    email?: string;
    cellPhone?: string;
    emergencyContact1CellPhone?: string;
    emergencyContact2CellPhone?: string | null;
    aiAssistantOptOut?: boolean;
}) => {
    if (participantToEdit.value?.id === result.id) {
        Object.assign(participantToEdit.value, result);
    }
};

const openEditDialog = async (participant: any) => {
    participantToEdit.value = participant;
    isEditDialogOpen.value = true;
    // Solo cargar shirt types y tallas para servidores, no para caminantes
    if (props.type !== 'walker') {
        const retreatId = participant?.retreatId || selectedRetreatId.value;
        if (retreatId) {
            try {
                const [fullParticipant, shirtTypes] = await Promise.all([
                    getParticipantById(participant.id, retreatId),
                    listShirtTypes(retreatId),
                ]);
                // Merge para preservar datos del list y agregar shirtSizes del full fetch
                participantToEdit.value = { ...participant, shirtSizes: fullParticipant.shirtSizes ?? [] };
                editShirtTypes.value = shirtTypes;
            } catch {
                editShirtTypes.value = [];
            }
        } else {
            editShirtTypes.value = [];
        }
    } else {
        editShirtTypes.value = [];
    }
};

const openMessageDialog = (participant: any) => {
    messageParticipant.value = participant;
    isMessageDialogOpen.value = true;
};

const bulkMessageSelected = async () => {
    const selectedIds = Array.from(selectedParticipants.value);
    const selectedData = filteredAndSortedParticipants.value.filter((p: any) =>
        selectedIds.includes(p.id)
    );
    bulkMessageParticipants.value = selectedData;

    // Reset state
    bulkEmailPhase.value = 'compose';
    bulkEmailTemplate.value = '';
    bulkEmailMessage.value = '';
    bulkEmailSubject.value = '';
    bulkEmailProgress.value = 0;
    bulkEmailTotal.value = 0;
    bulkEmailResults.value = { success: 0, failed: 0, errors: [] };
    bulkEmailSending.value = false;

    // Check SMTP config
    try {
        const config = await getSmtpConfig();
        smtpConfigured.value = config?.configured ?? false;
    } catch {
        smtpConfigured.value = false;
    }

    // Load templates
    if (selectedRetreatId.value) {
        messageTemplateStore.fetchTemplates(selectedRetreatId.value);
    }

    isBulkMessageDialogOpen.value = true;
};

// Abre la cola de envío WhatsApp asistida con los participantes seleccionados.
const openWhatsAppQueue = () => {
    const selectedIds = Array.from(selectedParticipants.value);
    whatsAppQueueParticipants.value = filteredAndSortedParticipants.value.filter((p: any) =>
        selectedIds.includes(p.id),
    );
    if (selectedRetreatId.value) {
        messageTemplateStore.fetchTemplates(selectedRetreatId.value);
    }
    isWhatsAppQueueOpen.value = true;
};

// --- SEGMENTOS GUARDADOS ---
// Mapea el estado de filtros actual de la lista a la forma persistible.
const currentFiltersAsSegment = (): SegmentFilters => {
    const f = filters.value || {};
    return {
        tagIds: Array.isArray(f.tagIds) && f.tagIds.length ? [...f.tagIds] : undefined,
        paymentStatus: f.paymentStatus || undefined,
        maritalStatus: f.maritalStatus || undefined,
        attendanceFilter: attendanceFilter.value !== 'all' ? attendanceFilter.value : undefined,
        cancelStatus: filterStatus.value,
        search: searchQuery.value || undefined,
    };
};

// Reaplica un segmento guardado a los filtros de la lista.
const applySegment = (seg: SavedSegment) => {
    const f = (seg.filters || {}) as SegmentFilters;
    const newFilters: Record<string, any> = {};
    if (f.tagIds && f.tagIds.length) newFilters.tagIds = [...f.tagIds];
    if (f.paymentStatus) newFilters.paymentStatus = f.paymentStatus;
    if (f.maritalStatus) newFilters.maritalStatus = f.maritalStatus;
    filters.value = newFilters;
    // Los segmentos son del retiro, no de la vista: aplicar el filtro de
    // confirmación donde no se muestra el control dejaría la lista filtrada
    // sin forma de verlo ni quitarlo.
    attendanceFilter.value = props.showAttendanceConfirmation ? f.attendanceFilter || 'all' : 'all';
    filterStatus.value = f.cancelStatus || 'active';
    searchQuery.value = f.search || '';
    toast({ title: $t('segments.applied', { name: seg.name }) });
};

const saveCurrentSegment = async () => {
    if (!newSegmentName.value.trim() || !selectedRetreatId.value) return;
    try {
        await savedSegmentStore.create({
            name: newSegmentName.value.trim(),
            scope: 'retreat',
            retreatId: selectedRetreatId.value,
            filters: currentFiltersAsSegment(),
        });
        toast({ title: $t('segments.saved', { name: newSegmentName.value.trim() }) });
        newSegmentName.value = '';
        isSaveSegmentDialogOpen.value = false;
    } catch (e: any) {
        toast({ title: $t('segments.saveError'), variant: 'destructive' });
    }
};

const deleteSegment = async (seg: SavedSegment) => {
    try {
        await savedSegmentStore.remove(seg.id);
        toast({ title: $t('segments.deleted', { name: seg.name }) });
    } catch {
        toast({ title: $t('segments.deleteError'), variant: 'destructive' });
    }
};

const onSegmentSelect = (segmentId: string) => {
    if (!segmentId) return;
    const seg = savedSegments.value.find((s) => s.id === segmentId);
    if (seg) applySegment(seg);
};

const bulkEditSelected = () => {
    const selectedIds = Array.from(selectedParticipants.value);
    const selectedData = filteredAndSortedParticipants.value.filter((p: any) =>
        selectedIds.includes(p.id)
    );
    bulkEditParticipants.value = selectedData;
    isBulkEditDialogOpen.value = true;
};

const handleUpdateParticipant = async (
    updatedParticipant: any,
    changes?: { dirtyKeys: string[]; labels: Record<string, string> },
) => {
    // Without signal only some fields can wait for it (specs/offline-mode, D13):
    // the changed ones of that list travel alone, with the values they had.
    if (!connectivity.online) {
        const plan = planOfflineEdit(participantToEdit.value, updatedParticipant, changes?.dirtyKeys ?? []);
        if (plan.blocked.length > 0) {
            // Nothing is saved; the dialog stays open with what was typed.
            toast({
                title: $t('offline.edit.blockedTitle'),
                description: $t('offline.edit.blocked', {
                    fields: plan.blocked.map((key) => changes?.labels?.[key] || key).join(', '),
                }),
                variant: 'destructive',
            });
            return;
        }
        if (Object.keys(plan.patch).length === 0) {
            isEditDialogOpen.value = false;
            return;
        }
        await participantStore.updateParticipant(updatedParticipant.id, {
            ...plan.patch,
            expectedValues: plan.expectedValues,
            contextRetreatId: selectedRetreatId.value,
        } as any);
        toast({ title: $t('offline.queued.title'), description: $t('offline.queued.description') });
        isEditDialogOpen.value = false;
        return;
    }
    await participantStore.updateParticipant(updatedParticipant.id, {
        ...updatedParticipant,
        contextRetreatId: selectedRetreatId.value,
    });
    toast({
        title: $t('participants.update.successTitle'),
        description: $t('participants.update.successDesc'),
    });
    isEditDialogOpen.value = false;
};

const toggleFilterStatus = () => {
  filterStatus.value = filterStatus.value === 'active' ? 'canceled' : 'active';
};

// --- IMPORTACIÓN / EXPORTACIÓN ---

// Deja constancia (best-effort, sin bloquear la descarga) cuando el archivo
// exportado incluye columnas de salud/contacto de emergencia — ver
// SENSITIVE_HEALTH_FIELDS (@repo/types). La condición se cruza
// contra allColumns (lo que la sesión puede exportar de verdad): una clave de
// salud rancia del localStorage, de una columna que el usuario ya no puede ver,
// hacía disparar la auditoría de un archivo que no traía esos datos.
const auditExportIfIncludesHealth = (columnKeys: string[], count: number, format: string) => {
    const exportable = new Set(allColumns.value.map((c) => c.key));
    if (columnKeys.some((key) => exportable.has(key) && HEALTH_COLUMN_KEYS.has(key))) {
        void auditHealthDataExport(selectedRetreatId.value ?? undefined, count, format);
    }
};

const exportData = async (format: 'csv' | 'xlsx') => {
    const dataToExport = filteredAndSortedParticipants.value.map(p => {
        const record: { [key: string]: any } = {};
        visibleColumns.value.forEach(colKey => {
            const col = allColumns.value.find(c => c.key === colKey);
            if (col) {
                 record[$t(col.label)] = getNestedProperty(p, col.key);
            }
        });
        return record;
    });
    auditExportIfIncludesHealth(visibleColumns.value, dataToExport.length, format);

    if (format === 'xlsx') {
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Participants');

        // Agregar encabezados
        if (dataToExport.length > 0) {
            const headers = Object.keys(dataToExport[0]);
            worksheet.addRow(headers);

            // Agregar datos
            dataToExport.forEach(row => {
                worksheet.addRow(Object.values(row));
            });
        }

        // Configurar estilo para encabezados
        const headerRow = worksheet.getRow(1);
        headerRow.font = { bold: true };
        headerRow.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFE0E0E0' }
        };

        // Generar archivo
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `participants_${props.type}_${new Date().toISOString().slice(0, 10)}.xlsx`;
        a.click();
        window.URL.revokeObjectURL(url);
    } else if (format === 'csv') {
        // Implementar exportación CSV si es necesario
        const headers = dataToExport.length > 0 ? Object.keys(dataToExport[0]) : [];
        const csvContent = [
            headers.join(','),
            ...dataToExport.map(row => headers.map(header => row[header]).join(','))
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `participants_${props.type}_${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        window.URL.revokeObjectURL(url);
    }
};

// Bulk selection methods
const toggleParticipantSelection = (participantId: string | number) => {
    const id = String(participantId); // Ensure it's a string
    if (selectedParticipants.value.has(id)) {
        selectedParticipants.value.delete(id);
    } else {
        selectedParticipants.value.add(id);
    }
};

const toggleAllParticipantsSelection = () => {
    if (isAllSelected.value) {
        selectedParticipants.value.clear();
    } else {
        selectedParticipants.value.clear();
        filteredAndSortedParticipants.value.forEach(p => {
            selectedParticipants.value.add(p.id);
        });
    }
};

const bulkDeleteSelected = async () => {
    if (selectedParticipants.value.size === 0) return;

    isBulkDeleteDialogOpen.value = true;
};

const confirmBulkDelete = async () => {
    const participantIds = Array.from(selectedParticipants.value);

    try {
        // Delete participants in parallel
        const deletePromises = participantIds.map(id =>
            participantStore.deleteParticipant(id)
        );
        await Promise.all(deletePromises);

        toast({
            title: $t('participants.bulkDelete.successTitle'),
            description: $t('participants.bulkDelete.successDesc', { count: participantIds.length }),
        });

        selectedParticipants.value.clear();
        isBulkDeleteDialogOpen.value = false;
    } catch (error) {
        toast({
            title: $t('participants.bulkDelete.errorTitle'),
            description: $t('participants.bulkDelete.errorGeneric'),
            variant: 'destructive',
        });
    }
};

const onBulkTemplateSelect = (templateId: string) => {
    bulkEmailTemplate.value = templateId;
    const template = allMessageTemplates.value.find((t: any) => t.id === templateId);
    if (template) {
        bulkEmailMessage.value = template.message || '';
        bulkEmailSubject.value = template.name || 'Mensaje';
    }
};

const sendBulkEmail = async () => {
    if (!smtpConfigured.value) {
        toast({
            title: $t('participants.bulkMessage.errorTitle'),
            description: $t('participants.bulkMessage.smtpNotConfigured'),
            variant: 'destructive',
        });
        return;
    }

    const recipients = participantsWithEmail.value;
    if (recipients.length === 0) {
        toast({
            title: $t('participants.bulkMessage.errorTitle'),
            description: $t('participants.bulkMessage.noEmailRecipients'),
            variant: 'destructive',
        });
        return;
    }

    bulkEmailPhase.value = 'sending';
    bulkEmailSending.value = true;
    bulkEmailTotal.value = recipients.length;
    bulkEmailProgress.value = 0;
    bulkEmailResults.value = { success: 0, failed: 0, errors: [] };

    const retreatData = retreatStore.selectedRetreat as RetreatData;

    for (const participant of recipients) {
        try {
            const participantData = participant as unknown as ParticipantData;
            const personalizedHtml = replaceAllVariables(
                bulkEmailMessage.value,
                participantData,
                retreatData
            );
            const emailHtml = convertHtmlToEmail(personalizedHtml, { format: 'enhanced' });
            const textContent = personalizedHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
            const subject = replaceAllVariables(
                bulkEmailSubject.value,
                participantData,
                retreatData
            ).replace(/<[^>]*>/g, '');

            await sendEmailViaBackend({
                to: participant.email,
                subject,
                html: emailHtml,
                text: textContent,
                participantId: participant.id,
                retreatId: selectedRetreatId.value!,
                templateId: bulkEmailTemplate.value || undefined,
                templateName: allMessageTemplates.value.find(
                    (t: any) => t.id === bulkEmailTemplate.value
                )?.name,
            });

            bulkEmailResults.value.success++;
        } catch (err: any) {
            bulkEmailResults.value.failed++;
            const name = `${participant.firstName} ${participant.lastName}`;
            const msg = err?.response?.data?.message || err?.message || 'Error desconocido';
            bulkEmailResults.value.errors.push(`${name}: ${msg}`);
        }
        bulkEmailProgress.value++;
    }

    bulkEmailSending.value = false;
    bulkEmailPhase.value = 'results';
};

const handleBulkEditSave = async (updatedParticipants: any[]) => {
    try {
        // Update participants in parallel
        const updatePromises = updatedParticipants.map(participant =>
            participantStore.updateParticipant(participant.id, {
                ...participant,
                contextRetreatId: selectedRetreatId.value,
            })
        );
        await Promise.all(updatePromises);

        toast({
            title: $t('participants.bulkEdit.successTitle'),
            description: $t('participants.bulkEdit.successDesc', { count: updatedParticipants.length }),
        });

        selectedParticipants.value.clear();
    } catch (error: any) {
        console.error('Bulk edit error:', error);

        // Enhanced error handling for validation errors
        let errorMessage = $t('participants.bulkEdit.errorDesc');
        if (error.response?.data?.message) {
            errorMessage = error.response.data.message;
        }

        // Handle specific validation errors
        if (error.response?.data?.errors) {
            const validationErrors = error.response.data.errors;
            if (Array.isArray(validationErrors) && validationErrors.length > 0) {
                const firstError = validationErrors[0];
                if (firstError.path && firstError.message) {
                    errorMessage = `Validation error for ${firstError.path.join('.')}: ${firstError.message}`;
                }
            }
        }

        toast({
            title: $t('participants.bulkEdit.errorTitle'),
            description: errorMessage,
            variant: 'destructive',
        });
    }
};

const exportSelectedParticipants = async (format: 'csv' | 'xlsx') => {
    const selectedIds = Array.from(selectedParticipants.value);
    const selectedParticipantsData = filteredAndSortedParticipants.value.filter((p: any) =>
        selectedIds.includes(p.id)
    );

    if (selectedParticipantsData.length === 0) return;

    const dataToExport = selectedParticipantsData.map(p => {
        const record: { [key: string]: any } = {};
        visibleColumns.value.forEach(colKey => {
            const col = allColumns.value.find(c => c.key === colKey);
            if (col) {
                record[$t(col.label)] = getNestedProperty(p, col.key);
            }
        });
        return record;
    });
    auditExportIfIncludesHealth(visibleColumns.value, dataToExport.length, format);

    // Export logic similar to exportData function...
    exportAsFile(dataToExport, format, `selected_participants_${new Date().toISOString().slice(0, 10)}`);
};

const exportAsFile = async (data: any[], format: 'csv' | 'xlsx', filename: string) => {
    if (format === 'xlsx') {
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Selected Participants');

        if (data.length > 0) {
            const headers = Object.keys(data[0]);
            worksheet.addRow(headers);
            data.forEach(row => worksheet.addRow(Object.values(row)));
            const headerRow = worksheet.getRow(1);
            headerRow.font = { bold: true };
        }

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filename}.xlsx`;
        a.click();
        window.URL.revokeObjectURL(url);
    } else {
        const headers = data.length > 0 ? Object.keys(data[0]) : [];
        const csvContent = [
            headers.join(','),
            ...data.map(row => headers.map(header => `"${row[header] || ''}"`).join(','))
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${filename}.csv`;
        a.click();
        window.URL.revokeObjectURL(url);
    }
};

const handleExport = async (data: any[], format: string, filename: string) => {
    auditExportIfIncludesHealth(exportSelectedColumns.value, data.length, format);
    // Use the existing exportAsFile function
    await exportAsFile(data, format as 'csv' | 'xlsx', filename);
};

// Export a Google Contacts: el modal emite los participantes crudos y el
// identificador; el CSV lo arma buildGoogleContactsCsv (formato fijado por
// Google). Sin audit de salud: las columnas son fijas y no incluyen salud.
const handleExportGoogleContacts = (payload: { participants: any[]; suffix: string; filename: string }) => {
    const csv = buildGoogleContactsCsv(payload.participants, payload.suffix);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // The default filename already carries ".csv"; a custom one may not.
    a.download = payload.filename.endsWith('.csv') ? payload.filename : `${payload.filename}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
};

const closeColumnDialog = () => {
    isColumnDialogOpen.value = false;
};


// --- WATCHER PARA CARGAR DATOS ---
watch([selectedRetreatId, filterStatus], ([newId]) => {
  if (newId) {
    participantStore.filters.retreatId = newId;
    participantStore.filters.isCancelled = isCancelled.value;
    participantStore.fetchParticipants();
  }
}, { immediate: true });

watch(() => props.defaultFilters, (newDefaults) => {
    filters.value = { ...newDefaults };
    filterStatus.value = newDefaults?.isCancelled ? 'canceled' : 'active';
}, { deep: true });

// Watch for search query with debouncing (300ms delay)
watch(searchQuery, (newQuery) => {
    if (searchTimeoutId.value) {
        clearTimeout(searchTimeoutId.value);
    }
    searchTimeoutId.value = setTimeout(() => {
        // Debounced search logic can be implemented here if needed
        // Currently, the search is already handled in the computed property
    }, 300);
});

// Keyboard shortcuts for selection management
const handleKeyboardShortcuts = (event: KeyboardEvent) => {
    // Ctrl+A or Cmd+A: Select all visible participants
    if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
        event.preventDefault();
        if (filteredAndSortedParticipants.value.length > 0) {
            toggleAllParticipantsSelection();
        }
    }

    // Escape: Clear selection
    if (event.key === 'Escape' && selectedParticipants.value.size > 0) {
        event.preventDefault();
        selectedParticipants.value.clear();
        toast({
            title: $t('participants.selectionCleared'),
            description: $t('participants.selectionClearedDesc'),
        });
    }

    // Delete key: Bulk delete (if items selected)
    if (event.key === 'Delete' && selectedParticipants.value.size > 0) {
        event.preventDefault();
        bulkDeleteSelected();
    }
};


// Cleanup keyboard event listener
// Note: In Vue 3, we could use onUnmounted, but since this is a script setup component,
// we'll add the cleanup logic when the component is unmounted naturally

</script>

<style scoped>
.participant-row:last-child {
    border-width: 1px !important;
    border-left-width: 4px !important;
}

.bg-yellow-50 {
    background-color: rgba(254, 249, 195, 0.5) !important;
}

@media print {
    /* Scoped print styles for the table */
    .print-only-header {
        display: block !important;
        margin-bottom: 20px !important;
        text-align: center !important;
    }

    .participant-row {
        page-break-inside: avoid !important;
    }
}
</style>

<style>
/* Global print styles */
.print-only-header {
    display: none;
}

@media print {
    @page {
        margin: 1cm;
    }

    /* Hide elements marked with no-print class */
    .no-print {
        display: none !important;
    }

    /* Show print-only elements */
    .print-only-header {
        display: block !important;
        margin-bottom: 20px !important;
        text-align: center !important;
    }

    /* Remove border and overflow from table wrapper (covers rounded-md/rounded-lg variants) */
    .border.rounded-md,
    .border.rounded-lg {
        border: none !important;
        overflow: visible !important;
        box-shadow: none !important;
    }

    /* Table styling */
    table {
        width: 100% !important;
        min-width: 0 !important;
        border-collapse: collapse !important;
        table-layout: auto !important;
        margin: 0 !important;
    }

    th, td {
        border: 1px solid #ddd !important;
        padding: 4px 8px !important;
        font-size: 8pt !important;
        text-align: left !important;
        vertical-align: top !important;
    }

    thead {
        display: table-header-group !important;
    }

    /* Un-truncate long-text cells so full content prints */
    td .truncate,
    td [class*="max-w-"] {
        overflow: visible !important;
        white-space: normal !important;
        text-overflow: clip !important;
        max-width: none !important;
        word-break: break-word !important;
    }

    /* Avoid page breaks inside rows */
    .participant-row {
        page-break-inside: avoid !important;
    }
}
</style>



<template>
    <div class="p-0 sm:p-4">
        <!-- Print Container - wraps content that should be visible when printing -->
        <div class="print-container">
            <!-- Print Header (only visible when printing) -->
            <div class="print-only-header">
                <h1 class="text-2xl font-bold">{{ retreatStore.selectedRetreat?.parish }}</h1>
                <h2 class="text-xl">
                {{ props.type ? $t(`sidebar.${props.type}s`) : $t('participants.all') }}
            </h2>
                <p class="text-sm text-gray-500">{{ new Date().toLocaleDateString() }}</p>
            </div>
        <!-- End of Print Header -->

        <!-- Toolbar de Acciones -->
        <div class="flex flex-col sm:flex-row justify-between items-center gap-3 mb-4 no-print">
            <div class="flex gap-2 items-center w-full sm:w-auto">
                <div class="relative flex-1 sm:flex-none sm:w-72">
                    <Search class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                    <Input
                        v-model="searchQuery"
                        :placeholder="$t('common.searchPlaceholder')"
                        class="pl-9 pr-8"
                    />
                    <button
                        v-if="searchQuery"
                        @click="searchQuery = ''"
                        class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
                    >
                        <X class="h-4 w-4" />
                    </button>
                </div>
                <select
                    v-if="props.showAttendanceConfirmation"
                    v-model="attendanceFilter"
                    class="h-9 shrink-0 rounded-md border border-input bg-background px-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                    :class="{ 'border-blue-500 bg-blue-50 text-blue-600': attendanceFilter !== 'all' }"
                    title="Filtrar por confirmación de asistencia"
                >
                    <option value="all">Confirmación: Todos</option>
                    <option value="pending">Por contactar</option>
                    <option value="confirmed">Confirmado</option>
                    <option value="declined">No asiste</option>
                </select>
                <TooltipProvider v-if="canFilterByMyTable">
                    <Tooltip>
                        <TooltipTrigger as-child>
                            <Button
                                variant="outline"
                                size="icon"
                                @click="showOnlyMyTable = !showOnlyMyTable"
                                :class="{ 'border-blue-500 bg-blue-50 text-blue-600': showOnlyMyTable }"
                                class="shrink-0"
                            >
                                <Users class="h-4 w-4" />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                            <p>{{ $t('participants.filters.myTable') }}</p>
                        </TooltipContent>
                    </Tooltip>
                </TooltipProvider>
                <TooltipProvider>
                    <Tooltip>
                        <TooltipTrigger as-child>
                            <Button
                                variant="outline"
                                size="icon"
                                @click="isFilterDialogOpen = true"
                                :class="{ 'border-blue-500 bg-blue-50 text-blue-600': activeDynamicFiltersCount > 0 }"
                                class="relative shrink-0"
                            >
                                <ListFilter class="h-4 w-4" />
                                <span
                                    v-if="activeDynamicFiltersCount > 0"
                                    class="absolute -top-1.5 -right-1.5 w-4 h-4 bg-blue-600 text-white text-[10px] rounded-full flex items-center justify-center font-bold shadow-sm"
                                >
                                    {{ activeDynamicFiltersCount }}
                                </span>
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                            <p>{{ $t('participants.filters.title') }}</p>
                        </TooltipContent>
                    </Tooltip>
                </TooltipProvider>

                <!-- Segmentos guardados -->
                <select
                    v-if="savedSegments.length"
                    class="h-9 border rounded-md text-sm px-2 max-w-[160px] shrink-0"
                    :value="''"
                    @change="onSegmentSelect(($event.target as HTMLSelectElement).value)"
                >
                    <option value="">{{ $t('segments.apply') }}</option>
                    <option v-for="seg in savedSegments" :key="seg.id" :value="seg.id">{{ seg.name }}</option>
                </select>
                <TooltipProvider>
                    <Tooltip>
                        <TooltipTrigger as-child>
                            <Button variant="outline" size="icon" class="shrink-0" @click="isSaveSegmentDialogOpen = true">
                                <Bookmark class="h-4 w-4" />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>{{ $t('segments.saveTooltip') }}</TooltipContent>
                    </Tooltip>
                </TooltipProvider>
            </div>

            <!-- Selection Status Bar -->
            <div v-if="selectedCount > 0" class="flex items-center gap-1.5 bg-blue-50 border border-blue-200 px-3 py-1.5 rounded-lg shadow-sm">
                <span class="text-sm text-blue-700 font-semibold">
                    {{ selectedCount }}
                </span>
                <span class="text-sm text-blue-600">{{ $t('participants.selectedCount', { count: selectedCount }) }}</span>
                <div class="flex items-center gap-0.5 ml-2 border-l border-blue-200 pl-2">
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger as-child>
                                <Button variant="ghost" size="icon" class="h-7 w-7 text-blue-600 hover:text-blue-800 hover:bg-blue-100" @click="bulkMessageSelected">
                                    <MessageSquare class="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>{{ $t('participants.bulkActions.sendMessage') }}</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger as-child>
                                <Button variant="ghost" size="icon" class="h-7 w-7 text-green-600 hover:text-green-800 hover:bg-green-100" @click="openWhatsAppQueue">
                                    <Send class="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>{{ $t('whatsappQueue.bulkAction') }}</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger as-child>
                                <Button variant="ghost" size="icon" class="h-7 w-7 text-blue-600 hover:text-blue-800 hover:bg-blue-100" @click="bulkEditSelected">
                                    <Edit class="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>{{ $t('participants.bulkActions.editSelected') }}</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger as-child>
                                <Button variant="ghost" size="icon" class="h-7 w-7 text-red-500 hover:text-red-700 hover:bg-red-50" @click="bulkDeleteSelected">
                                    <Trash2 class="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>{{ $t('participants.bulkActions.deleteSelected') }}</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </div>
                <button @click="selectedParticipants.clear()" class="ml-1 text-blue-400 hover:text-blue-700 transition-colors">
                    <X class="h-4 w-4" />
                </button>
            </div>
            <div class="flex gap-1.5">
                <!-- Refresh -->
                <TooltipProvider>
                    <Tooltip>
                        <TooltipTrigger as-child>
                            <Button variant="outline" size="icon" :disabled="loading" @click="participantStore.fetchParticipants()" class="shrink-0">
                                <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': loading }" />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>{{ $t('participants.refresh') }}</TooltipContent>
                    </Tooltip>
                </TooltipProvider>
                <!-- Add Participant -->
                <TooltipProvider>
                    <Tooltip>
                        <TooltipTrigger as-child>
                            <Button @click="openRegistrationLink" :disabled="!selectedRetreatId" size="icon" class="shrink-0">
                                <Plus class="h-4 w-4" />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent>{{ $t('participants.addParticipant') }}</TooltipContent>
                    </Tooltip>
                </TooltipProvider>
                <!-- Three dots menu with all actions -->
                <DropdownMenu>
                    <DropdownMenuTrigger as-child>
                        <Button
                            variant="outline"
                            size="icon"
                            class="shrink-0"
                            :aria-label="$t('common.actions.menu')"
                            data-testid="participant-actions-menu"
                        >
                            <MoreVertical class="h-4 w-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuLabel>{{ $t('participants.actions') }}</DropdownMenuLabel>
                        <DropdownMenuSeparator />

                        <!-- Bulk Actions (only show when participants are selected) -->
                        <template v-if="selectedCount > 0">
                            <DropdownMenuLabel class="text-xs text-gray-500">
                                {{ $t('participants.bulkActions.label', { count: selectedCount }) }}
                            </DropdownMenuLabel>

                            <!-- Bulk Message -->
                            <DropdownMenuItem @select="deferOpen(bulkMessageSelected)">
                                <svg class="mr-2 h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"></path>
                                </svg>
                                {{ $t('participants.bulkActions.sendMessage') }}
                            </DropdownMenuItem>

                            <!-- Bulk Edit -->
                            <DropdownMenuItem @select="deferOpen(bulkEditSelected)">
                                <Edit class="mr-2 h-4 w-4" />
                                {{ $t('participants.bulkActions.editSelected') }}
                            </DropdownMenuItem>

                            <!-- Bulk Delete -->
                            <DropdownMenuItem @select="deferOpen(bulkDeleteSelected)" class="text-red-600">
                                <Trash2 class="mr-2 h-4 w-4" />
                                {{ $t('participants.bulkActions.deleteSelected') }}
                            </DropdownMenuItem>

                            <DropdownMenuSeparator />
                        </template>

                        <!-- Toggle Filter Status -->
                        <DropdownMenuItem @click="toggleFilterStatus">
                            <ListFilter class="mr-2 h-4 w-4" />
                            <span>{{ filterStatus === 'active' ? $t('participants.showCanceled') : $t('participants.showActive') }}</span>
                        </DropdownMenuItem>

                        <!-- Column Selector -->
                        <DropdownMenuItem @select="deferOpen(() => { isColumnDialogOpen = true; })">
                            <Columns class="mr-2 h-4 w-4" />
                            {{ $t('common.columns') }}
                        </DropdownMenuItem>

                        <!-- Import -->
                        <DropdownMenuItem @select="deferOpen(() => { isImportDialogOpen = true; })">
                            <FileUp class="mr-2 h-4 w-4" />
                            {{ $t('participants.import.title') }}
                        </DropdownMenuItem>

                        <!-- Export -->
                        <DropdownMenuItem @select="deferOpen(() => { isExportDialogOpen = true; })">
                            <FileDown class="h-4 w-4 mr-2" />
                            {{ $t('participants.export.title') }}
                        </DropdownMenuItem>
                        
                        <!-- Print -->
                        <DropdownMenuItem @select="deferOpen(handlePrint)">
                            <Printer class="h-4 w-4 mr-2" />
                            {{ $t('common.actions.print') || 'Print' }}
                        </DropdownMenuItem>
                        <!-- Acciones propias de la vista (cumpleaños y recepción en Caminantes) -->
                        <template v-if="$slots['extra-menu-items']">
                            <DropdownMenuSeparator />
                            <slot name="extra-menu-items" />
                        </template>
                        <DropdownMenuSeparator />
                    </DropdownMenuContent>
                </DropdownMenu>

            </div>
        </div>

        <!-- Active Filters Chips -->
        <div v-if="activeFiltersList.length > 0" class="flex flex-wrap items-center gap-1.5 mb-3 no-print">
            <ListFilter class="h-3.5 w-3.5 text-gray-400 mr-0.5" />
            <div
                v-for="filter in activeFiltersList"
                :key="`${filter.type}-${filter.key}`"
                class="inline-flex items-center gap-1 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md text-xs text-blue-700"
            >
                <span class="text-blue-500">{{ filter.label }}:</span>
                <span class="font-medium">{{ filter.value }}</span>
                <button
                    @click="removeFilter(filter.key, filter.type)"
                    class="ml-0.5 text-blue-400 hover:text-red-500 transition-colors"
                >
                    <X class="h-3 w-3" />
                </button>
            </div>
            <button
                @click="clearAllFilters"
                class="text-xs text-gray-400 hover:text-red-500 transition-colors ml-1"
            >
                {{ $t('common.filters.clearAll') }}
            </button>
        </div>

        <!-- Mensajes de estado y Tabla -->
        <div v-if="loading" class="flex items-center justify-center py-16 text-gray-400">
            <RefreshCw class="h-5 w-5 animate-spin mr-2" />
            <span>{{ $t('participants.loading') }}</span>
        </div>
            <div v-else-if="error" class="rounded-lg border border-red-200 bg-red-50 p-4 text-red-600 text-sm">{{ error }}</div>
            <div v-else-if="!selectedRetreatId" class="text-center text-gray-400 py-16 space-y-2">
                <Users class="h-10 w-10 mx-auto text-gray-300" />
                <p>{{ $t('participants.selectRetreatPrompt') }}</p>
            </div>
            <div v-else class="border rounded-lg overflow-x-auto shadow-sm">
            <Table class="text-xs sm:text-sm min-w-[600px]">
                <TableCaption v-if="filteredAndSortedParticipants.length === 0">
                    <div class="py-12 flex flex-col items-center gap-3">
                        <Users class="h-10 w-10 text-gray-300" />
                        <p class="text-gray-500 text-sm">
                            {{ activeFiltersList.length > 0 ? $t('participants.noParticipantsMatch') : $t('participants.noParticipantsFound') }}
                        </p>
                        <Button
                            v-if="activeFiltersList.length > 0"
                            variant="outline"
                            size="sm"
                            @click="clearAllFilters"
                        >
                            {{ $t('common.filters.clearAll') }}
                        </Button>
                    </div>
                </TableCaption>
                <TableHeader class="sticky top-0 z-10">
                    <TableRow class="bg-gray-50/95 backdrop-blur-sm border-b-2 border-gray-200">
                        <!-- Bulk Selection Column -->
                        <TableHead class="w-10 no-print">
                            <input
                                type="checkbox"
                                :checked="isAllSelected"
                                :indeterminate="isSomeSelected"
                                @change="toggleAllParticipantsSelection"
                                class="rounded border-gray-300 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5"
                            />
                        </TableHead>
                        <!-- Data Columns -->
                        <TableHead v-for="colKey in visibleColumns" :key="colKey" @click="handleSort(colKey)" class="cursor-pointer select-none text-xs font-semibold text-gray-600 uppercase tracking-wide hover:text-gray-900 transition-colors whitespace-nowrap">
                           {{ $t(allColumns.find(c => c.key === colKey)?.label || '') }}
                           <ArrowUpDown v-if="sortKey === colKey" class="inline-block ml-1 h-3 w-3 text-blue-500" />
                        </TableHead>
                        <TableHead class="no-print text-xs font-semibold text-gray-600 uppercase tracking-wide">{{ $t('participants.actions') }}</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    <TableRow v-for="(participant, idx) in filteredAndSortedParticipants" :key="participant.id" :class="[participant.family_friend_color ? 'border-l-4' : '', hasBirthdayDuringRetreat(participant) ? 'bg-amber-50/60' : '', selectedParticipants.has(String(participant.id)) ? 'bg-blue-50/80 hover:bg-blue-100/80' : (idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/40'), 'hover:bg-gray-100/70']" :style="participant.family_friend_color ? { borderLeftColor: participant.family_friend_color } : {}" class="participant-row transition-colors duration-100 group">
                        <!-- Bulk Selection Column -->
                        <TableCell class="w-10 no-print">
                            <input
                                type="checkbox"
                                :checked="selectedParticipants.has(String(participant.id))"
                                @change="toggleParticipantSelection(participant.id)"
                                class="rounded border-gray-300 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5"
                            />
                        </TableCell>
                        <!-- Data Columns -->
                        <TableCell v-for="colKey in visibleColumns" :key="`${participant.id}-${colKey}`">
                            <!-- Special handling for tags column - display as badges -->
                            <div v-if="colKey === 'tags'" class="flex flex-wrap gap-1">
                                <TagBadge
                                    v-for="pt in getNestedProperty(participant, colKey)"
                                    :key="pt.tag?.id || pt.id"
                                    :tag="pt.tag || pt"
                                    :removable="false"
                                />
                                <span v-if="!getNestedProperty(participant, colKey) || getNestedProperty(participant, colKey)?.length === 0">
                                    N/A
                                </span>
                            </div>
                            <!-- Long text columns with truncation + tooltip -->
                            <div v-else-if="longTextColumns.has(colKey)" class="max-w-[200px]">
                                <TooltipProvider v-if="getCellContent(participant, colKey).value && getCellContent(participant, colKey).value !== 'N/A'">
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <span class="block truncate cursor-help">
                                                {{ getCellContent(participant, colKey).value }}
                                            </span>
                                        </TooltipTrigger>
                                        <TooltipContent side="top" class="max-w-[400px] whitespace-pre-wrap">
                                            {{ getCellContent(participant, colKey).value }}
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                                <span v-else>{{ getCellContent(participant, colKey).value }}</span>
                            </div>
                            <!-- Quick phone edit (palancas): number + inline ✏ that patches
                                 the walker's cell and both emergency contacts in place. -->
                            <div v-else-if="colKey === 'cellPhone' && props.inlinePhoneEdit" class="flex items-center gap-1">
                                {{ getCellContent(participant, colKey).value }}
                                <ParticipantQuickPhoneEditor
                                    :participant="participant"
                                    :country="retreatCountry"
                                />
                            </div>
                            <!-- Quick pays-at-house flag (palancas flow): next to the
                                 financial column of the palancas table. -->
                            <div v-else-if="colKey === 'lastPaymentDate' && props.inlinePaysAtHouseToggle" class="flex items-center gap-1">
                                {{ getCellContent(participant, colKey).value }}
                                <ParticipantPaysAtHouseToggle :participant="participant" />
                            </div>
                            <!-- Default cell rendering for other columns -->
                            <div v-else class="flex items-center gap-1">
                                {{ getCellContent(participant, colKey).value }}
                                <span v-if="getCellContent(participant, colKey).hasBirthday" class="text-yellow-600" :title="$t('participants.birthdayDuringRetreat')">
                                    🎂
                                </span>
                                <span v-if="getCellContent(participant, colKey).hasPaymentStatus"
                                      :class="{
                                        'text-green-600': getCellContent(participant, colKey).paymentStatus === 'paid',
                                        'text-yellow-600': getCellContent(participant, colKey).paymentStatus === 'partial',
                                        'text-red-600': getCellContent(participant, colKey).paymentStatus === 'unpaid',
                                        'text-purple-600': getCellContent(participant, colKey).paymentStatus === 'overpaid',
                                        'text-blue-600': getCellContent(participant, colKey).paymentStatus === 'scholarship',
                                        'text-sky-600': getCellContent(participant, colKey).paymentStatus === 'pays_at_house'
                                      }"
                                      :title="`Estado: ${getCellContent(participant, colKey).paymentStatus}`">
                                    <span v-if="getCellContent(participant, colKey).paymentStatus === 'paid'">✅</span>
                                    <span v-else-if="getCellContent(participant, colKey).paymentStatus === 'partial'">⚠️</span>
                                    <span v-else-if="getCellContent(participant, colKey).paymentStatus === 'unpaid'">❌</span>
                                    <span v-else-if="getCellContent(participant, colKey).paymentStatus === 'overpaid'">💰</span>
                                    <span v-else-if="getCellContent(participant, colKey).paymentStatus === 'scholarship'">🎓</span>
                                    <span v-else-if="getCellContent(participant, colKey).paymentStatus === 'pays_at_house'">🏠</span>
                                </span>
                                <!-- Special case (palancas flow, health regime): badge with
                                     the reason on hover + the mark/unmark flag. -->
                                <template v-if="colKey === 'firstName' && props.inlineSpecialCaseBadge && canViewHealthData">
                                    <TooltipProvider v-if="participant.specialCase" :delay-duration="150">
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <span
                                                    class="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800 cursor-help"
                                                    data-testid="special-case-badge"
                                                >
                                                    <AlertTriangle class="h-3 w-3" />
                                                    {{ participant.specialCaseCategory ? $t(`specialCases.categories.${participant.specialCaseCategory}`) : $t('specialCases.badge') }}
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent side="top" class="max-w-[320px] whitespace-pre-wrap">
                                                {{ participant.specialCaseNotes || $t('specialCases.noNotes') }}
                                            </TooltipContent>
                                        </Tooltip>
                                    </TooltipProvider>
                                    <ParticipantSpecialCaseToggle :participant="participant" />
                                </template>
                            </div>
                        </TableCell>
                        <TableCell class="no-print">
                            <div class="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                                <button
                                    v-if="props.showAttendanceConfirmation"
                                    type="button"
                                    class="h-7 px-2 mr-1 rounded text-[11px] font-medium border whitespace-nowrap transition-colors"
                                    :class="attendanceMeta(participant.attendanceConfirmation).cls"
                                    :title="`Confirmación: ${attendanceMeta(participant.attendanceConfirmation).label} — clic para cambiar`"
                                    @click="cycleAttendance(participant)"
                                >
                                    {{ attendanceMeta(participant.attendanceConfirmation).icon }} {{ attendanceMeta(participant.attendanceConfirmation).label }}
                                </button>
                                <TooltipProvider>
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <Button variant="ghost" size="icon" class="h-7 w-7 text-gray-500 hover:text-blue-600 hover:bg-blue-50" :aria-label="$t('participants.editParticipant')" @click="openEditDialog(participant)"><Edit class="h-3.5 w-3.5" /></Button>
                                        </TooltipTrigger>
                                        <TooltipContent>{{ $t('participants.editParticipant') }}</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                                <TooltipProvider>
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <Button variant="ghost" size="icon" class="h-7 w-7 text-gray-500 hover:text-green-600 hover:bg-green-50" @click="openMessageDialog(participant)">
                                                <MessageSquare class="h-3.5 w-3.5" />
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent>{{ $t('participants.sendMessage') }}</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                                <TooltipProvider v-if="props.isCancelled">
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <Button variant="ghost" size="icon" class="h-7 w-7 text-green-600 hover:text-green-800 hover:bg-green-50" @click="reactivateParticipant(participant)"><RotateCcw class="h-3.5 w-3.5" /></Button>
                                        </TooltipTrigger>
                                        <TooltipContent>{{ $t('participants.reactivate.button') }}</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                                <TooltipProvider v-if="!props.isCancelled">
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <Button variant="ghost" size="icon" class="h-7 w-7 text-gray-400 hover:text-red-600 hover:bg-red-50" @click="openDeleteDialog(participant)"><Trash2 class="h-3.5 w-3.5" /></Button>
                                        </TooltipTrigger>
                                        <TooltipContent>{{ $t('participants.deleteParticipant') }}</TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            </div>
                        </TableCell>
                    </TableRow>
                </TableBody>
                <TableFooter>
                  <TableRow class="bg-gray-50/80">
                    <TableCell :colspan="visibleColumns.length + 2" class="text-right">
                      <span class="text-xs text-gray-500">{{ $t('common.total') }}:</span>
                      <span class="ml-1 text-sm font-bold text-gray-700">{{ filteredAndSortedParticipants.length }}</span>
                      <span v-if="searchQuery || activeFiltersList.length > 0" class="ml-1 text-xs text-gray-400">
                        / {{ participants.length }}
                      </span>
                    </TableCell>
                  </TableRow>
                </TableFooter>
            </Table>
        </div>
        </div>
        <!-- End Print Container -->

         <!-- Diálogo de Confirmación de Eliminación -->
        <Dialog v-model:open="isDeleteDialogOpen">
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{{ $t('delete.confirmTitle') }}</DialogTitle>
                    <DialogDescription>
                        {{ $t('participants.delete.confirmMessage1') }} <strong>{{ participantToDelete?.firstName }} {{ participantToDelete?.lastName }}</strong>. {{ $t('participants.delete.confirmMessage2') }}
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="outline" @click="isDeleteDialogOpen = false">{{ $t('common.actions.cancel') }}</Button>
                    <Button variant="destructive" @click="confirmDelete">{{ $t('common.actions.delete') }}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>

        <!-- Diálogo de Edición -->
        <Dialog v-model:open="isEditDialogOpen">
            <DialogContent class="max-w-4xl">
                <DialogHeader>
                    <DialogTitle>{{ editFormMode === 'palancas' ? 'Palancas' : 'Editar Participante' }}</DialogTitle>
                </DialogHeader>
                <EditParticipantForm
                    v-if="participantToEdit"
                    :participant="participantToEdit"
                    :all-columns="allColumns.map(c => ({ ...c, label: $t(c.label) }))"
                    :columns-to-show="formColumnsToShow"
                    :columns-to-edit="formColumnsToEdit"
                    :mode="editFormMode"
                    :shirt-types="editShirtTypes"
                    @save="handleUpdateParticipant"
                    @cancel="isEditDialogOpen = false"
                    @participant-patched="onParticipantPatched"
                />
            </DialogContent>
        </Dialog>

        <!-- Filter Dialog -->
        <FilterDialog
            :open="isFilterDialogOpen"
            :filters="filters"
            :default-filters="props.defaultFilters"
            :all-columns="allColumns"
            @update:open="isFilterDialogOpen = $event"
            @update:filters="filters = $event"
        />



        <!-- Column Selector Modal -->
        <div v-if="isColumnDialogOpen" class="fixed inset-0 z-50 flex items-center justify-center">
            <!-- Backdrop -->
            <div class="absolute inset-0 bg-black/50" @click="closeColumnDialog"></div>

            <!-- Modal Content -->
            <div class="relative bg-white rounded-lg shadow-lg max-w-4xl w-full mx-4 max-h-[90vh] overflow-hidden">
                <div class="p-6">
                    <div class="flex items-center justify-between mb-4">
                        <h2 class="text-lg font-semibold">{{ $t('participants.selectColumns') }}</h2>
                        <Button variant="ghost" size="icon" @click="closeColumnDialog">
                            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                            </svg>
                        </Button>
                    </div>
                    <ColumnSelector
                        :all-columns="allColumns.map(c => ({ ...c, label: $t(c.label) }))"
                        :default-columns="props.columnsToShowInTable"
                        v-model="visibleColumns"
                    />
                    <div class="flex justify-end mt-6">
                        <Button variant="outline" @click="closeColumnDialog">
                            {{ $t('common.actions.close') }}
                        </Button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Import Modal -->
        <ImportParticipantsModal
            v-model:isOpen="isImportDialogOpen"
        />

        <!-- Export Modal -->
        <ExportParticipantsModal
            v-model:isOpen="isExportDialogOpen"
            :all-columns="allColumns"
            :visible-columns="visibleColumns"
            :selected-columns="exportSelectedColumns"
            :all-participants="filteredAndSortedParticipants"
            :selected-participants="selectedParticipants"
            :current-type="props.type"
            :google-contacts-default-suffix="googleContactsDefaultSuffix"
            @update:selectedColumns="exportSelectedColumns = $event"
            @export="handleExport"
            @export-google-contacts="handleExportGoogleContacts"
        />

        <!-- Message Dialog -->
        <MessageDialog
            v-model:open="isMessageDialogOpen"
            context="retreat"
            :retreat-id="selectedRetreatId ?? undefined"
            :participant="messageParticipant"
        />

        <!-- Bulk Email Dialog -->
        <Teleport to="body" v-if="isBulkMessageDialogOpen">
            <div
                class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50"
                @click.self="!bulkEmailSending && (isBulkMessageDialogOpen = false)"
            >
                <div class="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[90vh] overflow-hidden">
                    <!-- Header -->
                    <div class="flex items-center justify-between p-6 border-b">
                        <div>
                            <h2 class="text-xl font-semibold">{{ $t('participants.bulkMessage.title') }}</h2>
                            <p class="text-gray-600 mt-1">{{ $t('participants.bulkMessage.description', { count: bulkMessageParticipants.length }) }}</p>
                        </div>
                        <Button v-if="!bulkEmailSending" variant="ghost" size="icon" @click="isBulkMessageDialogOpen = false">
                            <X class="w-5 h-5" />
                        </Button>
                    </div>

                    <!-- Phase: Compose -->
                    <template v-if="bulkEmailPhase === 'compose'">
                        <div class="p-6 overflow-y-auto max-h-[60vh]">
                            <div class="space-y-4">
                                <!-- SMTP Warning -->
                                <div v-if="!smtpConfigured" class="bg-yellow-50 border border-yellow-200 rounded-md p-3 text-sm text-yellow-800">
                                    {{ $t('participants.bulkMessage.smtpNotConfigured') }}
                                </div>

                                <!-- Participants with email -->
                                <div>
                                    <div class="text-sm font-medium mb-2">
                                        {{ $t('participants.bulkMessage.participantsWithEmail', { count: participantsWithEmail.length }) }}
                                    </div>
                                    <div class="max-h-32 overflow-y-auto border rounded-md p-2">
                                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1 text-xs">
                                            <div v-for="participant in participantsWithEmail" :key="participant.id"
                                                 class="flex items-center gap-1">
                                                <span class="font-medium">{{ participant.firstName }} {{ participant.lastName }}</span>
                                                <span class="text-gray-500 truncate">({{ participant.email }})</span>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <!-- Participants without email warning -->
                                <div v-if="participantsWithoutEmail.length > 0" class="bg-orange-50 border border-orange-200 rounded-md p-3">
                                    <div class="text-sm font-medium text-orange-800 mb-1">
                                        {{ $t('participants.bulkMessage.participantsWithoutEmail', { count: participantsWithoutEmail.length }) }}
                                    </div>
                                    <div class="text-xs text-orange-700">
                                        {{ $t('participants.bulkMessage.noEmailWarning') }}
                                    </div>
                                    <div class="mt-1 text-xs text-orange-600">
                                        <span v-for="(p, i) in participantsWithoutEmail" :key="p.id">
                                            {{ p.firstName }} {{ p.lastName }}<span v-if="i < participantsWithoutEmail.length - 1">, </span>
                                        </span>
                                    </div>
                                </div>

                                <!-- Template selector -->
                                <div>
                                    <label class="text-sm font-medium">{{ $t('participants.bulkMessage.template') }}:</label>
                                    <select
                                        class="w-full mt-1 p-2 border rounded-md text-sm"
                                        :value="bulkEmailTemplate"
                                        @change="onBulkTemplateSelect(($event.target as HTMLSelectElement).value)"
                                    >
                                        <option value="">{{ $t('participants.bulkMessage.selectTemplate') }}</option>
                                        <option v-for="template in allMessageTemplates" :key="template.id" :value="template.id">
                                            {{ template.name }}
                                        </option>
                                    </select>
                                </div>

                                <!-- Subject -->
                                <div>
                                    <label class="text-sm font-medium">{{ $t('participants.bulkMessage.subject') }}:</label>
                                    <input
                                        v-model="bulkEmailSubject"
                                        type="text"
                                        class="w-full mt-1 p-2 border rounded-md text-sm"
                                        :placeholder="$t('participants.bulkMessage.subjectPlaceholder')"
                                    />
                                </div>

                                <!-- Message -->
                                <div>
                                    <label class="text-sm font-medium">{{ $t('participants.bulkMessage.message') }}:</label>
                                    <textarea
                                        v-model="bulkEmailMessage"
                                        class="w-full mt-1 p-2 border rounded-md text-sm font-mono"
                                        rows="6"
                                        :placeholder="$t('participants.bulkMessage.messagePlaceholder')"
                                    ></textarea>
                                    <p class="text-xs text-gray-500 mt-1">{{ $t('participants.bulkMessage.variablesNote') }}</p>
                                </div>
                            </div>
                        </div>

                        <!-- Footer: Compose -->
                        <div class="flex items-center justify-end gap-2 p-6 border-t bg-gray-50">
                            <Button variant="outline" @click="isBulkMessageDialogOpen = false">
                                {{ $t('common.actions.cancel') }}
                            </Button>
                            <Button
                                @click="sendBulkEmail"
                                :disabled="!smtpConfigured || participantsWithEmail.length === 0 || !bulkEmailMessage.trim()"
                            >
                                {{ $t('participants.bulkMessage.sendButton', { count: participantsWithEmail.length }) }}
                            </Button>
                        </div>
                    </template>

                    <!-- Phase: Sending -->
                    <template v-else-if="bulkEmailPhase === 'sending'">
                        <div class="p-6 flex flex-col items-center justify-center min-h-[200px] space-y-4">
                            <div class="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
                            <p class="text-lg font-medium">
                                {{ $t('participants.bulkMessage.sending', { progress: bulkEmailProgress, total: bulkEmailTotal }) }}
                            </p>
                            <div class="w-full max-w-md bg-gray-200 rounded-full h-2.5">
                                <div
                                    class="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                                    :style="{ width: `${(bulkEmailProgress / bulkEmailTotal) * 100}%` }"
                                ></div>
                            </div>
                            <p class="text-sm text-gray-500">
                                {{ bulkEmailResults.success }} ok, {{ bulkEmailResults.failed }} {{ $t('participants.bulkMessage.failedCount', { count: bulkEmailResults.failed }).toLowerCase() }}
                            </p>
                        </div>
                    </template>

                    <!-- Phase: Results -->
                    <template v-else-if="bulkEmailPhase === 'results'">
                        <div class="p-6 space-y-4">
                            <h3 class="text-lg font-semibold">{{ $t('participants.bulkMessage.resultsTitle') }}</h3>

                            <div v-if="bulkEmailResults.success > 0" class="bg-green-50 border border-green-200 rounded-md p-3 text-sm text-green-800">
                                {{ $t('participants.bulkMessage.successCount', { count: bulkEmailResults.success }) }}
                            </div>

                            <div v-if="bulkEmailResults.failed > 0" class="bg-red-50 border border-red-200 rounded-md p-3 text-sm text-red-800">
                                <div class="font-medium mb-1">{{ $t('participants.bulkMessage.failedCount', { count: bulkEmailResults.failed }) }}</div>
                                <details>
                                    <summary class="cursor-pointer text-xs underline">{{ $t('participants.bulkMessage.errorDetails') }}</summary>
                                    <ul class="mt-2 space-y-1 text-xs">
                                        <li v-for="(err, i) in bulkEmailResults.errors" :key="i">{{ err }}</li>
                                    </ul>
                                </details>
                            </div>
                        </div>

                        <!-- Footer: Results -->
                        <div class="flex items-center justify-end gap-2 p-6 border-t bg-gray-50">
                            <Button @click="isBulkMessageDialogOpen = false; selectedParticipants.clear()">
                                {{ $t('participants.bulkMessage.close') }}
                            </Button>
                        </div>
                    </template>
                </div>
            </div>
        </Teleport>

        <!-- Bulk Edit Participants Modal -->
        <BulkEditParticipantsModal
          v-model:isOpen="isBulkEditDialogOpen"
          :participants="bulkEditParticipants"
          :all-columns="allColumns"
          :palanquero-options="palanqueroOptions"
          @save="handleBulkEditSave"
        />

        <!-- Bulk Delete Dialog -->
        <Dialog v-model:open="isBulkDeleteDialogOpen">
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{{ $t('participants.bulkDelete.title') }}</DialogTitle>
                    <DialogDescription>
                        {{ $t('participants.bulkDelete.confirmMessage', { count: selectedCount }) }}
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="outline" @click="isBulkDeleteDialogOpen = false">{{ $t('common.actions.cancel') }}</Button>
                    <Button variant="destructive" @click="confirmBulkDelete">{{ $t('common.actions.delete') }}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>

        <!-- Cola de envío WhatsApp asistida -->
        <WhatsAppSendQueue
            v-model:open="isWhatsAppQueueOpen"
            :participants="whatsAppQueueParticipants"
            :retreat-id="selectedRetreatId || ''"
            :templates="allMessageTemplates"
        />

        <!-- Guardar segmento (filtros actuales) -->
        <Teleport to="body" v-if="isSaveSegmentDialogOpen">
            <div
                class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50"
                @click.self="isSaveSegmentDialogOpen = false"
            >
                <div class="bg-white rounded-lg shadow-xl max-w-md w-full overflow-hidden">
                    <div class="flex items-center justify-between p-6 border-b">
                        <h2 class="text-lg font-semibold">{{ $t('segments.saveTitle') }}</h2>
                        <Button variant="ghost" size="icon" @click="isSaveSegmentDialogOpen = false">
                            <X class="w-5 h-5" />
                        </Button>
                    </div>
                    <div class="p-6 space-y-4">
                        <div>
                            <label class="text-sm font-medium">{{ $t('segments.name') }}</label>
                            <Input v-model="newSegmentName" class="mt-1" :placeholder="$t('segments.namePlaceholder')" @keyup.enter="saveCurrentSegment" />
                            <p class="text-xs text-gray-500 mt-1">{{ $t('segments.saveHint') }}</p>
                        </div>
                        <!-- Segmentos existentes (gestión) -->
                        <div v-if="savedSegments.length" class="border rounded-md divide-y max-h-48 overflow-y-auto">
                            <div v-for="seg in savedSegments" :key="seg.id" class="flex items-center justify-between gap-2 p-2 text-sm">
                                <span class="truncate">{{ seg.name }}</span>
                                <Button variant="ghost" size="icon" class="h-7 w-7 text-red-500 hover:text-red-700" @click="deleteSegment(seg)">
                                    <Trash2 class="h-3.5 w-3.5" />
                                </Button>
                            </div>
                        </div>
                    </div>
                    <div class="flex items-center justify-end gap-2 p-6 border-t bg-gray-50">
                        <Button variant="outline" @click="isSaveSegmentDialogOpen = false">{{ $t('common.actions.cancel') }}</Button>
                        <Button :disabled="!newSegmentName.trim()" @click="saveCurrentSegment">{{ $t('common.actions.save') }}</Button>
                    </div>
                </div>
            </div>
        </Teleport>
    </div>
</template>
