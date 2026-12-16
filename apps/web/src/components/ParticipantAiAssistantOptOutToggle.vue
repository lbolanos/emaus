<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ShieldOff } from 'lucide-vue-next';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from '@repo/ui';
import { useParticipantStore } from '@/stores/participantStore';
import { useRetreatStore } from '@/stores/retreatStore';
import { useAuthPermissions } from '@/composables/useAuthPermissions';

/**
 * Mark / unmark a person who asked that AI assistants not be used with their
 * data (specs/mcp-server, A8). While marked, Claude cannot operate any retreat
 * the person is enrolled in, so marking opens a dialog that says so.
 * Unmarking is confirm-gated: the mark is the person's refusal.
 */
interface OptOutParticipantLike {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  aiAssistantOptOut?: boolean | null;
}

const props = defineProps<{ participant: OptOutParticipantLike }>();

const emit = defineEmits<{
  (e: 'saved', change: { id: string; aiAssistantOptOut: boolean }): void;
}>();

const { t } = useI18n();
const { toast } = useToast();
const participantStore = useParticipantStore();
const retreatStore = useRetreatStore();
const { hasPermission } = useAuthPermissions();

const canEdit = computed(() => hasPermission('participant:update'));
const marked = computed(() => props.participant.aiAssistantOptOut === true);
const participantName = computed(() =>
  [props.participant.firstName, props.participant.lastName]
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .join(' '),
);
const actionLabel = computed(() =>
  marked.value ? t('aiAssistantOptOut.remove') : t('aiAssistantOptOut.mark'),
);

const saving = ref(false);
const dialogOpen = ref(false);

function onClick() {
  if (saving.value) return;
  if (marked.value) {
    void unmark();
    return;
  }
  dialogOpen.value = true;
}

async function save(aiAssistantOptOut: boolean) {
  try {
    saving.value = true;
    const saved = await participantStore.updateParticipant(props.participant.id, {
      aiAssistantOptOut,
      contextRetreatId: retreatStore.selectedRetreatId || undefined,
    } as any);
    if (saved?.queued) {
      // Without signal the mark waits on the phone (specs/offline-mode): the
      // refusal has not reached the server, and the assistant is still allowed.
      toast({ description: t('aiAssistantOptOut.queued'), variant: 'destructive' });
      return;
    }
    await participantStore.fetchParticipants();
    emit('saved', { id: props.participant.id, aiAssistantOptOut });
  } catch (error) {
    console.error('Error saving the AI assistant refusal:', error);
    // Said on the screen: a mark that silently failed leaves the person's
    // data reaching the assistant while the coordinator believes it is off.
    toast({ description: t('aiAssistantOptOut.error'), variant: 'destructive' });
  } finally {
    saving.value = false;
  }
}

function submitMark() {
  // Close before the await (reka-ui: never leave the dialog open across the
  // reload, or the body keeps pointer-events: none).
  dialogOpen.value = false;
  void save(true);
}

async function unmark() {
  if (!window.confirm(t('aiAssistantOptOut.confirmRemove', { name: participantName.value }))) return;
  await save(false);
}
</script>

<template>
  <template v-if="canEdit">
    <button
      type="button"
      class="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-indigo-50"
      :class="marked ? 'text-indigo-600' : 'text-gray-400 hover:text-indigo-600'"
      :disabled="saving"
      :title="actionLabel"
      :aria-label="actionLabel"
      :aria-pressed="marked"
      data-testid="ai-assistant-opt-out-toggle"
      @click.stop="onClick"
    >
      <ShieldOff class="h-3.5 w-3.5" :class="marked ? 'fill-current' : ''" />
    </button>

    <Dialog v-model:open="dialogOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('aiAssistantOptOut.markTitle', { name: participantName }) }}</DialogTitle>
          <DialogDescription>{{ t('aiAssistantOptOut.markDescription') }}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" @click="dialogOpen = false">
            {{ t('common.actions.cancel') }}
          </Button>
          <Button type="button" :disabled="saving" @click="submitMark">
            {{ t('aiAssistantOptOut.confirmMark') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </template>
</template>
