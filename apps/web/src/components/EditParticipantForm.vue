<script setup lang="ts">
import { ref, watch, computed } from 'vue';
import { Button, Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch, Textarea } from '@repo/ui';
import { formatCurrency, resolvePalancas } from '@repo/utils';
import TagSelector from './TagSelector.vue';
import AngelitoAvailabilityEditor from './AngelitoAvailabilityEditor.vue';
import ParticipantQuickPhoneEditor from './ParticipantQuickPhoneEditor.vue';
import ParticipantEmailChangeDialog from './ParticipantEmailChangeDialog.vue';
import ParticipantPaysAtHouseToggle from './ParticipantPaysAtHouseToggle.vue';
import ParticipantAiAssistantOptOutToggle from './ParticipantAiAssistantOptOutToggle.vue';
import { getParticipantTags, assignTagToParticipant, removeTagFromParticipant, getPalanqueroOptions as fetchPalanqueroOptions, santisimoApi, type ParticipantEmailChangeResult } from '@/services/api';
import { useAuthPermissions } from '@/composables/useAuthPermissions';
import { PICKUP_LOCATIONS } from '@/constants/pickupLocations';
import { inferFieldControl, PARTICIPANT_TYPE_OPTIONS } from '@/constants/participantFieldControls';
import { useI18n } from 'vue-i18n';
import { useToast } from '@repo/ui';
import { useRetreatStore } from '@/stores/retreatStore';
import type { Tag } from '@repo/types';
import { connectivity } from '@/offline/connectivity';
import { ChevronDown, ChevronUp, User, Phone, Users, Heart, ClipboardList, MapPin, Briefcase, FileText, Shield, Tag as TagIcon, Copy, Pencil } from 'lucide-vue-next';

type ShirtType = {
  id: string; name: string; color?: string | null; requiredForWalkers: boolean;
  optionalForServers: boolean; sortOrder: number; availableSizes?: string[] | null;
}

const props = withDefaults(defineProps<{
  participant: any;
  columnsToShow: string[];
  columnsToEdit: string[];
  allColumns: { key: string; label: string; type?: string }[];
  shirtTypes?: ShirtType[];
  /**
   * Which dialog layout to render. Palancas mode used to be inferred from
   * columnsToShow, but that list also unions the user's column-picker
   * preferences, so a walker list with the palanca columns visible flipped
   * the whole dialog. The hosting view states it instead: ParticipantList
   * derives it from columnsToShowInForm, which PalancasView always fills
   * with 'palancasCoordinator'.
   */
  mode?: 'default' | 'palancas';
}>(), {
  mode: 'default',
});

const emit = defineEmits(['save', 'cancel', 'participant-patched']);

const { toast } = useToast();
const { t } = useI18n();
const localParticipant = ref<any>({});
// Last participant state synced into the form (formatted like the inputs).
// The watcher diffs the form copy against it to tell user edits apart from
// external patches, so a quick phone save never wipes unsaved form edits.
const lastSyncedParticipant = ref<Record<string, any> | null>(null);
const selectedTags = ref<Tag[]>([]);
const showContactDetails = ref(false);
const availabilityBlocks = ref<Array<{ id?: string; startTime: string; endTime: string }>>([]);
const shirtSizesByType = ref<Record<string, string>>({});
// Sync snapshot of the shirt sizes the participant row carried at the last
// watcher fire — same pattern as lastSyncedParticipant: a size the user picked
// but hasn't saved lives ONLY in shirtSizesByType (outside localParticipant),
// so it must survive an external patch of the SAME participant (each quick
// phone save fires the watcher twice: optimistic + canonical).
const lastSyncedSizes = ref<Record<string, string>>({});
const activeTab = ref<'datos' | 'camisetas'>('datos');

const selectedShirtCount = computed(() =>
  Object.values(shirtSizesByType.value).filter(v => v && v !== 'null').length
);

const isAngelito = computed(() => localParticipant.value?.type === 'partial_server');

const retreatStore = useRetreatStore();
const participantRetreat = computed(() => {
  const rid = props.participant?.retreatId;
  if (!rid) return null;
  return retreatStore.retreats.find((r: any) => r.id === rid) ?? null;
});

// Country of the participant's retreat house: drives the quick editor's
// per-country phone validation (GET /retreats ships the `house` relation, but
// the Retreat type only declares houseId).
const participantCountry = computed<string | null>(
  () => (participantRetreat.value as any)?.house?.country ?? null,
);

// The mini-editor already updated the store row; re-emit so the view hosting
// the dialog syncs its copy (participantToEdit) with the server's canonical
// response.
const onQuickPhonesSaved = (result: unknown) => emit('participant-patched', result);

// The refusal mark was toggled from the ficha header: this copy and the one
// the hosting view holds must show the new state before the form is saved.
const onAiAssistantOptOutSaved = (change: { id: string; aiAssistantOptOut: boolean }) => {
  localParticipant.value.aiAssistantOptOut = change.aiAssistantOptOut;
  emit('participant-patched', change);
};

// Email is the participant's global identity (D1): read-only in this form,
// corrected through its own dialog behind participant:identity:update. The
// generic PUT also strips it server-side, so a stale client cannot write it.
const { hasPermission } = useAuthPermissions();
const canCorrectEmail = computed(() => hasPermission('participant:identity:update'));
const emailDialogOpen = ref(false);
// Icon-only copy: the address is readable right there, this saves the
// select-all dance. Clipboard can be unavailable (no https / permissions) —
// same tolerance as WhatsAppSendQueue, but here the click was explicit, so
// the failure gets a toast instead of passing in silence.
const copyEmail = async () => {
  const email = String(localParticipant.value?.email ?? '');
  if (!email) return;
  try {
    await navigator.clipboard.writeText(email);
    toast({ description: t('participants.emailChange.copied') });
  } catch {
    toast({ description: t('participants.emailChange.copyFailed') });
  }
};
const onEmailChanged = (result: ParticipantEmailChangeResult) => {
  if (!result.changed) return;
  localParticipant.value.email = result.participant.email;
  emit('participant-patched', {
    id: result.participant.id,
    email: result.participant.email,
  });
};

async function loadAvailability() {
  const retreatId = props.participant?.retreatId;
  const participantId = props.participant?.id;
  if (!retreatId || !participantId) {
    availabilityBlocks.value = [];
    return;
  }
  try {
    const rows = await santisimoApi.getParticipantAvailability(retreatId, participantId);
    availabilityBlocks.value = rows.map((r) => ({
      id: r.id,
      startTime: r.startTime,
      endTime: r.endTime,
    }));
  } catch (e) {
    availabilityBlocks.value = [];
  }
}

const isPalancasView = computed(() => props.mode === 'palancas');

const palanqueroOptions = ref([
  { value: 'Palanquero 1', label: 'Palanquero 1' },
  { value: 'Palanquero 2', label: 'Palanquero 2' },
  { value: 'Palanquero 3', label: 'Palanquero 3' },
]);

/**
 * Estado de palancas con el criterio ÚNICO de `@repo/utils`.
 *
 * Antes era `Number(p.palancasReceived) > 0`, que con una ficha en prosa
 * ("tres cartas de su mamá") daba NaN y la mostraba como «Pendiente» aunque
 * sí tuviera cartas. Ahora esa ficha se distingue: `unknown`.
 */
const palancas = computed(() => resolvePalancas(localParticipant.value ?? {}));

const palancasStatus = computed(() => {
  const p = localParticipant.value;
  if (palancas.value.milestone === 'unknown') return 'unknown';
  if ((palancas.value.count ?? 0) > 0) return 'received';
  if (p.palancasRequested) return 'requested';
  if (p.palancasCoordinator) return 'assigned';
  return 'pending';
});

const palancasStatusConfig = computed(() => {
  const configs: Record<string, { label: string; bg: string; text: string; dot: string }> = {
    received: { label: 'Recibidas', bg: 'bg-green-100', text: 'text-green-800', dot: 'bg-green-500' },
    unknown: { label: 'Anotadas como texto', bg: 'bg-purple-100', text: 'text-purple-800', dot: 'bg-purple-500' },
    requested: { label: 'Solicitadas', bg: 'bg-blue-100', text: 'text-blue-800', dot: 'bg-blue-500' },
    assigned: { label: 'Coordinador Asignado', bg: 'bg-yellow-100', text: 'text-yellow-800', dot: 'bg-yellow-500' },
    pending: { label: 'Pendiente', bg: 'bg-gray-100', text: 'text-gray-600', dot: 'bg-gray-400' },
  };
  return configs[palancasStatus.value];
});

const hasAnyPhone = computed(() => {
  const p = props.participant;
  return p?.homePhone || p?.workPhone || p?.cellPhone;
});

const hasInviterInfo = computed(() => {
  const p = props.participant;
  return p?.invitedBy || p?.inviterCellPhone || p?.inviterEmail;
});

const hasEmergencyContacts = computed(() => {
  const p = props.participant;
  return p?.emergencyContact1Name || p?.emergencyContact2Name;
});

// Field grouping for the generic edit form
const fieldGroups: { key: string; label: string; icon: string; keys: string[] }[] = [
  { key: 'identity', label: 'Identificaci\u00f3n', icon: 'user', keys: ['id_on_retreat', 'type', 'firstName', 'lastName', 'nickname', 'tags'] },
  { key: 'personal', label: 'Datos Personales', icon: 'fileText', keys: ['birthDate', 'maritalStatus', 'gender', 'occupation', 'sacraments', 'tshirtSize'] },
  { key: 'contact', label: 'Contacto', icon: 'phone', keys: ['email', 'cellPhone', 'homePhone', 'workPhone'] },
  { key: 'address', label: 'Direcci\u00f3n', icon: 'mapPin', keys: ['street', 'houseNumber', 'neighborhood', 'postalCode', 'city', 'state', 'country', 'parish'] },
  { key: 'health', label: 'Salud', icon: 'shield', keys: ['snores', 'hasMedication', 'medicationDetails', 'medicationSchedule', 'hasDietaryRestrictions', 'dietaryRestrictionsDetails', 'disabilitySupport'] },
  { key: 'inviter', label: 'Invitador', icon: 'users', keys: ['invitedBy', 'isInvitedByEmausMember', 'inviterHomePhone', 'inviterWorkPhone', 'inviterCellPhone', 'inviterEmail'] },
  { key: 'emergency', label: 'Emergencia', icon: 'heart', keys: ['emergencyContact1Name', 'emergencyContact1Relation', 'emergencyContact1HomePhone', 'emergencyContact1WorkPhone', 'emergencyContact1CellPhone', 'emergencyContact1Email', 'emergencyContact2Name', 'emergencyContact2Relation', 'emergencyContact2HomePhone', 'emergencyContact2WorkPhone', 'emergencyContact2CellPhone', 'emergencyContact2Email'] },
  { key: 'logistics', label: 'Log\u00edstica', icon: 'briefcase', keys: ['pickupLocation', 'arrivesOnOwn', 'requestsSingleRoom', 'retreatBed.roomNumber', 'tableMesa.name', 'tableId'] },
  // paysAtHouse intentionally absent: no view passes that column through
  // columnsToShow, so it never rendered here — the flag lives in the balances
  // table and the payment modal (specs/pays-at-house).
  { key: 'financial', label: 'Financiero', icon: 'fileText', keys: ['totalPaid', 'paymentRemaining', 'lastPaymentDate', 'paymentStatus', 'isScholarship', 'scholarshipAmount', 'mealCount', 'takesFridayMeal'] },
  { key: 'palancas', label: 'Palancas', icon: 'clipboardList', keys: ['palancasCoordinator', 'palancasRequested', 'palancasReceived', 'palancasNotes'] },
  { key: 'admin', label: 'Administraci\u00f3n', icon: 'fileText', keys: ['isCancelled', 'notes', 'registrationDate', 'lastUpdatedDate', 'retreatId'] },
];

const groupedColumns = computed(() => {
  const visible = props.columnsToShow;
  const groups: { key: string; label: string; icon: string; fields: string[] }[] = [];
  const placed = new Set<string>();

  for (const group of fieldGroups) {
    const fields = group.keys.filter(k => visible.includes(k));
    if (fields.length > 0) {
      groups.push({ key: group.key, label: group.label, icon: group.icon, fields });
      fields.forEach(f => placed.add(f));
    }
  }

  // Catch any ungrouped fields
  const ungrouped = visible.filter(k => !placed.has(k));
  if (ungrouped.length > 0) {
    groups.push({ key: 'other', label: 'Otros', icon: 'fileText', fields: ungrouped });
  }

  return groups;
});

const iconMap: Record<string, any> = {
  user: User,
  phone: Phone,
  users: Users,
  heart: Heart,
  clipboardList: ClipboardList,
  mapPin: MapPin,
  briefcase: Briefcase,
  fileText: FileText,
  shield: Shield,
  tagIcon: TagIcon,
};

const getColumnLabel = (key: string) => {
  const col = props.allColumns.find(c => c.key === key);
  return col ? col.label : key;
};

const maxBirthDate = computed(() => {
  const d = new Date()
  d.setFullYear(d.getFullYear() - 20)
  return d.toISOString().slice(0, 10)
})

const READ_ONLY_COMPUTED_FIELDS = ['totalPaid', 'paymentRemaining', 'paymentStatus', 'lastPaymentDate'];

const getColumnType = (key: string) => {
    // Caller-configured type wins (allColumns may carry a col.type override).
    const col = props.allColumns.find(c => c.key === key);
    if (col && col.type) return col.type;
    // Everything else comes from the shared catalog so this form and the bulk edit
    // modal cannot drift apart again (see participantFieldControls.ts).
    return inferFieldControl(key).control;
}

const formatDateForInput = (date: string | Date | null | undefined) => {
  console.log('formatDateForInput - input date:', date);
  console.log('formatDateForInput - input date type:', typeof date);

  if (!date) return '';

  // Parse the date string directly to avoid timezone conversion
  let year, month, day;

  if (typeof date === 'string') {
    // Handle ISO format (YYYY-MM-DDTHH:mm:ss.sssZ)
    if (date.includes('T')) {
      const datePart = date.split('T')[0];
      [year, month, day] = datePart.split('-');
    } else {
      // Handle YYYY-MM-DD format
      [year, month, day] = date.split('-');
    }
  } else {
    // Handle Date object - use UTC methods to avoid timezone issues
    year = date.getUTCFullYear();
    month = String(date.getUTCMonth() + 1).padStart(2, '0');
    day = String(date.getUTCDate()).padStart(2, '0');
  }

  if (!year || !month || !day) return '';

  const result = `${year}-${month}-${day}`;
  console.log('formatDateForInput - formatted result:', result);
  return result;
};

const formatDateForDisplay = (date: string | Date | null | undefined) => {
  if (!date) return 'N/A';

  // Parse the date string directly to avoid timezone conversion
  let year, month, day;

  if (typeof date === 'string') {
    // Handle ISO format (YYYY-MM-DDTHH:mm:ss.sssZ)
    if (date.includes('T')) {
      const datePart = date.split('T')[0];
      [year, month, day] = datePart.split('-');
    } else {
      // Handle YYYY-MM-DD format
      [year, month, day] = date.split('-');
    }
  } else {
    // Handle Date object - use UTC methods to avoid timezone issues
    year = date.getUTCFullYear();
    month = String(date.getUTCMonth() + 1).padStart(2, '0');
    day = String(date.getUTCDate()).padStart(2, '0');
  }

  if (!year || !month || !day) return 'N/A';

  return `${day}/${month}/${year}`;
};

const loadParticipantTags = async () => {
  if (!props.participant?.id) return;
  try {
    const tags = await getParticipantTags(props.participant.id);
    selectedTags.value = tags;
  } catch (error) {
    console.error('Error loading participant tags:', error);
  }
};

watch(() => props.participant, (newVal) => {
  console.log('EditParticipantForm - participant changed:', newVal);
  console.log('EditParticipantForm - birthDate value:', newVal?.birthDate);
  console.log('EditParticipantForm - birthDate type:', typeof newVal?.birthDate);

  if (!newVal) {
    localParticipant.value = {};
    lastSyncedParticipant.value = null;
    return;
  }

  // Fields the user edited but hasn't saved: an external patch of the SAME
  // participant (quick phone save, inline table edit) must not wipe them.
  // Keep diverging values over the incoming ones; a different participant
  // resets the form wholesale.
  const sameParticipant =
    (newVal.id ?? null) === (lastSyncedParticipant.value?.id ?? null);
  const dirtyKeys = sameParticipant
    ? Object.keys(localParticipant.value ?? {}).filter(
        (key) => localParticipant.value[key] !== lastSyncedParticipant.value?.[key],
      )
    : [];

  // Create a copy and format dates properly
  const formattedData = { ...newVal };

  // Format date fields for the date input
  props.allColumns.forEach(col => {
    if (getColumnType(col.key) === 'date' && formattedData[col.key]) {
      formattedData[col.key] = formatDateForInput(formattedData[col.key]);
    }
  });

  lastSyncedParticipant.value = { ...formattedData };
  for (const key of dirtyKeys) formattedData[key] = localParticipant.value[key];
  localParticipant.value = formattedData;

  // Seed shirt sizes from participant_shirt_size (when the row carries them),
  // preserving the dirty ones: the Camisetas tab edits live only in
  // shirtSizesByType, so rebuilding wholesale on an external patch of the same
  // participant would silently revert an unsaved pick right before Guardar.
  const sizesMap: Record<string, string> = {};
  const existingSizes: Array<{ shirtTypeId: string; size: string }> = newVal?.shirtSizes ?? [];
  for (const s of existingSizes) {
    sizesMap[s.shirtTypeId] = s.size;
  }
  const sizeOf = (m: Record<string, string>, k: string) => m[k] ?? 'null';
  const dirtySizes = sameParticipant
    ? Object.keys(shirtSizesByType.value).filter(
        (k) => sizeOf(shirtSizesByType.value, k) !== sizeOf(lastSyncedSizes.value, k),
      )
    : [];
  const prevSizes = shirtSizesByType.value;
  lastSyncedSizes.value = { ...sizesMap };
  shirtSizesByType.value = sizesMap;
  for (const k of dirtySizes) shirtSizesByType.value[k] = prevSizes[k];
  // Only a DIFFERENT participant resets the tab: an external patch of the
  // same one (quick phone save) must not yank the user off the tab they are
  // reading (e.g. camisetas).
  if (!sameParticipant) activeTab.value = 'datos';

  // Load tags for the participant
  loadParticipantTags();
  // Load angelito availability (only meaningful when type=partial_server)
  loadAvailability();
}, { immediate: true, deep: true });

watch(() => props.participant?.retreatId, async (retreatId) => {
  if (retreatId) {
    try {
      palanqueroOptions.value = await fetchPalanqueroOptions(retreatId);
    } catch (e) {
      console.error('Error loading palanquero options:', e);
    }
  }
}, { immediate: true });

const tagIdsOf = (tags: any[]) =>
  new Set((tags || []).map((tag: any) => tag?.tag?.id || tag?.id).filter(Boolean));

const handleSave = async () => {
  // What the user changed, compared before the formatting below (dates, booleans).
  // Without signal only some fields can be saved (specs/offline-mode, D13): the
  // parent decides with this, and names the fields it cannot save.
  const dirtyKeys = Object.keys(localParticipant.value ?? {}).filter(
    (key) => localParticipant.value[key] !== lastSyncedParticipant.value?.[key],
  );
  const savedTagIds = tagIdsOf(props.participant?.tags || []);
  const currentTagIds = tagIdsOf(selectedTags.value);
  if (savedTagIds.size !== currentTagIds.size || [...currentTagIds].some((id) => !savedTagIds.has(id))) {
    dirtyKeys.push('tags');
  }
  const changes = {
    dirtyKeys,
    labels: Object.fromEntries(dirtyKeys.map((key) => [key, getColumnLabel(key)])),
  };

  const participantToSave = { ...localParticipant.value };

  // Remove relation objects and read-only fields that the API doesn't expect
  delete participantToSave.tags;
  delete (participantToSave as any).participantTags;
  delete participantToSave.retreatBed;
  delete participantToSave.tableMesa;
  delete participantToSave.payments;
  delete participantToSave.responsibilities;
  delete participantToSave.retreat;
  delete participantToSave.user;
  // The refusal mark changes only through its own toggle, which asks for
  // confirmation: a form opened before someone refused must not lift it.
  delete (participantToSave as any).aiAssistantOptOut;

  // Log what's being sent for debugging
  //console.log('Saving participant:', JSON.stringify(participantToSave, null, 2));

  // Note: retreatBedId has been removed from participant entity
  // Bed assignments are now handled through the retreat_bed table only
  if (participantToSave.tableId === null || participantToSave.tableId === '') {
    delete participantToSave.tableId;
  }

  for (const key in participantToSave) {
    if (getColumnType(key) === 'boolean' && participantToSave[key] === null) {
      participantToSave[key] = false;
    }

    // Ensure dates are properly formatted as ISO strings
    if (getColumnType(key) === 'date' && participantToSave[key]) {
      if (typeof participantToSave[key] === 'string') {
        // Convert string dates to Date objects then back to ISO string to ensure proper format
        const date = new Date(participantToSave[key]);
        if (!isNaN(date.getTime())) {
          participantToSave[key] = date.toISOString();
        }
      } else if (participantToSave[key] instanceof Date) {
        participantToSave[key] = participantToSave[key].toISOString();
      }
    }
  }

  // Incluir tallas de playera si hay shirt types configurados
  if (props.shirtTypes && props.shirtTypes.length > 0) {
    participantToSave.shirtSizes = Object.entries(shirtSizesByType.value)
      .filter(([, size]) => size && size !== 'null')
      .map(([shirtTypeId, size]) => ({ shirtTypeId, size }));
  }

  // Save participant data first
  emit('save', participantToSave, changes);

  // Persistir disponibilidad si es angelito (no bloquea el save principal en error)
  if (
    participantToSave.type === 'partial_server' &&
    props.participant?.retreatId &&
    props.participant?.id
  ) {
    try {
      await santisimoApi.setParticipantAvailability(
        props.participant.retreatId,
        props.participant.id,
        availabilityBlocks.value.map((b) => ({ startTime: b.startTime, endTime: b.endTime })),
      );
    } catch (e: any) {
      toast({
        title: t('santisimo.angelitoAvailabilitySaveError'),
        description: e?.response?.data?.message || e?.message,
        variant: 'destructive',
      });
    }
  }

  // Tags are saved by their own requests, which need signal; without it the
  // parent refused the whole save if they changed (specs/offline-mode, D13).
  if (!connectivity.online) return;

  // Handle tag updates separately
  try {
    const currentTags = selectedTags.value;
    const existingTags = props.participant.tags || [];
    const existingTagIds = new Set(existingTags.map((t: any) => t.tag?.id || t.id).filter(Boolean));

    // Add new tags
    for (const tag of currentTags) {
      if (!existingTagIds.has(tag.id)) {
        await assignTagToParticipant(props.participant.id, tag.id);
      }
    }

    // Remove removed tags
    for (const existingTag of existingTags) {
      const tagId = existingTag.tag?.id || existingTag.id;
      if (!currentTags.find((t) => t.id === tagId)) {
        await removeTagFromParticipant(props.participant.id, tagId);
      }
    }

    // Reload tags after saving
    await loadParticipantTags();
  } catch (error: any) {
    console.error('Error saving tags:', error);
    toast({
      title: 'Error al guardar etiquetas',
      description: error.response?.data?.message || error.message,
      variant: 'destructive',
    });
  }
};

const handleCancel = () => {
  emit('cancel');
};

const calculateAge = (birthDate: string | Date) => {
  if (!birthDate) return 'N/A';
  const birth = new Date(birthDate);
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();

  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age--;
  }

  return age;
};
</script>

<template>
  <!-- ==================== PALANCAS-SPECIFIC LAYOUT ==================== -->
  <template v-if="isPalancasView">

    <!-- Tab bar (solo cuando hay tipos de camiseta configurados) -->
    <div v-if="shirtTypes && shirtTypes.length > 0" class="flex gap-1 border-b border-gray-200 mb-4">
      <button
        :class="['flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors rounded-t-md', activeTab === 'datos' ? 'border-purple-600 text-purple-700 bg-purple-50/60' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50']"
        @click="activeTab = 'datos'"
      >Datos</button>
      <button
        :class="['flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors rounded-t-md', activeTab === 'camisetas' ? 'border-purple-600 text-purple-700 bg-purple-50/60' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50']"
        @click="activeTab = 'camisetas'"
      >
        Camisetas
        <span v-if="selectedShirtCount > 0" :class="['text-xs font-semibold px-1.5 py-0.5 rounded-full', activeTab === 'camisetas' ? 'bg-purple-600 text-white' : 'bg-gray-200 text-gray-600']">{{ selectedShirtCount }}</span>
      </button>
    </div>

    <!-- Tab: Datos -->
    <div v-show="activeTab === 'datos'" class="space-y-5 max-h-[70vh] overflow-y-auto pr-1">

      <!-- Participant Summary Card -->
      <div class="rounded-xl border border-gray-200 bg-gradient-to-r from-purple-50 to-white overflow-hidden">
        <!-- Header row: name, age, status badge -->
        <div class="flex items-center justify-between px-5 py-4">
          <div class="flex items-center gap-4">
            <div class="flex items-center justify-center w-10 h-10 rounded-full bg-purple-100 text-purple-700">
              <User class="w-5 h-5" />
            </div>
            <div>
              <h3 class="text-lg font-semibold text-gray-900">{{ participant.firstName }} {{ participant.lastName }}</h3>
              <div class="flex items-center gap-3 text-sm text-gray-500 mt-0.5">
                <span>#{{ participant.id_on_retreat }}</span>
                <span v-if="participant.birthDate">{{ calculateAge(participant.birthDate) }} a&ntilde;os</span>
                <span class="flex items-center gap-1">
                  <Phone v-if="participant.cellPhone" class="w-3 h-3" />
                  <template v-if="participant.cellPhone">{{ participant.cellPhone }}</template>
                  <ParticipantQuickPhoneEditor
                    :participant="participant"
                    :country="participantCountry"
                    @saved="onQuickPhonesSaved"
                  />
                  <!-- specs/pays-at-house: el palanquero marca aquí que el
                       caminante pagará al llegar a la casa de retiro. -->
                  <ParticipantPaysAtHouseToggle v-if="isPalancasView" :participant="participant" />
                </span>
              </div>
              <!-- specs/mcp-server, A8: the refusal mark, next to the other
                   per-walker actions of this card. -->
              <span class="mt-1 flex items-center gap-2">
                <span
                  v-if="participant.aiAssistantOptOut"
                  class="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700"
                  data-testid="ai-assistant-opt-out-badge"
                >
                  {{ t('aiAssistantOptOut.badge') }}
                </span>
                <ParticipantAiAssistantOptOutToggle :participant="participant" @saved="onAiAssistantOptOutSaved" />
              </span>
            </div>
          </div>
          <!-- Status Badge -->
          <div :class="[palancasStatusConfig.bg, palancasStatusConfig.text, 'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium']">
            <span :class="[palancasStatusConfig.dot, 'w-1.5 h-1.5 rounded-full']"></span>
            {{ palancasStatusConfig.label }}
          </div>
        </div>

        <!-- Collapsible contact details -->
        <div v-if="hasAnyPhone || hasInviterInfo || hasEmergencyContacts">
          <button
            @click="showContactDetails = !showContactDetails"
            class="w-full flex items-center justify-between px-5 py-2.5 text-xs font-medium text-gray-500 bg-gray-50/80 hover:bg-gray-100/80 transition-colors border-t border-gray-100"
          >
            <span>Datos de contacto y emergencia</span>
            <ChevronDown v-if="!showContactDetails" class="w-4 h-4" />
            <ChevronUp v-else class="w-4 h-4" />
          </button>

          <div v-if="showContactDetails" class="px-5 py-3 border-t border-gray-100 bg-white/50">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
              <!-- Phones -->
              <div v-if="hasAnyPhone">
                <div class="flex items-center gap-1.5 text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
                  <Phone class="w-3 h-3" />
                  Tel&eacute;fonos
                </div>
                <div class="space-y-1 text-gray-700">
                  <div v-if="participant.homePhone"><span class="text-gray-400">Casa:</span> {{ participant.homePhone }}</div>
                  <div v-if="participant.workPhone"><span class="text-gray-400">Trabajo:</span> {{ participant.workPhone }}</div>
                  <div v-if="participant.cellPhone"><span class="text-gray-400">Celular:</span> {{ participant.cellPhone }}</div>
                </div>
              </div>

              <!-- Inviter -->
              <div v-if="hasInviterInfo">
                <div class="flex items-center gap-1.5 text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
                  <Users class="w-3 h-3" />
                  Invitador
                </div>
                <div class="space-y-1 text-gray-700">
                  <div v-if="participant.invitedBy">{{ participant.invitedBy }}</div>
                  <div v-if="participant.isInvitedByEmausMember !== null" class="text-gray-400">
                    {{ participant.isInvitedByEmausMember ? 'Miembro Ema&uacute;s' : 'No miembro' }}
                  </div>
                  <div v-if="participant.inviterCellPhone"><span class="text-gray-400">Tel:</span> {{ participant.inviterCellPhone }}</div>
                  <div v-if="participant.inviterEmail" class="text-xs text-gray-400 truncate">{{ participant.inviterEmail }}</div>
                </div>
              </div>

              <!-- Emergency Contacts -->
              <div v-if="hasEmergencyContacts">
                <div class="flex items-center gap-1.5 text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
                  <Heart class="w-3 h-3" />
                  Emergencia
                </div>
                <div class="space-y-2 text-gray-700">
                  <div v-if="participant.emergencyContact1Name">
                    <div class="font-medium">{{ participant.emergencyContact1Name }}</div>
                    <div class="text-xs text-gray-400">{{ participant.emergencyContact1Relation }}</div>
                    <div v-if="participant.emergencyContact1CellPhone" class="text-xs">{{ participant.emergencyContact1CellPhone }}</div>
                  </div>
                  <div v-if="participant.emergencyContact2Name" class="pt-1 border-t border-gray-100">
                    <div class="font-medium">{{ participant.emergencyContact2Name }}</div>
                    <div class="text-xs text-gray-400">{{ participant.emergencyContact2Relation }}</div>
                    <div v-if="participant.emergencyContact2CellPhone" class="text-xs">{{ participant.emergencyContact2CellPhone }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Palancas Edit Card -->
      <div class="rounded-xl border border-purple-200 bg-white overflow-hidden">
        <div class="flex items-center gap-2 px-5 py-3 bg-purple-50 border-b border-purple-100">
          <ClipboardList class="w-4 h-4 text-purple-600" />
          <h4 class="text-sm font-semibold text-purple-900">Gestionar Palancas</h4>
        </div>

        <div class="p-5 space-y-5">
          <!-- Row 1: Coordinator + Requested toggle -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div class="space-y-2">
              <Label for="palancasCoordinator" class="text-sm font-medium text-gray-700">Coordinador de Palancas</Label>
              <Select
                :model-value="localParticipant.palancasCoordinator"
                @update:model-value="(value: string) => localParticipant.palancasCoordinator = value"
              >
                <SelectTrigger class="w-full">
                  <SelectValue placeholder="Seleccionar coordinador" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="opt in palanqueroOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div class="space-y-2">
              <Label for="palancasRequested" class="text-sm font-medium text-gray-700">Palancas Solicitadas</Label>
              <div class="flex items-center gap-3 pt-1">
                <Switch
                  id="palancasRequested"
                  :model-value="localParticipant.palancasRequested"
                  @update:model-value="(value: boolean) => localParticipant.palancasRequested = value"
                />
                <span class="text-sm text-gray-500">{{ localParticipant.palancasRequested ? 'S&iacute;' : 'No' }}</span>
              </div>
            </div>
          </div>

          <!-- Row 2: Received -->
          <div class="space-y-2">
            <Label for="palancasReceivedCount" class="text-sm font-medium text-gray-700">Cartas Recibidas</Label>
            <Input
              id="palancasReceivedCount"
              v-model="localParticipant.palancasReceivedCount"
              type="number"
              min="0"
              placeholder="Cu&aacute;ntas cartas lleva"
              class="w-full"
            />
            <p class="text-xs text-gray-500">
              S&oacute;lo el n&uacute;mero. Lo que quieras contar (de qui&eacute;n vinieron, si falta alguna) va en las notas de abajo.
            </p>
            <p v-if="palancas.milestone === 'unknown'" class="text-xs text-purple-700">
              Estaba anotado como texto: &laquo;{{ localParticipant.palancasReceived }}&raquo;. Escribe el n&uacute;mero para que cuente.
            </p>
          </div>

          <!-- Row 3: Notes -->
          <div class="space-y-2">
            <Label for="palancasNotes" class="text-sm font-medium text-gray-700">Notas de Palancas</Label>
            <Textarea
              id="palancasNotes"
              v-model="localParticipant.palancasNotes"
              placeholder="Notas adicionales sobre las palancas..."
              class="w-full min-h-[80px]"
            />
          </div>
        </div>
      </div>
    </div><!-- /Tab datos palancas -->

    <!-- Tab: Camisetas (palancas) -->
    <div v-if="shirtTypes && shirtTypes.length > 0" v-show="activeTab === 'camisetas'" class="space-y-3 py-2 max-h-[65vh] overflow-y-auto pr-1">
      <div v-for="t in [...shirtTypes].sort((a, b) => a.sortOrder - b.sortOrder)" :key="t.id"
           class="flex items-center justify-between gap-4 py-3 px-1 border-b border-gray-100 last:border-0">
        <div class="flex flex-col min-w-0">
          <span class="text-sm font-medium text-gray-800">{{ t.name }}</span>
          <span v-if="shirtSizesByType[t.id] && shirtSizesByType[t.id] !== 'null'"
                class="text-xs text-purple-600 font-semibold mt-0.5">Talla {{ shirtSizesByType[t.id] }}</span>
          <span v-else class="text-xs text-gray-400 mt-0.5">Sin seleccionar</span>
        </div>
        <Select
          :model-value="shirtSizesByType[t.id] ?? 'null'"
          @update:model-value="(v: any) => (shirtSizesByType[t.id] = v)"
        >
          <SelectTrigger class="w-28 shrink-0">
            <SelectValue placeholder="Sin talla" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="null">Sin talla</SelectItem>
            <SelectItem v-for="s in (t.availableSizes?.length ? t.availableSizes : ['M','L','XL','XXL'])" :key="s" :value="s">{{ s }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>

    <!-- Actions -->
    <div class="flex justify-end gap-2 mt-5 pt-4 border-t border-gray-100">
      <Button variant="outline" @click="handleCancel">Cancelar</Button>
      <Button @click="handleSave" class="bg-purple-600 hover:bg-purple-700">Guardar</Button>
    </div>
  </template>

  <!-- ==================== GENERIC FORM LAYOUT (non-palancas views) ==================== -->
  <template v-else>

    <!-- Tab bar (solo cuando hay tipos de camiseta configurados) -->
    <div v-if="shirtTypes && shirtTypes.length > 0" class="flex gap-1 border-b border-gray-200 mb-4">
      <button
        :class="['flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors rounded-t-md', activeTab === 'datos' ? 'border-purple-600 text-purple-700 bg-purple-50/60' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50']"
        @click="activeTab = 'datos'"
      >Datos</button>
      <button
        :class="['flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors rounded-t-md', activeTab === 'camisetas' ? 'border-purple-600 text-purple-700 bg-purple-50/60' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50']"
        @click="activeTab = 'camisetas'"
      >
        Camisetas
        <span v-if="selectedShirtCount > 0" :class="['text-xs font-semibold px-1.5 py-0.5 rounded-full', activeTab === 'camisetas' ? 'bg-purple-600 text-white' : 'bg-gray-200 text-gray-600']">{{ selectedShirtCount }}</span>
      </button>
    </div>

    <!-- Tab: Datos -->
    <div v-show="activeTab === 'datos'" class="space-y-4 max-h-[70vh] overflow-y-auto pr-1">

      <!-- Participant Header -->
      <div class="flex items-center gap-3 pb-3 border-b border-gray-100">
        <div class="flex items-center justify-center w-9 h-9 rounded-full bg-gray-100 text-gray-600">
          <User class="w-4 h-4" />
        </div>
        <div>
          <h3 class="text-base font-semibold text-gray-900">{{ participant.firstName }} {{ participant.lastName }}</h3>
          <div class="flex items-center gap-2 text-xs text-gray-400">
            <span v-if="participant.id_on_retreat">#{{ participant.id_on_retreat }}</span>
            <span v-if="participant.birthDate">{{ calculateAge(participant.birthDate) }} a&ntilde;os</span>
            <span v-if="participant.cellPhone">{{ participant.cellPhone }}</span>
          </div>
        </div>
        <!-- specs/mcp-server, A8: the person asked that AI assistants not be
             used with their data. Visible while it holds, not only on hover.
             Clear of the scrollbar: this header scrolls with the form. -->
        <div class="ml-auto mr-4 flex items-center gap-2">
          <span
            v-if="participant.aiAssistantOptOut"
            class="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700"
            data-testid="ai-assistant-opt-out-badge"
          >
            {{ t('aiAssistantOptOut.badge') }}
          </span>
          <ParticipantAiAssistantOptOutToggle :participant="participant" @saved="onAiAssistantOptOutSaved" />
        </div>
      </div>

      <!-- Without signal only some fields can be saved (specs/offline-mode, D13) -->
      <p
        v-if="!connectivity.online"
        class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        data-testid="offline-edit-notice"
      >
        {{ t('offline.edit.notice') }}
      </p>

      <!-- Grouped Field Sections -->
      <div v-for="group in groupedColumns" :key="group.key" class="rounded-lg border border-gray-150 overflow-hidden">
        <!-- Section Header -->
        <div class="flex items-center gap-2 px-4 py-2.5 bg-gray-50 border-b border-gray-100">
          <component :is="iconMap[group.icon] || FileText" class="w-3.5 h-3.5 text-gray-500" />
          <span class="text-xs font-semibold text-gray-600 uppercase tracking-wide">{{ group.label }}</span>
        </div>

        <!-- Fields Grid -->
        <div class="p-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-3">
          <div
            v-for="key in group.fields"
            :key="key"
            :class="[
              'space-y-1.5',
              getColumnType(key) === 'textarea' ? 'sm:col-span-2 md:col-span-3' : '',
              getColumnType(key) === 'tags' ? 'sm:col-span-2 md:col-span-3' : ''
            ]"
          >
            <Label v-if="getColumnType(key) !== 'tags'" :for="key" class="text-xs font-medium text-gray-500">{{ getColumnLabel(key) }}</Label>
            <!-- Email: global identity, shown read-only with its own audited
                 door (D1/D7). Outside the columnsToEdit gate on purpose: the
                 generic edit never carries email (ParticipantList already
                 excluded it), but the address must stay visible. Copy is open
                 to anyone who can see the field; the pencil (correction) stays
                 behind participant:identity:update. -->
            <div v-if="key === 'email'" class="flex items-center gap-1.5">
              <Input
                :id="key"
                :model-value="localParticipant[key]"
                disabled
                class="w-full flex-1 min-w-0"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="shrink-0 h-8 w-8 text-gray-500 hover:text-gray-700"
                :aria-label="t('participants.emailChange.copy')"
                @click="copyEmail"
              >
                <Copy class="h-4 w-4" />
              </Button>
              <Button
                v-if="canCorrectEmail"
                type="button"
                variant="ghost"
                size="icon"
                class="shrink-0 h-8 w-8 text-gray-500 hover:text-blue-600 hover:bg-blue-50"
                :aria-label="t('participants.emailChange.openButton')"
                @click="emailDialogOpen = true"
              >
                <Pencil class="h-4 w-4" />
              </Button>
              <ParticipantEmailChangeDialog
                :open="emailDialogOpen"
                :participant="participant"
                @close="emailDialogOpen = false"
                @saved="onEmailChanged"
              />
            </div>
            <template v-else-if="columnsToEdit.includes(key) && !READ_ONLY_COMPUTED_FIELDS.includes(key)">
              <Input
                v-if="getColumnType(key) === 'text'"
                :id="key"
                v-model="localParticipant[key]"
                class="w-full"
              />
              <Input
                v-if="getColumnType(key) === 'number'"
                type="number"
                :id="key"
                v-model="localParticipant[key]"
                step="0.01"
                min="0"
                class="w-full"
              />
              <Input
                v-if="getColumnType(key) === 'date'"
                type="date"
                :id="key"
                v-model="localParticipant[key]"
                :min="key === 'birthDate' ? '1930-01-01' : undefined"
                :max="key === 'birthDate' ? maxBirthDate : undefined"
                class="w-full"
              />
              <Textarea
                v-if="getColumnType(key) === 'textarea'"
                :id="key"
                v-model="localParticipant[key]"
                class="w-full min-h-[70px]"
              />
              <div v-if="getColumnType(key) === 'boolean'" class="flex items-center gap-2.5 pt-0.5">
                <Switch
                  :id="key"
                  :model-value="localParticipant[key]"
                  @update:model-value="(value: boolean) => localParticipant[key] = value"
                />
                <span class="text-sm text-gray-500">{{ localParticipant[key] ? 'S\u00ed' : 'No' }}</span>
              </div>
              <Select
                v-if="getColumnType(key) === 'select' && key === 'type'"
                :model-value="localParticipant[key]"
                @update:model-value="(value: string) => localParticipant[key] = value"
              >
                <SelectTrigger class="w-full">
                  <SelectValue placeholder="Seleccionar tipo" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="opt in PARTICIPANT_TYPE_OPTIONS" :key="opt.value" :value="opt.value">
                    {{ t(opt.labelKey) }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Select
                v-if="getColumnType(key) === 'select' && key === 'palancasCoordinator'"
                :model-value="localParticipant[key]"
                @update:model-value="(value: string) => localParticipant[key] = value"
              >
                <SelectTrigger class="w-full">
                  <SelectValue placeholder="Seleccionar coordinador" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="opt in palanqueroOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Select
                v-if="getColumnType(key) === 'select' && key === 'pickupLocation'"
                :model-value="localParticipant[key]"
                @update:model-value="(value: string) => localParticipant[key] = value"
              >
                <SelectTrigger class="w-full">
                  <SelectValue placeholder="Seleccionar Punto de Encuentro" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="opt in PICKUP_LOCATIONS" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <TagSelector
                v-if="getColumnType(key) === 'tags'"
                v-model="selectedTags"
                :retreatId="participant.retreatId"
                class="w-full"
              />
            </template>
            <!-- Read-only field display -->
            <div v-else class="flex items-center min-h-[36px] px-3 py-1.5 bg-gray-50 rounded-md border border-gray-100 text-sm text-gray-600">
              <template v-if="key === 'totalPaid' || key === 'paymentRemaining'">
                {{ formatCurrency(participant[key]) }}
              </template>
              <template v-else>
                {{ getColumnType(key) === 'date' ? formatDateForDisplay(participant[key]) : (getColumnType(key) === 'boolean' ? (participant[key] ? 'S\u00ed' : 'No') : (participant[key] || '\u2014')) }}
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- Disponibilidad de angelito -->
      <div
        v-if="isAngelito"
        class="rounded-lg border border-purple-200 bg-purple-50/40 dark:border-purple-800 dark:bg-purple-950/20 p-3 space-y-2"
      >
        <div class="flex items-start justify-between gap-2">
          <div>
            <Label class="text-sm font-medium">
              {{ t('santisimo.angelitoAvailabilityTitle') }}
            </Label>
            <p class="text-xs text-gray-500 mt-0.5">
              {{ t('serverRegistration.fields.angelitoAvailability.hint') }}
            </p>
          </div>
        </div>
        <AngelitoAvailabilityEditor
          v-model="availabilityBlocks"
          :min-date="participantRetreat?.startDate ?? null"
          :max-date="participantRetreat?.endDate ?? null"
        />
      </div>
    </div><!-- /Tab datos genérico -->

    <!-- Tab: Camisetas (genérico) -->
    <div v-if="shirtTypes && shirtTypes.length > 0" v-show="activeTab === 'camisetas'" class="space-y-2 py-2 max-h-[65vh] overflow-y-auto pr-1">
      <div v-for="t in [...shirtTypes].sort((a, b) => a.sortOrder - b.sortOrder)" :key="t.id"
           class="flex items-center justify-between gap-4 py-3 px-1 border-b border-gray-100 last:border-0">
        <div class="flex flex-col min-w-0">
          <span class="text-sm font-medium text-gray-800">{{ t.name }}</span>
          <span v-if="shirtSizesByType[t.id] && shirtSizesByType[t.id] !== 'null'"
                class="text-xs text-purple-600 font-semibold mt-0.5">Talla {{ shirtSizesByType[t.id] }}</span>
          <span v-else class="text-xs text-gray-400 mt-0.5">Sin seleccionar</span>
        </div>
        <Select
          :model-value="shirtSizesByType[t.id] ?? 'null'"
          @update:model-value="(v: any) => (shirtSizesByType[t.id] = v)"
        >
          <SelectTrigger class="w-28 shrink-0">
            <SelectValue placeholder="Sin talla" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="null">Sin talla</SelectItem>
            <SelectItem v-for="s in (t.availableSizes?.length ? t.availableSizes : ['M','L','XL','XXL'])" :key="s" :value="s">{{ s }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>

    <!-- Actions -->
    <div class="flex justify-end gap-2 mt-4 pt-4 border-t border-gray-100">
      <Button variant="outline" @click="handleCancel">Cancelar</Button>
      <Button @click="handleSave">Guardar</Button>
    </div>
  </template>
</template>
