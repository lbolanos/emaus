<template>
  <Dialog v-model:open="isOpen" @keydown.ctrl.s.prevent="sendMessage" @keydown.ctrl.enter.prevent="sendMessage">
    <DialogContent :class="showHistory ? 'max-w-5xl' : 'max-w-2xl'" class="focus:outline-none w-[95vw] max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6">
      <DialogHeader class="pr-10 min-w-0">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <DialogTitle class="truncate">Enviar Mensaje a {{ displayName }}</DialogTitle>
            <DialogDescription>
              Selecciona el método de envío y la plantilla de mensaje
            </DialogDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            @click="toggleHistory"
            class="shrink-0"
            :class="{ 'bg-primary text-primary-foreground': showHistory }"
            :disabled="!canShowHistory"
            :title="!canShowHistory ? 'Selecciona un destinatario' : 'Ver historial de mensajes (Ctrl+H)'"
            accesskey="h"
          >
            <svg class="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
            <span class="hidden sm:inline">Historial</span>
            <Badge v-if="historyMessageCount > 0" variant="secondary" class="ml-2 text-xs">
              {{ historyMessageCount }}
            </Badge>
          </Button>
        </div>
      </DialogHeader>
      <div class="flex flex-col md:flex-row gap-4 md:gap-6">
        <!-- Main Content -->
        <div class="flex-1 space-y-6">
          <!-- Send Method Selection -->
          <div class="space-y-2">
            <Label class="text-sm font-medium">Método de Envío</Label>
            <div class="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                :class="{ 'bg-primary text-primary-foreground': sendMethod === 'whatsapp' }"
                @click="sendMethod = 'whatsapp'"
                title="Enviar por WhatsApp"
              >
                <span class="w-4 h-4 mr-2">📱</span>
                WhatsApp
              </Button>
              <Button
                variant="outline"
                size="sm"
                :class="{ 'bg-primary text-primary-foreground': sendMethod === 'email' }"
                @click="sendMethod = 'email'"
                title="Enviar por Email"
              >
                <span class="w-4 h-4 mr-2">📧</span>
                Email
              </Button>
            </div>
          </div>

          <!-- Email Send Method Selection (only show when email is selected) -->
          <div v-if="sendMethod === 'email'" class="space-y-2">
            <div class="flex items-center justify-between">
              <Label class="text-sm font-medium">Método de Envío de Email</Label>
              <div v-if="!emailServerConfigStatus.configured" class="flex items-center gap-1 text-xs text-yellow-600">
                <svg class="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                  <path fill-rule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clip-rule="evenodd" />
                </svg>
                <span>Servidor de correo no configurado</span>
              </div>
              <div v-else class="flex items-center gap-1 text-xs text-green-600">
                <svg class="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                  <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
                </svg>
                <span>Servidor de correo configurado</span>
              </div>
            </div>
            <div class="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                :class="{ 'bg-primary text-primary-foreground': emailSendMethod === 'user' }"
                @click="emailSendMethod = 'user'"
                title="Abrir cliente de correo del usuario"
                :disabled="!emailServerConfigStatus.configured"
              >
                <span class="w-4 h-4 mr-2">📧</span>
                Mi correo
              </Button>
              <Button
                variant="outline"
                size="sm"
                :class="{ 'bg-primary text-primary-foreground': emailSendMethod === 'backend' }"
                @click="emailSendMethod = 'backend'"
                title="Enviar automáticamente desde el sistema"
                :disabled="!emailServerConfigStatus.configured"
              >
                <span class="w-4 h-4 mr-2">🖥️</span>
                Enviar automático
              </Button>
            </div>
            <p v-if="emailSendMethod === 'user'" class="text-xs text-muted-foreground">
              Abre tu programa de correo (Gmail, Outlook, etc.) y envía el mensaje tú mismo.
            </p>
            <p v-else-if="emailSendMethod === 'backend'" class="text-xs text-muted-foreground">
              El sistema enviará el correo automáticamente sin que tengas que hacer nada.
            </p>
          </div>

          <!-- Contact Selection -->
          <div class="space-y-2">
            <Label class="text-sm font-medium">
              {{ sendMethod === 'whatsapp' ? 'Número de Teléfono' : 'Correo Electrónico' }}
            </Label>
            <Select v-model="selectedContact">
              <SelectTrigger>
                <SelectValue :placeholder="sendMethod === 'whatsapp' ? 'Selecciona un número de teléfono' : 'Selecciona un correo electrónico'" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="option in contactOptions" :key="option.value" :value="option.value">
                  <div class="flex flex-col">
                    <span class="font-medium">{{ option.label }}</span>
                    <span class="text-xs text-muted-foreground">{{ option.description }}</span>
                  </div>
                </SelectItem>
                <SelectItem v-if="contactOptions.length === 0" disabled value="no-contacts">
                  No hay {{ sendMethod === 'whatsapp' ? 'números de teléfono' : 'correos electrónicos' }} disponibles
                </SelectItem>
              </SelectContent>
            </Select>
            <p v-if="contactWarning" class="text-xs text-yellow-600 flex items-center gap-1">
              <span aria-hidden="true">⚠</span>{{ contactWarning }}
            </p>
          </div>

          <!-- Template Selection -->
          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <Label class="text-sm font-medium">Plantilla de Mensaje</Label>
              <div class="flex items-center gap-2">
                <input
                  v-model="templateSearch"
                  type="text"
                  placeholder="Buscar plantilla..."
                  class="px-2 py-1 text-xs border rounded focus:outline-none focus:ring-1 focus:ring-primary"
                  @input="filterTemplates"
                />
                <Select v-model="templateTypeFilter" @update:model-value="filterTemplates">
                  <SelectTrigger class="w-32 h-8">
                    <SelectValue placeholder="Tipo" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    <SelectItem value="walker">Caminantes</SelectItem>
                    <SelectItem value="server">Servidores</SelectItem>
                    <SelectItem value="participant">Caminantes y servidores</SelectItem>
                    <SelectItem value="table_leader">Líderes/colíderes</SelectItem>
                    <SelectItem value="responsible">Responsables</SelectItem>
                    <SelectItem value="family">Familiares</SelectItem>
                    <SelectItem value="general">General</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Select v-model="selectedTemplate" :disabled="templatesLoading">
              <SelectTrigger>
                <SelectValue :placeholder="templatesLoading ? 'Cargando plantillas...' : (relevantTemplates.length ? 'Selecciona una plantilla (opcional)' : 'Sin plantilla — escribe abajo')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="template in relevantTemplates" :key="template.id" :value="template.id">
                  {{ template.name }}
                </SelectItem>
                <SelectItem v-if="templatesLoading" disabled value="loading">
                  Cargando plantillas...
                </SelectItem>
                <SelectItem v-else-if="!relevantTemplates.length" disabled value="no-templates">
                  No hay plantillas disponibles
                </SelectItem>
              </SelectContent>
            </Select>
            <p
              v-if="!templatesLoading && !relevantTemplates.length"
              class="text-xs text-muted-foreground"
            >
              No hay plantillas
              <template v-if="props.context === 'community'"> para esta comunidad</template>.
              Puedes escribir un mensaje directo abajo<template v-if="props.context === 'community' && props.communityId">, o
                <router-link
                  :to="`/app/communities/${props.communityId}/templates`"
                  class="underline text-primary"
                >importar plantillas</router-link></template>.
            </p>
          </div>

          <!-- Message Editing -->
          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <Label class="text-sm font-medium">Editar Mensaje</Label>
                <Badge variant="outline" class="text-xs">
                  {{ sendMethod === 'whatsapp' ? 'Formato WhatsApp' : 'Formato Email' }}
                </Badge>
                <div v-if="isAutoSaving" class="flex items-center gap-1 text-xs text-muted-foreground">
                  <div class="w-2 h-2 bg-blue-500 rounded-full animate-pulse"></div>
                  <span>Guardando...</span>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                @click="copyToClipboard"
                class="text-xs"
              >
                {{ sendMethod === 'email' && activeTab === 'preview' ? 'Copiar HTML' : 'Copiar' }}
              </Button>
            </div>

            <!-- Banner: borrador restaurado con opción de descartar -->
            <div
              v-if="draftRestored"
              class="rounded-md border border-blue-300 bg-blue-50 text-blue-900 p-3 text-sm flex items-start gap-2"
            >
              <span class="text-base leading-none" aria-hidden="true">📝</span>
              <div class="flex-1">
                <div class="font-medium">Se restauró un borrador previo</div>
                <div class="mt-1 text-xs text-blue-700">
                  Si lo guardaste cuando el sistema aún no resolvía variables como
                  <code class="font-mono">{community.meetingDate}</code>, puedes descartarlo
                  para regenerar el mensaje con los datos actuales.
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                @click="discardDraftAndRegenerate"
                class="shrink-0"
              >
                Descartar y regenerar
              </Button>
            </div>

            <!-- Warning: variables without data -->
            <div
              v-if="emptyVariables.length > 0"
              class="rounded-md border border-amber-300 bg-amber-50 text-amber-900 p-3 text-sm"
            >
              <div class="flex items-start gap-2">
                <span class="text-base leading-none" aria-hidden="true">⚠️</span>
                <div class="flex-1">
                  <div class="font-medium">
                    Este mensaje contiene variables sin datos que aparecerán vacías al enviarse:
                  </div>
                  <div class="mt-1 flex flex-wrap gap-1">
                    <code
                      v-for="v in emptyVariables"
                      :key="v"
                      class="rounded bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-xs font-mono"
                    >{{ '{' + v + '}' }}</code>
                  </div>
                  <div class="mt-1 text-xs text-amber-700">
                    Revisa los datos del caminante o del retiro antes de enviar si quieres completarlas.
                  </div>
                </div>
              </div>
            </div>

            <!-- Tabs for Edit and Preview -->
            <Tabs v-model="activeTab" class="w-full">
              <TabsList class="grid w-full grid-cols-2">
                <TabsTrigger value="edit">Editar</TabsTrigger>
                <TabsTrigger value="preview" v-if="sendMethod === 'email'">Vista Previa</TabsTrigger>
              </TabsList>

              <TabsContent value="edit" class="space-y-2">
                <div class="relative">
                  <Textarea
                    v-model="editedMessage"
                    :rows="8"
                    class="text-sm min-h-[260px]"
                    :class="{ 'border-red-500': showValidationErrors && validateMessage().length > 0 }"
                    :placeholder="sendMethod === 'whatsapp' ? 'Edita el mensaje para WhatsApp aquí...' : 'Edita el mensaje para Email aquí...'"
                    @input="handleUserEdit"
                  />
                  <div v-if="showValidationErrors" class="mt-1">
                    <div v-for="error in validateMessage()" :key="error" class="text-xs text-red-600">
                      • {{ error }}
                    </div>
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="preview" v-if="sendMethod === 'email'" class="space-y-2">
                <div class="w-full rounded-md border border-input bg-muted/50 px-3 py-2 text-sm overflow-y-auto min-h-[300px] max-h-[500px]">
                  <div v-if="emailPreviewHtml" class="email-preview-content" v-html="emailPreviewHtml">
                  </div>
                  <div v-else class="text-muted-foreground italic text-center py-8">
                    Selecciona una plantilla para generar la vista previa del email
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </div>

        <!-- History Sidebar -->
        <div v-if="showHistory" class="w-full md:w-80 border-t md:border-t-0 md:border-l pt-4 md:pt-0 md:pl-6">
          <ParticipantMessageHistory
            v-if="canShowHistory && props.context === 'retreat'"
            :participant-id="recipientId"
            :retreat-id="contextId"
            :visible="showHistory"
            :auto-load="true"
            :phone="historyPhone"
            :country="historyCountry"
            @message-click="handleMessageClick"
            @copy-message="handleCopyMessage"
            @loading-changed="handleHistoryLoadingChanged"
            @count-changed="handleHistoryCountChanged"
          />
          <CommunityMessageHistory
            v-if="canShowHistory && props.context === 'community'"
            :member-id="recipientId"
            :community-id="contextId"
            :visible="showHistory"
            :auto-load="true"
            :phone="historyPhone"
            :country="historyCountry"
            @message-click="handleMessageClick"
            @copy-message="handleCopyMessage"
            @loading-changed="handleHistoryLoadingChanged"
            @count-changed="handleHistoryCountChanged"
          />
        </div>

        <!-- Hidden component to load count even when history is not visible -->
        <ParticipantMessageHistory
          v-if="canShowHistory && props.context === 'retreat' && !showHistory"
          :participant-id="recipientId"
          :retreat-id="contextId"
          :visible="false"
          :auto-load="true"
          :phone="historyPhone"
          :country="historyCountry"
          @count-changed="handleHistoryCountChanged"
          style="display: none;"
        />
        <CommunityMessageHistory
          v-if="canShowHistory && props.context === 'community' && !showHistory"
          :member-id="recipientId"
          :community-id="contextId"
          :visible="false"
          :auto-load="true"
          :phone="historyPhone"
          :country="historyCountry"
          @count-changed="handleHistoryCountChanged"
          style="display: none;"
        />
      </div>

      <DialogFooter>
        <Button variant="outline" @click="closeDialog" title="Cerrar diálogo (Esc)">
          Cancelar
        </Button>
        <Button
          @click="sendMessage"
          :disabled="!selectedContact || !editedMessage.trim() || isSending"
          title="Enviar mensaje (Ctrl+S o Ctrl+Enter)"
        >
          <span v-if="isSending" class="w-4 h-4 mr-2 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
          <span v-else-if="sendMethod === 'whatsapp'">📱</span>
          <span v-else>📧</span>
          {{ isSending ? 'Enviando...' : 'Enviar Mensaje' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <!-- View Full Message Dialog -->
  <Dialog :open="!!viewingMessage" @update:open="(v: boolean) => { if (!v) viewingMessage = null; }">
    <DialogContent class="max-w-2xl max-h-[85vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <span>{{ viewingMessage?.messageType === 'whatsapp' ? '📱' : '📧' }}</span>
          <span>{{ viewingMessage?.messageType === 'whatsapp' ? 'WhatsApp' : 'Email' }}</span>
          <Badge v-if="isInboundMessage" variant="outline" class="ml-2">Recibido</Badge>
          <Badge v-if="viewingMessage?.templateName" variant="secondary" class="ml-2">
            {{ viewingMessage.templateName }}
          </Badge>
        </DialogTitle>
        <DialogDescription>
          {{ isInboundMessage ? 'Detalle completo del mensaje recibido' : 'Detalle completo del mensaje enviado' }}
        </DialogDescription>
      </DialogHeader>
      <div v-if="viewingMessage" class="space-y-4">
        <div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <span class="font-medium text-muted-foreground">{{ isInboundMessage ? 'Recibido:' : 'Enviado:' }}</span>
          <span>{{ formatFullDate(viewingMessage.sentAt) }}</span>
          <span class="font-medium text-muted-foreground">{{ isInboundMessage ? 'Remitente:' : 'Destinatario:' }}</span>
          <span>{{ isInboundMessage ? inboundSenderLabel : viewingMessage.recipientContact }}</span>
          <template v-if="viewingMessage.sender?.email">
            <span class="font-medium text-muted-foreground">Enviado por:</span>
            <span>{{ viewingMessage.sender.email }}</span>
          </template>
          <template v-if="viewingMessage.subject">
            <span class="font-medium text-muted-foreground">Asunto:</span>
            <span>{{ viewingMessage.subject }}</span>
          </template>
        </div>
        <div class="space-y-2">
          <Label class="text-sm font-medium">Contenido</Label>
          <div
            v-if="viewingMessage.messageType === 'email'"
            class="border rounded-lg p-4 bg-muted/30 max-h-96 overflow-y-auto prose prose-sm max-w-none"
            v-html="sanitizeEmailHtml(viewingMessage.messageContent)"
          ></div>
          <div
            v-else
            class="border rounded-lg p-4 bg-muted/30 max-h-96 overflow-y-auto text-sm whitespace-pre-wrap"
          >{{ viewingMessage.messageContent }}</div>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="handleCopyMessage(viewingMessage!)" :disabled="!viewingMessage">
          Copiar
        </Button>
        <Button @click="viewingMessage = null">Cerrar</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue';
import { storeToRefs } from 'pinia';
import { useRetreatStore } from '@/stores/retreatStore';
import { useParticipantStore } from '@/stores/participantStore';
import { useCommunityStore } from '@/stores/communityStore';
import { useMessageTemplateStore } from '@/stores/messageTemplateStore';
import { useCommunityMessageTemplateStore } from '@/stores/communityMessageTemplateStore';
import { useResponsabilityStore } from '@/stores/responsabilityStore';
import { useAuthPermissions } from '@/composables/useAuthPermissions';
import { useToast } from '@repo/ui';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@repo/ui';
import { Button } from '@repo/ui';
import { Label } from '@repo/ui';
import { Textarea } from '@repo/ui';
import { Badge } from '@repo/ui';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from '@repo/ui';
import { convertHtmlToWhatsApp, convertHtmlToEmail, replaceAllVariables, findEmptyVariables, ParticipantData, RetreatData, CommunityData, TableData, SpouseData, AssignmentsData } from '@/utils/message';
import { buildServerRegistrationLink, resolveMemberProfile } from '@repo/utils';
import { sanitizeEmailHtml } from '@/utils/sanitize';
import { buildWhatsAppSendLink, sanitizePhoneForWhatsapp } from '@/utils/phone';
import { useParticipantCommunicationStore, type ParticipantCommunication } from '@/stores/participantCommunicationStore';
import { useCommunityCommunicationStore, type CommunityCommunication } from '@/stores/communityCommunicationStore';
import {
	getSmtpConfig,
	sendEmailViaBackend,
	sendCommunityEmailViaBackend,
	getAttendanceLink,
	getParticipantNextMeeting,
	getParticipantShirtOrder,
	santisimoApi,
} from '@/services/api';
import ParticipantMessageHistory from './ParticipantMessageHistory.vue';
import CommunityMessageHistory from './CommunityMessageHistory.vue';
import type { Participant, CommunityMember } from '@repo/types';
import { getMessageTemplateAudience } from '@repo/types';
import { effectiveDefaultTemplate } from '@/utils/templateDefault';

// Constants
const DRAFT_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2000;
const SEND_METHOD_PREF_KEY = 'emaus.messageDialog.sendMethod';
const EMAIL_SEND_METHOD_PREF_KEY = 'emaus.messageDialog.emailSendMethod';
const TEMPLATE_PREF_KEY_PREFIX = 'emaus.messageDialog.lastTemplate';

interface Props {
	open: boolean;
	context: 'retreat' | 'community';
	participant?: Participant | CommunityMember | null;
	retreatId?: string;
	communityId?: string;
	/** Datos de mesa para resolver variables {table.*} (flujo briefing de mesa). */
	tableData?: TableData | null;
	/** Tareas del servidor para resolver variables {assignments.*} (flujo briefing de tareas). */
	assignmentsData?: AssignmentsData | null;
	/** Si se setea, preselecciona la plantilla de ese tipo al abrir (sobre la preferencia guardada). */
	forceTemplateType?: string | null;
}

interface Emits {
	(e: 'update:open', value: boolean): void;
}

const props = withDefaults(defineProps<Props>(), {
	participant: null,
	retreatId: '',
	communityId: '',
	tableData: null,
	assignmentsData: null,
	forceTemplateType: null,
});

const emit = defineEmits<Emits>();

const { toast } = useToast();
const retreatStore = useRetreatStore();
const participantStore = useParticipantStore();
const communityStore = useCommunityStore();
const messageTemplateStore = useMessageTemplateStore();
const communityMessageTemplateStore = useCommunityMessageTemplateStore();
const responsabilityStore = useResponsabilityStore();
const { can } = useAuthPermissions();
const participantCommunicationStore = useParticipantCommunicationStore();
const communityCommunicationStore = useCommunityCommunicationStore();

const { selectedRetreat } = storeToRefs(retreatStore);
const { currentCommunity } = storeToRefs(communityStore);
const { templates: allMessageTemplates, loading: templatesLoading } = storeToRefs(
	props.context === 'community' ? communityMessageTemplateStore : messageTemplateStore
);

// Reactive state
const isOpen = computed({
	get: () => props.open,
	set: (value) => emit('update:open', value)
});

const sendMethod = ref<'whatsapp' | 'email'>('whatsapp');
const emailSendMethod = ref<'user' | 'backend'>('user');
const emailServerConfigStatus = ref({ configured: false, host: null, user: null });
const selectedContact = ref<string | undefined>(undefined);
const selectedTemplate = ref('');
const messagePreview = ref('');
const editedMessage = ref('');
const emailPreviewHtml = ref('');
const activeTab = ref('edit');
const showHistory = ref(false);
const templateSearch = ref('');
const templateTypeFilter = ref('all');
const filteredTemplates = ref<any[]>([]);
const isSending = ref(false);
const isAutoSaving = ref(false);
const showValidationErrors = ref(false);
const historyComponentLoading = ref(false);
const historyMessageCount = ref(0);
const isUserEditing = ref(false);
const emptyVariables = ref<string[]>([]);
// Banner que avisa al usuario cuando se restauró un borrador previo de
// localStorage. Útil cuando el draft fue guardado con código viejo que no
// resolvía variables como {community.meetingDate} — el user puede
// descartar y regenerar el mensaje con la lógica actual.
const draftRestored = ref(false);
const pendingTemplateId = ref<string | null>(null);
const hasSavedSendMethodPref = ref(false);
// Cache the next community meeting for the current recipient. Usado para
// resolver `{retreat.next_meeting_date}` y `{community.meetingTitle/Date/
// attendanceLink}` cuando el contexto es community. Null = not loaded yet.
const nextMeetingFormatted = ref<string | null>(null);
const nextMeetingTitle = ref<string | null>(null);
const nextMeetingId = ref<string | null>(null);
// Round 5, B2: the sheet's link carries a token only the API issues, so it is
// fetched with the meeting instead of being built here.
const attendanceLink = ref('');
// Resumen del pedido de prendas (servidores/angelitos), para resolver
// {participant.shirtOrderSummary}/{participant.shirtCharge}. Solo aplica en
// contexto retreat (las prendas son por retiro). Null = not loaded yet.
const shirtOrderSummary = ref<string | null>(null);
const shirtCharge = ref<number | null>(null);
// Enlace personal de guardias del Santísimo ({participant.santisimoGuardiaLink}):
// el navegador no puede cifrar el token, así que se fetchea el mapa del retiro
// y se toma la entrada de este participante. Null = not loaded yet.
const santisimoGuardiaLink = ref<string | null>(null);

// Computed properties
const contextId = computed(() => props.context === 'retreat' ? props.retreatId : props.communityId);
const recipientId = computed(() => {
	if (!props.participant) return '';
	// For community members, use the member ID
	if (props.context === 'community') {
		return (props.participant as CommunityMember).id;
	}
	// For retreat participants, use participant ID
	return (props.participant as Participant).id;
});

const canShowHistory = computed(() => !!recipientId.value && !!contextId.value);

const displayName = computed(() => {
	if (!props.participant) return '';
	const p = props.participant as any;

	// Datos base del participante (con overlay community si aplica), igual que
	// contactOptions. Sirve para resolver el nombre del destinatario cuando el
	// contacto seleccionado es un contacto de emergencia o el invitador.
	let pd: any = 'participant' in p && p.participant ? p.participant : p;
	if (props.context === 'community' && 'participant' in p) {
		const overlay = resolveMemberProfile(p);
		pd = {
			...pd,
			firstName: overlay.firstName || pd.firstName,
			lastName: overlay.lastName || pd.lastName,
		};
	}

	// El nombre mostrado refleja a quién se le envía: si el contacto elegido es
	// de un contacto de emergencia / invitador, mostramos a esa persona.
	const key = selectedContactKey.value;
	if (key?.startsWith('emergencyContact1')) {
		return `${pd.emergencyContact1Name || 'Contacto de emergencia 1'} (Contacto de emergencia)`;
	}
	if (key?.startsWith('emergencyContact2')) {
		return `${pd.emergencyContact2Name || 'Contacto de emergencia 2'} (Contacto de emergencia)`;
	}
	if (key?.startsWith('inviter')) {
		return `${pd.invitedBy || 'Invitador'} (Invitador)`;
	}

	// Contacto propio del participante (o sin contacto seleccionado).
	if ('participant' in p && p.participant) {
		// CommunityMember con relación — overlay per-community > nombre global.
		return resolveMemberProfile(p).fullName;
	}
	if ('firstName' in p) {
		return `${p.firstName} ${p.lastName}`;
	}
	return '';
});

// Contact options computed property
const contactOptions = computed(() => {
	if (!props.participant) return [];

	const p = props.participant;
	const options = [];
	const usedValues = new Set();

	// Get contact data from participant relation if available.
	// Cuando `context === 'community'`, aplicar overlay per-community: si el
	// coordinador editó `cellPhone`/`email` del miembro en `community_member`,
	// esos valores ganan sobre los del Participant global. Sin esto, después de
	// corregir un número erróneo el dropdown seguiría mostrando el viejo.
	let participantData: any = 'participant' in p && p.participant ? p.participant : p;
	if (props.context === 'community' && 'participant' in p) {
		const overlay = resolveMemberProfile(p as any);
		participantData = {
			...participantData,
			cellPhone: overlay.cellPhone || participantData.cellPhone,
			email: overlay.email || participantData.email,
		};
	}

	if (sendMethod.value === 'whatsapp') {
		// Phone options
		const phoneFields = [
			{ key: 'cellPhone', label: 'Teléfono Móvil', desc: 'Teléfono móvil principal' },
			{ key: 'homePhone', label: 'Teléfono Casa', desc: 'Teléfono de casa' },
			{ key: 'workPhone', label: 'Teléfono Trabajo', desc: 'Teléfono del trabajo' },
			{ key: 'emergencyContact1CellPhone', label: 'Contacto Emergencia 1', desc: `Teléfono de ${participantData.emergencyContact1Name || 'Contacto de emergencia 1'}` },
			{ key: 'emergencyContact1HomePhone', label: 'Contacto Emergencia 1 (Casa)', desc: `Teléfono de casa de ${participantData.emergencyContact1Name || 'Contacto de emergencia 1'}` },
			{ key: 'emergencyContact1WorkPhone', label: 'Contacto Emergencia 1 (Trabajo)', desc: `Teléfono de trabajo de ${participantData.emergencyContact1Name || 'Contacto de emergencia 1'}` },
			{ key: 'emergencyContact2CellPhone', label: 'Contacto Emergencia 2', desc: `Teléfono de ${participantData.emergencyContact2Name || 'Contacto de emergencia 2'}` },
			{ key: 'emergencyContact2HomePhone', label: 'Contacto Emergencia 2 (Casa)', desc: `Teléfono de casa de ${participantData.emergencyContact2Name || 'Contacto de emergencia 2'}` },
			{ key: 'emergencyContact2WorkPhone', label: 'Contacto Emergencia 2 (Trabajo)', desc: `Teléfono de trabajo de ${participantData.emergencyContact2Name || 'Contacto de emergencia 2'}` },
			{ key: 'inviterCellPhone', label: 'Teléfono Invitador', desc: `Teléfono de quien invitó: ${participantData.invitedBy || 'Invitador'}` },
			{ key: 'inviterHomePhone', label: 'Teléfono Invitador (Casa)', desc: `Teléfono de casa de quien invitó: ${participantData.invitedBy || 'Invitador'}` },
			{ key: 'inviterWorkPhone', label: 'Teléfono Invitador (Trabajo)', desc: `Teléfono de trabajo de quien invitó: ${participantData.invitedBy || 'Invitador'}` },
		];

		for (const field of phoneFields) {
			const value = (participantData as any)[field.key];
			if (value && !usedValues.has(value)) {
				options.push({ value, key: field.key, label: field.label, description: field.desc });
				usedValues.add(value);
			}
		}
	} else {
		// Email options
		const emailFields = [
			{ key: 'email', label: 'Correo Principal', desc: 'Correo electrónico principal' },
			{ key: 'workEmail', label: 'Correo Trabajo', desc: 'Correo electrónico del trabajo' },
			{ key: 'emergencyContact1Email', label: 'Correo Contacto Emergencia 1', desc: `Correo de ${participantData.emergencyContact1Name || 'Contacto de emergencia 1'}` },
			{ key: 'emergencyContact2Email', label: 'Correo Contacto Emergencia 2', desc: `Correo de ${participantData.emergencyContact2Name || 'Contacto de emergencia 2'}` },
			{ key: 'inviterEmail', label: 'Correo Invitador', desc: `Correo de quien invitó: ${participantData.invitedBy || 'Invitador'}` },
		];

		for (const field of emailFields) {
			const value = (participantData as any)[field.key];
			if (value && !usedValues.has(value)) {
				options.push({ value, key: field.key, label: field.label, description: field.desc });
				usedValues.add(value);
			}
		}
	}

	return options;
});

// Returns the original field key (e.g. 'cellPhone', 'emergencyContact1CellPhone')
// for the contact currently selected in the form. Used to resolve generic
// {participant.emergencyContact*} variables to EC1 or EC2.
const selectedContactKey = computed<string | undefined>(() => {
	if (!selectedContact.value) return undefined;
	const match = contactOptions.value.find((o: any) => o.value === selectedContact.value);
	return match?.key;
});

// Aviso inline cuando el contacto seleccionado parece inválido (antes de enviar).
// En la DB hay teléfonos rotos reales (dígitos de menos/de más); avisamos para
// evitar links de WhatsApp muertos. No bloquea: la validación dura sigue en sendMessage.
const contactWarning = computed<string>(() => {
	const v = selectedContact.value;
	if (!v) return '';
	if (sendMethod.value === 'email') {
		return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'Este correo no parece válido.';
	}
	const digits = sanitizePhoneForWhatsapp(v);
	if (digits.length < 10) return `Este número parece incompleto (${digits.length} dígitos).`;
	if (digits.length > 15) return 'Este número tiene demasiados dígitos.';
	return '';
});

// Builds a participant object enriched with the resolved palanquero data,
// looking up the Responsability whose name matches participant.palancasCoordinator.
// Cuando `context === 'community'`, aplica overlay per-community ANTES de
// enriquecer: el `cellPhone`/`email`/`firstName`/`lastName` del `community_member`
// gana sobre el Participant global. Esto asegura que el link de WhatsApp y la
// dirección de email usen el dato corregido por el coordinador, no el viejo
// del Participant.
const enrichedParticipantData = computed(() => {
	if (!props.participant) return null;
	const raw: any = 'participant' in props.participant && props.participant.participant
		? props.participant.participant
		: props.participant;

	// Aplicar overlay si estamos en contexto community.
	let base: any = raw;
	if (props.context === 'community' && 'participant' in props.participant) {
		const overlay = resolveMemberProfile(props.participant as any);
		base = {
			...raw,
			firstName: overlay.firstName || raw.firstName,
			lastName: overlay.lastName || raw.lastName,
			email: overlay.email || raw.email,
			cellPhone: overlay.cellPhone || raw.cellPhone,
		};
	}

	if (!base?.palancasCoordinator) return base;

	const responsibility = (responsabilityStore.responsibilities || []).find(
		(r: any) => r.name === base.palancasCoordinator,
	);
	const palanqueroParticipant = responsibility?.participant;
	if (!palanqueroParticipant) return base;

	return {
		...base,
		palanquero: {
			name: `${palanqueroParticipant.firstName ?? ''} ${palanqueroParticipant.lastName ?? ''}`.trim(),
			email: palanqueroParticipant.email,
			cellPhone: palanqueroParticipant.cellPhone,
		},
	};
});

// Teléfono y país para el botón de WhatsApp del historial. Mismo orden de
// resolución que el motor de secuencias (cellPhone || homePhone || workPhone):
// si la UI ofreciera otro número que el del envío, abriría un chat distinto del
// que recibió el mensaje.
const historyPhone = computed(() => {
	const p = enrichedParticipantData.value as any;
	return p?.cellPhone || p?.homePhone || p?.workPhone || null;
});
const historyCountry = computed(
	() => (enrichedParticipantData.value as any)?.country ?? null,
);

// Plantillas que solo deben usarse vía un flujo dedicado (no en el selector
// manual): TABLE_LEADER_BRIEFING únicamente se envía con el botón "Enviar info a
// líderes" (que pasa el contexto de mesa) y SERVER_ASSIGNMENTS_BRIEFING con el
// botón "Enviar" de la pestaña "Por servidor" de Responsabilidades (que pasa el contexto
// de tareas). Sin ese contexto sus variables {table.*}/{assignments.*}
// quedarían vacías/literales. Se ocultan del dropdown EXCEPTO cuando el
// diálogo se abrió justo para ese tipo (forceTemplateType).
const MANUAL_HIDDEN_TEMPLATE_TYPES = ['TABLE_LEADER_BRIEFING', 'SERVER_ASSIGNMENTS_BRIEFING'];
const isHiddenFromManualSelector = (type: string): boolean =>
	MANUAL_HIDDEN_TEMPLATE_TYPES.includes(type) && props.forceTemplateType !== type;

// Template filtering
const filterTemplates = () => {
	const templates = allMessageTemplates.value || [];
	const search = templateSearch.value.toLowerCase();
	const typeFilter = templateTypeFilter.value;

	filteredTemplates.value = templates.filter(template => {
		if (isHiddenFromManualSelector(template.type)) return false;

		const matchesSearch = !search ||
			template.name.toLowerCase().includes(search) ||
			template.message.toLowerCase().includes(search);

		const a = getMessageTemplateAudience(template.type);
		// 'participant' (ambos) aplica a los filtros Caminantes y Servidores.
		const matchesType =
			typeFilter === 'all' ||
			a === typeFilter ||
			(a === 'participant' && (typeFilter === 'walker' || typeFilter === 'server'));

		return matchesSearch && matchesType;
	});
};

const relevantTemplates = computed(() => {
	if (templateSearch.value || templateTypeFilter.value !== 'all') {
		return filteredTemplates.value;
	}
	return (allMessageTemplates.value || []).filter(
		(t: any) => !isHiddenFromManualSelector(t.type),
	);
});

// Message preview
// TODO (deuda técnica): esta función se llama imperativamente desde ~6 watchers,
// lo que genera una familia de bugs "stale" (ej. {table.*} literal, parchado con
// flush:'post'). Migrar a un `computed`/`watchEffect` declarativo que rastree las
// dependencias automáticamente. Ver docs/features/TODO-messagedialog-declarative-preview.md
const updateMessagePreview = () => {
	// No template selected: keep whatever the user has typed (do not reset).
	if (!selectedTemplate.value || !props.participant) {
		messagePreview.value = '';
		emptyVariables.value = [];
		emailPreviewHtml.value = '';
		return;
	}

	const template = allMessageTemplates.value.find((t: any) => t.id === selectedTemplate.value);
	if (!template) return;

	// Get participant data (enriched with palanquero when available).
	// Cuando el contexto es 'community' y el destinatario tiene overlay
	// per-community (firstName/lastName/email/cellPhone en community_member),
	// el overlay gana sobre el Participant: el placeholder
	// {participant.firstName} debe resolver al overlay si existe.
	const isCommunityCtx = props.context === 'community';
	let participantData = (enrichedParticipantData.value ?? props.participant) as ParticipantData;
	// Inyecta el resumen de prendas (fetched on dialog open) para resolver
	// {participant.shirtOrderSummary}/{participant.shirtCharge}. Solo aplica
	// en contexto retreat — ver loadShirtOrder().
	if (!isCommunityCtx) {
		participantData = {
			...participantData,
			shirtOrderSummary: shirtOrderSummary.value || '',
			shirtCharge: shirtCharge.value ?? undefined,
			santisimoGuardiaLink: santisimoGuardiaLink.value || '',
		};
	}
	if (isCommunityCtx && props.participant && 'participant' in props.participant) {
		const overlay = resolveMemberProfile(props.participant as any);
		participantData = {
			...participantData,
			firstName: overlay.firstName || participantData.firstName,
			lastName: overlay.lastName || participantData.lastName,
			email: overlay.email || participantData.email,
			cellPhone: overlay.cellPhone || participantData.cellPhone,
		};
	}

	// Build context-specific data. For retreat: pass the retreat into the
	// retreat slot and leave community undefined (placeholders stay literal).
	// For community: pass a partial RetreatData mirror (so legacy
	// {retreat.name} keeps resolving) AND a CommunityData payload so the new
	// canonical {community.X} placeholders get filled.
	const baseRetreatData: RetreatData | null = isCommunityCtx
		? {
				parish: currentCommunity.value?.name || '',
				startDate: new Date().toISOString(),
				endDate: new Date().toISOString(),
		  }
		: (selectedRetreat.value as RetreatData);
	// Inject the pre-resolved next community meeting date (fetched on
	// dialog open). Empty string when the participant has no upcoming
	// community meetings — the placeholder still resolves cleanly.
	const retreatData: RetreatData | null = baseRetreatData
		? {
				...baseRetreatData,
				nextMeetingDate: nextMeetingFormatted.value || '',
				serverRegistrationLink: buildServerRegistrationLink(
					window.location.origin,
					selectedRetreat.value,
				),
			}
		: null;
	// Cuando context=community, también poblamos los datos de la próxima
	// reunión (title/date/attendanceLink) para que plantillas como
	// COMMUNITY_MEETING_INVITATION resuelvan los placeholders en vez de
	// dispararlo como "variable vacía".
	const buildAttendanceLink = (): string => attendanceLink.value;
	const communityData: CommunityData | undefined = isCommunityCtx
		? {
				name: currentCommunity.value?.name || '',
				parish: currentCommunity.value?.name || '',
				meetingTitle: nextMeetingTitle.value || '',
				meetingDate: nextMeetingFormatted.value || '',
				attendanceLink: buildAttendanceLink(),
		  }
		: undefined;

	// Detect known variables present in the template whose resolved value is
	// empty, so the user can see them before sending.
	emptyVariables.value = findEmptyVariables(
		template.message,
		participantData,
		retreatData,
		selectedContactKey.value,
		communityData,
		props.tableData ?? undefined,
		props.assignmentsData ?? undefined,
	);

	// Retiros de parejas: datos del cónyuge para {spouse.*}. Solo cuando el
	// destinatario tiene pareja vinculada y su fila está cargada en el store;
	// si no, los placeholders quedan literales (igual que community/table).
	const spouseId = (props.participant as any)?.spouseParticipantId;
	const spouseRaw: any = spouseId
		? (participantStore.participants || []).find((p: any) => p.id === spouseId)
		: undefined;
	const spouseData: SpouseData | undefined = spouseRaw
		? {
				firstName: spouseRaw.firstName,
				lastName: spouseRaw.lastName,
				nickname: spouseRaw.nickname,
				email: spouseRaw.email,
				cellPhone: spouseRaw.cellPhone,
			}
		: undefined;

	let message = replaceAllVariables(
		template.message,
		participantData,
		retreatData,
		selectedContactKey.value,
		communityData,
		props.tableData ?? undefined,
		false,
		spouseData,
		props.assignmentsData ?? undefined,
	);
	messagePreview.value = message;

	// Update editable message based on send method
	isUserEditing.value = false; // Reset edit flag when template changes
	if (sendMethod.value === 'whatsapp') {
		editedMessage.value = convertHtmlToWhatsApp(message);
	} else {
		editedMessage.value = convertHtmlToEmail(message, { format: 'enhanced', skipTemplate: false });
		emailPreviewHtml.value = sanitizeEmailHtml(convertHtmlToEmail(message, {
			format: 'enhanced',
			skipTemplate: false
		}));
	}
};

// Functions
const copyToClipboard = async () => {
	if (!editedMessage.value) return;

	try {
		let contentToCopy = editedMessage.value;
		let description = 'El mensaje ha sido copiado al portapapeles exitosamente.';

		if (sendMethod.value === 'email' && activeTab.value === 'preview' && emailPreviewHtml.value) {
			contentToCopy = emailPreviewHtml.value;
			description = 'El contenido HTML del email ha sido copiado al portapapeles.';
		}

		await navigator.clipboard.writeText(contentToCopy);
		toast({
			title: 'Copiado al portapapeles',
			description: description,
		});
	} catch (err) {
		toast({
			title: 'Error',
			description: 'No se pudo copiar el mensaje al portapapeles.',
			variant: 'destructive',
		});
	}
};

const handleUserEdit = () => {
	isUserEditing.value = true;
};

const autoSaveMessage = () => {
	if (!editedMessage.value || !selectedTemplate.value || isUserEditing.value) return;

	isAutoSaving.value = true;

	const draftKey = `message-draft-${props.context}-${recipientId.value}-${selectedTemplate.value}`;
	const draftData = {
		message: editedMessage.value,
		sendMethod: sendMethod.value,
		emailSendMethod: emailSendMethod.value,
		selectedContact: selectedContact.value,
		timestamp: new Date().toISOString()
	};

	localStorage.setItem(draftKey, JSON.stringify(draftData));

	setTimeout(() => {
		isAutoSaving.value = false;
	}, 1000);
};

const loadDraft = () => {
	if (!recipientId.value || !selectedTemplate.value) return;

	const draftKey = `message-draft-${props.context}-${recipientId.value}-${selectedTemplate.value}`;
	const draftData = localStorage.getItem(draftKey);

	if (draftData) {
		try {
			const draft = JSON.parse(draftData);
			const draftAge = new Date().getTime() - new Date(draft.timestamp).getTime();
			if (draftAge < DRAFT_EXPIRY_MS) {
				isUserEditing.value = true; // Don't overwrite user's restored draft
				editedMessage.value = typeof draft.message === 'string' ? draft.message : '';
				// SECURITY: validar enums antes de asignar — un attacker con acceso
				// a localStorage del navegador podría tamperar el draft con valores
				// arbitrarios y romper la lógica condicional.
				if (draft.sendMethod === 'whatsapp' || draft.sendMethod === 'email') {
					sendMethod.value = draft.sendMethod;
				}
				if (draft.emailSendMethod === 'user' || draft.emailSendMethod === 'backend') {
					emailSendMethod.value = draft.emailSendMethod;
				}
				if (typeof draft.selectedContact === 'string') {
					// Validar que el contacto restaurado aún sea válido para el
					// participante actual. Si el coordinador corrigió el cellPhone/
					// email después de guardar el draft, el valor viejo NO debe
					// restaurarse — eso causaba que el link de WhatsApp fuera al
					// número viejo aunque el dropdown mostrara el nuevo.
					const validValues = contactOptions.value.map((o: any) => o.value);
					if (validValues.includes(draft.selectedContact)) {
						selectedContact.value = draft.selectedContact;
					}
					// Si NO es válido, dejamos el valor que el watcher inicial puso
					// con el overlay aplicado.
				}

				draftRestored.value = true;
				toast({
					title: 'Borrador recuperado',
					description: 'Se ha restaurado un borrador guardado previamente.',
				});
			}
		} catch (error) {
			// Silently fail on draft load errors
		}
	}
};

/**
 * Descarta el draft guardado en localStorage y regenera el mensaje desde
 * la plantilla con la lógica actual. Útil cuando el draft fue guardado con
 * código viejo que no resolvía algunas variables.
 */
const discardDraftAndRegenerate = () => {
	clearDraft();
	draftRestored.value = false;
	isUserEditing.value = false;
	if (selectedTemplate.value) {
		updateMessagePreview();
	}
	toast({
		title: 'Borrador descartado',
		description: 'El mensaje fue regenerado desde la plantilla actual.',
	});
};

const checkEmailServerConfig = async (retryCount = 0) => {
	try {
		const config = await getSmtpConfig();
		emailServerConfigStatus.value = config;

		if (
			config.configured &&
			sendMethod.value === 'whatsapp' &&
			props.open &&
			!hasSavedSendMethodPref.value
		) {
			sendMethod.value = 'email';
			emailSendMethod.value = 'backend';
			if (props.participant) {
				let participantData: any = 'participant' in props.participant && props.participant.participant
					? props.participant.participant
					: props.participant;
				// Aplicar overlay per-community para que el cambio de email/teléfono
				// en `community_member` gane sobre el Participant global.
				if (props.context === 'community' && 'participant' in props.participant) {
					const overlay = resolveMemberProfile(props.participant as any);
					participantData = {
						...participantData,
						email: overlay.email || participantData.email,
						cellPhone: overlay.cellPhone || participantData.cellPhone,
					};
				}
				selectedContact.value = participantData.email || participantData.cellPhone || undefined;
			}
		}
	} catch (error) {
		emailServerConfigStatus.value = { configured: false, host: null, user: null };

		if (retryCount < MAX_RETRY_ATTEMPTS) {
			setTimeout(() => checkEmailServerConfig(retryCount + 1), RETRY_DELAY_MS);
		}
	}
};

const cleanupDrafts = () => {
	if (recipientId.value && selectedTemplate.value) {
		const draftKey = `message-draft-${props.context}-${recipientId.value}-${selectedTemplate.value}`;
		localStorage.removeItem(draftKey);
	}
};

const clearDraft = () => {
	if (!recipientId.value || !selectedTemplate.value) return;

	const draftKey = `message-draft-${props.context}-${recipientId.value}-${selectedTemplate.value}`;
	localStorage.removeItem(draftKey);
};

const validateMessage = () => {
	const errors: string[] = [];

	if (!selectedContact.value) {
		errors.push('Selecciona un contacto');
	}

	if (!editedMessage.value.trim()) {
		errors.push('El mensaje no puede estar vacío');
	}

	if (sendMethod.value === 'email' && selectedContact.value) {
		const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
		if (!emailRegex.test(selectedContact.value)) {
			errors.push('El correo electrónico no tiene un formato válido');
		}
	}

	if (sendMethod.value === 'whatsapp' && selectedContact.value) {
		const phoneRegex = /^\+?[\d\s\-()]+$/;
		if (!phoneRegex.test(selectedContact.value) || selectedContact.value.length < 8) {
			errors.push('El número de teléfono no tiene un formato válido');
		}
	}

	return errors;
};

const copyRichTextToClipboard = async () => {
	if (!editedMessage.value) {
		throw new Error('No se encontró el contenido del email');
	}

	try {
		const htmlContent = editedMessage.value;
		const blob = new Blob([htmlContent], { type: 'text/html' });
		const clipboardItem = new ClipboardItem({ 'text/html': blob });

		await navigator.clipboard.write([clipboardItem]);

		toast({
			title: 'Email copiado al portapapeles',
			description: 'El contenido del email ha sido copiado en formato HTML.',
		});
	} catch (err) {
		// Fallback to plain text
		try {
			const plainText = editedMessage.value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
			await navigator.clipboard.writeText(plainText);

			toast({
				title: 'Texto copiado al portapapeles',
				description: 'El contenido del email ha sido copiado como texto plano.',
			});
		} catch {
			throw new Error('No se pudo copiar al portapapeles');
		}
	}
};

const saveCommunicationToHistory = async (): Promise<void> => {
	try {
		const template = allMessageTemplates.value.find((t: any) => t.id === selectedTemplate.value);
		if (!props.participant) return;
		const participantData = 'participant' in props.participant && props.participant.participant
			? props.participant.participant
			: props.participant;

		if (props.context === 'community') {
			await communityCommunicationStore.createCommunication({
				communityMemberId: recipientId.value,
				communityId: props.communityId!,
				messageType: sendMethod.value,
				recipientContact: selectedContact.value!,
				messageContent: editedMessage.value,
				templateId: selectedTemplate.value || undefined,
				templateName: template?.name,
				subject: sendMethod.value === 'email' ? `Mensaje para ${displayName.value}` : undefined
			});
		} else {
			await participantCommunicationStore.createCommunication({
				participantId: (participantData as any).id || recipientId.value,
				retreatId: props.retreatId!,
				messageType: sendMethod.value,
				recipientContact: selectedContact.value!,
				recipientContactKey: selectedContactKey.value,
				recipientName: displayName.value,
				audience: template ? getMessageTemplateAudience(template.type) : undefined,
				messageContent: editedMessage.value,
				templateId: selectedTemplate.value || undefined,
				templateName: template?.name,
				subject: sendMethod.value === 'email' ? `Mensaje para ${displayName.value}` : undefined
			});
		}
	} catch (historyError: any) {
		// Don't block sending if history save fails. Surface el error real para
		// diagnosticar en producción: en dev viene `details` con el mensaje SQL;
		// en prod cae al texto genérico.
		console.error('[saveCommunicationToHistory] failed:', historyError);
		const backendMsg =
			historyError?.response?.data?.details ||
			historyError?.response?.data?.error ||
			historyError?.message;
		toast({
			title: 'Advertencia',
			description: backendMsg
				? `El mensaje se envió pero no se pudo guardar en el historial: ${backendMsg}`
				: 'El mensaje se envió pero no se pudo guardar en el historial.',
			variant: 'warning',
		});
	}
};

const sendMessage = async () => {
	if (!selectedContact.value || !editedMessage.value.trim() || !props.participant) return;

	const validationErrors = validateMessage();
	if (validationErrors.length > 0) {
		showValidationErrors.value = true;
		toast({
			title: 'Error de validación',
			description: validationErrors.join('. '),
			variant: 'destructive',
		});
		return;
	}

	isSending.value = true;
	clearDraft();

	try {
		if (sendMethod.value === 'whatsapp') {
			const messageToSend = convertHtmlToWhatsApp(editedMessage.value);
			await navigator.clipboard.writeText(messageToSend);

			toast({
				title: 'Mensaje copiado al portapapeles',
				description: 'El mensaje ha sido convertido y copiado. Pégalo en WhatsApp.',
			});

			// WhatsApp exige SOLO dígitos y con lada en el query `phone=`: se
			// resuelve con el país de la ficha (los contactos de emergencia y el
			// invitador comparten el país del participante). Sin lada, el número
			// nacional de 10 dígitos abre un chat en Brasil.
			const whatsappUrl = buildWhatsAppSendLink(
				selectedContact.value,
				messageToSend,
				historyCountry.value,
			);
			if (!whatsappUrl) return; // defensivo: la validación ya exigió dígitos

			const tryOpenUrl = (url: string, fallback?: () => void) => {
				try {
					// Sin features de tamaño: en móvil `width/height` hace que algunos
					// navegadores ignoren o abran mal el deep link de WhatsApp.
					const newWindow = window.open(url, '_blank');
					if (!newWindow) {
						fallback?.();
					}
				} catch {
					fallback?.();
				}
			};

			tryOpenUrl(whatsappUrl, () => {
				navigator.clipboard.writeText(messageToSend).then(() => {
					toast({
						title: 'Mensaje copiado al portapapeles',
						description: 'Por favor, abre WhatsApp manualmente y pega el mensaje.',
					});
				});
			});

			// Save to history
			await saveCommunicationToHistory();
		} else {
			// Email sending
			const participantData = 'participant' in props.participant && props.participant.participant
				? props.participant.participant
				: props.participant;

			const emailHtml = convertHtmlToEmail(editedMessage.value, participantData);
			const subject = `Mensaje para ${displayName.value}`;
			const textContent = editedMessage.value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

			if (emailSendMethod.value === 'user') {
				const emailContent = {
					to: selectedContact.value,
					subject: subject,
					html: emailHtml,
					text: textContent
				};

				localStorage.setItem('emaus_email_to_send', JSON.stringify(emailContent));
				await copyRichTextToClipboard();

				const emailUrl = `mailto:${encodeURIComponent(selectedContact.value)}?subject=${encodeURIComponent(subject)}`;
				window.open(emailUrl, '_blank');

				// Save to history
				await saveCommunicationToHistory();
			} else {
				// Backend sending
				if (!contextId.value) {
					toast({
						title: 'Error',
						description: `No se ha seleccionado un ${props.context === 'retreat' ? 'retiro' : 'comunidad'}.`,
						variant: 'destructive',
					});
					return;
				}

				if (props.context === 'community') {
					await sendCommunityEmailViaBackend({
						to: selectedContact.value,
						subject: subject,
						html: emailHtml,
						text: textContent,
						communityMemberId: recipientId.value,
						communityId: props.communityId!,
						templateId: selectedTemplate.value || undefined,
						templateName: allMessageTemplates.value.find((t: any) => t.id === selectedTemplate.value)?.name
					});
				} else {
					await sendEmailViaBackend({
						to: selectedContact.value,
						subject: subject,
						html: emailHtml,
						text: textContent,
						participantId: (participantData as any).id,
						retreatId: props.retreatId!,
						templateId: selectedTemplate.value || undefined,
						templateName: allMessageTemplates.value.find((t: any) => t.id === selectedTemplate.value)?.name
					});
				}

				toast({
					title: 'Email enviado exitosamente',
					description: 'El correo electrónico ha sido enviado automáticamente desde el sistema.',
				});
				// Backend saves history automatically
			}
		}

		closeDialog();
	} catch (error) {
		toast({
			title: 'Error',
			description: 'No se pudo enviar el mensaje. Por favor intenta de nuevo.',
			variant: 'destructive',
		});
	} finally {
		isSending.value = false;
		showValidationErrors.value = false;
	}
};


const closeDialog = () => {
	isOpen.value = false;
};

const toggleHistory = () => {
	showHistory.value = !showHistory.value;
};

const viewingMessage = ref<ParticipantCommunication | CommunityCommunication | null>(null);

const handleMessageClick = (message: ParticipantCommunication | CommunityCommunication) => {
	viewingMessage.value = message;
};

// Incoming WhatsApp messages (inbox v1.2): the detail uses its own labels.
const isInboundMessage = computed(
	() => (viewingMessage.value as ParticipantCommunication | null)?.direction === 'inbound',
);

/** v1.4: "Mamá — María (contacto de emergencia) · +52…" when a contact wrote it. */
const inboundSenderLabel = computed(() => {
	const message = viewingMessage.value as ParticipantCommunication | null;
	if (!message) return '';
	const phone = `+${message.recipientContact}`;
	if (message.senderKind !== 'emergency_contact') return phone;
	const contact =
		[message.contactRelation, message.contactName].filter(Boolean).join(' — ') ||
		'Contacto de emergencia';
	return `${contact} (contacto de emergencia) · ${phone}`;
});

const formatFullDate = (iso: string) => {
	const d = new Date(iso);
	return d.toLocaleString('es-ES', {
		weekday: 'long',
		day: '2-digit',
		month: 'long',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
	});
};

const handleCopyMessage = async (message: ParticipantCommunication | CommunityCommunication) => {
	try {
		await navigator.clipboard.writeText(message.messageContent);
		toast({
			title: 'Mensaje copiado',
			description: 'El contenido del mensaje ha sido copiado al portapapeles.',
		});
	} catch {
		toast({
			title: 'Error',
			description: 'No se pudo copiar el mensaje.',
			variant: 'destructive',
		});
	}
};

const handleHistoryLoadingChanged = (loading: boolean) => {
	historyComponentLoading.value = loading;
};

const handleHistoryCountChanged = (count: number) => {
	historyMessageCount.value = count;
};

const loadMessageCount = async () => {
	if (recipientId.value && contextId.value) {
		try {
			if (props.context === 'community') {
				await communityCommunicationStore.fetchMemberCommunications(
					recipientId.value,
					{ communityId: contextId.value, limit: 1 }
				);
				historyMessageCount.value = communityCommunicationStore.total;
			} else {
				await participantCommunicationStore.fetchParticipantCommunications(
					recipientId.value,
					{ retreatId: contextId.value, limit: 1 }
				);
				historyMessageCount.value = participantCommunicationStore.total;
			}
		} catch {
			// Silently fail
		}
	}
};

// Persisted preferences (send method + last template per context)
const getTemplatePrefKey = () => {
	if (!contextId.value) return null;
	return `${TEMPLATE_PREF_KEY_PREFIX}.${props.context}.${contextId.value}`;
};

const loadDialogPrefs = (): {
	sendMethod?: 'whatsapp' | 'email';
	emailSendMethod?: 'user' | 'backend';
	templateId?: string;
} => {
	const prefs: { sendMethod?: 'whatsapp' | 'email'; emailSendMethod?: 'user' | 'backend'; templateId?: string } = {};
	try {
		const sm = localStorage.getItem(SEND_METHOD_PREF_KEY);
		if (sm === 'whatsapp' || sm === 'email') prefs.sendMethod = sm;
		const esm = localStorage.getItem(EMAIL_SEND_METHOD_PREF_KEY);
		if (esm === 'user' || esm === 'backend') prefs.emailSendMethod = esm;
		const tplKey = getTemplatePrefKey();
		if (tplKey) {
			const tid = localStorage.getItem(tplKey);
			if (tid) prefs.templateId = tid;
		}
	} catch {
		// localStorage may be unavailable (private mode, etc.)
	}
	return prefs;
};

const saveSendMethodPref = () => {
	try {
		localStorage.setItem(SEND_METHOD_PREF_KEY, sendMethod.value);
		localStorage.setItem(EMAIL_SEND_METHOD_PREF_KEY, emailSendMethod.value);
	} catch {
		// ignore
	}
};

const saveTemplatePref = (templateId: string) => {
	const tplKey = getTemplatePrefKey();
	if (!tplKey || !templateId) return;
	try {
		localStorage.setItem(tplKey, templateId);
	} catch {
		// ignore
	}
};

const loadNextMeeting = async () => {
	if (!props.participant) {
		nextMeetingFormatted.value = '';
		nextMeetingTitle.value = '';
		nextMeetingId.value = '';
		attendanceLink.value = '';
		return;
	}
	// Resolve the underlying participantId regardless of community/retreat ctx.
	const participantData = 'participant' in props.participant && props.participant.participant
		? props.participant.participant
		: props.participant;
	const pid = (participantData as any).id;
	if (!pid) {
		nextMeetingFormatted.value = '';
		nextMeetingTitle.value = '';
		nextMeetingId.value = '';
		attendanceLink.value = '';
		return;
	}
	try {
		// When sending FROM a community context, scope the lookup to that
		// community — el usuario quiere "la próxima reunión DE esta
		// comunidad", no la más temprana entre todas las comunidades del
		// participante (que pueden ser varias). En retreat context no
		// tenemos communityId, así que se busca en todas (fallback).
		const scopedCommunityId =
			props.context === 'community' && props.communityId ? props.communityId : undefined;
		const result = await getParticipantNextMeeting(pid, scopedCommunityId);
		nextMeetingFormatted.value = result?.formattedDate || '';
		nextMeetingTitle.value = result?.title || '';
		nextMeetingId.value = result?.meetingId || '';
		attendanceLink.value = '';
		const sheetCommunityId =
			props.context === 'community' ? (props.communityId || currentCommunity.value?.id) : undefined;
		if (result?.meetingId && sheetCommunityId) {
			attendanceLink.value = await getAttendanceLink(sheetCommunityId, result.meetingId).catch(() => '');
		}
	} catch {
		// Silent fail — placeholders resolverán a empty.
		nextMeetingFormatted.value = '';
		nextMeetingTitle.value = '';
		nextMeetingId.value = '';
		attendanceLink.value = '';
	}
	// Re-render preview if a template was already selected so the new date
	// shows up immediately.
	if (selectedTemplate.value && !isUserEditing.value) {
		updateMessagePreview();
	}
};

const loadShirtOrder = async () => {
	// Solo aplica en contexto retreat: las prendas se scopean por retiro y el
	// modo community no tiene uno.
	if (props.context !== 'retreat' || !props.retreatId || !props.participant) {
		shirtOrderSummary.value = '';
		shirtCharge.value = null;
		return;
	}
	const participantData = 'participant' in props.participant && props.participant.participant
		? props.participant.participant
		: props.participant;
	const pid = (participantData as any).id;
	if (!pid) {
		shirtOrderSummary.value = '';
		shirtCharge.value = null;
		return;
	}
	try {
		const result = await getParticipantShirtOrder(pid, props.retreatId);
		shirtOrderSummary.value = result?.shirtOrderSummary || '';
		shirtCharge.value = result?.shirtCharge ?? null;
	} catch {
		// Silent fail — placeholders resolverán a empty.
		shirtOrderSummary.value = '';
		shirtCharge.value = null;
	}
	if (selectedTemplate.value && !isUserEditing.value) {
		updateMessagePreview();
	}
};

const loadGuardiaLink = async () => {
	// Solo retreat context: el enlace cifrado vive por retiro+participante y
	// sólo existe para servidores (el mapa del backend filtra el resto).
	if (props.context !== 'retreat' || !props.retreatId || !props.participant) {
		santisimoGuardiaLink.value = null;
		return;
	}
	const participantData = 'participant' in props.participant && props.participant.participant
		? props.participant.participant
		: props.participant;
	const pid = (participantData as any).id;
	if (!pid) {
		santisimoGuardiaLink.value = null;
		return;
	}
	try {
		const links = await santisimoApi.getGuardiaLinks(props.retreatId);
		santisimoGuardiaLink.value = links?.[pid] || '';
	} catch {
		// Silent fail — placeholder resolverá a empty (y findEmptyVariables
		// lo avisará si la plantilla lo usa).
		santisimoGuardiaLink.value = '';
	}
	if (selectedTemplate.value && !isUserEditing.value) {
		updateMessagePreview();
	}
};

// Watchers
watch(() => props.open, (newValue: boolean) => {
	if (newValue && props.participant) {
		const prefs = loadDialogPrefs();
		hasSavedSendMethodPref.value = !!prefs.sendMethod;

		// sendMethod: prefer saved → else SMTP-configured email → else whatsapp
		if (prefs.sendMethod) {
			sendMethod.value = prefs.sendMethod;
		} else if (emailServerConfigStatus.value.configured) {
			sendMethod.value = 'email';
		} else {
			sendMethod.value = 'whatsapp';
		}

		// emailSendMethod: prefer saved → else 'backend' if SMTP configured
		if (prefs.emailSendMethod) {
			emailSendMethod.value = prefs.emailSendMethod;
		} else if (emailServerConfigStatus.value.configured) {
			emailSendMethod.value = 'backend';
		}

		// Usar enrichedParticipantData para que aplique overlay community (si
		// existe): si el coord corrigió cellPhone/email en community_member, ese
		// gana sobre el Participant global.
		const participantData = (enrichedParticipantData.value ?? props.participant) as any;
		selectedContact.value = sendMethod.value === 'whatsapp'
			? (participantData as any).cellPhone || (participantData as any).email || undefined
			: (participantData as any).email || (participantData as any).cellPhone || undefined;

		selectedTemplate.value = '';
		pendingTemplateId.value = prefs.templateId || null;
		messagePreview.value = '';
		editedMessage.value = '';
		emailPreviewHtml.value = '';
		activeTab.value = 'edit';
		showHistory.value = false;
		isUserEditing.value = false;
		emptyVariables.value = [];
		draftRestored.value = false;
		nextMeetingFormatted.value = null;
		nextMeetingTitle.value = null;
		nextMeetingId.value = null;
		attendanceLink.value = '';
		loadNextMeeting();
		shirtOrderSummary.value = null;
		shirtCharge.value = null;
		loadShirtOrder();
		santisimoGuardiaLink.value = null;
		loadGuardiaLink();

		// Load templates based on context
		if (props.context === 'community' && props.communityId) {
			communityMessageTemplateStore.fetchTemplates(props.communityId);
		} else if (props.context === 'retreat' && props.retreatId) {
			messageTemplateStore.fetchTemplates(props.retreatId);
			// Load responsibilities to resolve {participant.palanquero*} variables.
			// Skip when the user lacks permission to avoid a 403.
			if (can.list('responsability')) {
				responsabilityStore.fetchResponsibilities(props.retreatId, { silent: true });
			}
		}

		checkEmailServerConfig();
		loadMessageCount();

		setTimeout(() => {
			const focusedElement = document.activeElement as HTMLElement;
			if (focusedElement && focusedElement.getAttribute('role') === 'combobox') {
				focusedElement.blur();
			}
		}, 50);
	} else {
		// Cleanup on close: reset transient state so radix-vue can
		// properly remove its overlay and restore the DOM.
		isSending.value = false;
		showValidationErrors.value = false;
	}
});

// Recalcular el preview con flush 'post' (tras el render, con props ya
// commiteados) cuando cambia la plantilla o el contexto de mesa/tareas. En el
// flujo de briefing, `props.tableData` puede no estar asentado cuando el watcher
// pre-flush de `selectedTemplate` corre updateMessagePreview(), dejando {table.*}
// literales (race de timing no determinista; mismo riesgo para
// `props.assignmentsData` y {assignments.*}). Un watcher post-flush garantiza
// datos frescos.
watch(
	[selectedTemplate, () => props.tableData, () => props.assignmentsData],
	() => {
		if (props.open && selectedTemplate.value && !isUserEditing.value) {
			updateMessagePreview();
		}
	},
	{ flush: 'post' },
);

// Default inteligente: al elegir una plantilla de audiencia "familiar" (dirigida
// al contacto de emergencia), si el contacto actual es el propio del participante,
// preseleccionar automáticamente el contacto de emergencia disponible. Así el
// envío va al destinatario correcto sin que el usuario cambie el contacto a mano.
const applyAudienceContactDefault = () => {
	const tmpl = (allMessageTemplates.value || []).find((t: any) => t.id === selectedTemplate.value);
	if (!tmpl) return;
	if (getMessageTemplateAudience(tmpl.type) !== 'family') return;
	// No tocar si el usuario ya eligió un contacto de emergencia.
	if (selectedContactKey.value?.startsWith('emergencyContact')) return;
	const ec = contactOptions.value.find((o: any) => o.key?.startsWith('emergencyContact'));
	if (ec) selectedContact.value = ec.value;
};

watch(selectedTemplate, (newValue: string) => {
	// Reset banner antes de evaluar el nuevo draft — cada par
	// (recipient, template) tiene su propio storage key.
	draftRestored.value = false;
	applyAudienceContactDefault();
	updateMessagePreview();

	if (newValue && sendMethod.value === 'email') {
		setTimeout(() => {
			activeTab.value = 'preview';
		}, 100);
	}

	if (newValue) {
		loadDraft();
	}
});

watch(sendMethod, (newValue: 'whatsapp' | 'email') => {
	if (!props.participant) return;

	// `enrichedParticipantData` ya aplica overlay community → el cellPhone
	// corregido por el coordinador gana sobre el del Participant global.
	const participantData = (enrichedParticipantData.value ?? props.participant) as any;

	if (newValue === 'whatsapp') {
		selectedContact.value = (participantData as any).cellPhone ||
														(contactOptions.value.length > 0 ? contactOptions.value[0].value : undefined);
	} else {
		selectedContact.value = (participantData as any).email ||
														(contactOptions.value.length > 0 ? contactOptions.value[0].value : undefined);
		checkEmailServerConfig();
	}

	if (messagePreview.value && !isUserEditing.value) {
		if (newValue === 'whatsapp') {
			editedMessage.value = convertHtmlToWhatsApp(messagePreview.value);
			emailPreviewHtml.value = '';
		} else {
			editedMessage.value = convertHtmlToEmail(messagePreview.value, participantData);
			emailPreviewHtml.value = sanitizeEmailHtml(convertHtmlToEmail(messagePreview.value, {
				format: 'enhanced',
				skipTemplate: true
			}));
		}
	}

	activeTab.value = 'edit';
});

watch([editedMessage, sendMethod, selectedContact], () => {
	autoSaveMessage();
}, { deep: true });

// Persist send method preference whenever the user changes it (while dialog is open).
watch([sendMethod, emailSendMethod], () => {
	if (!props.open) return;
	saveSendMethodPref();
	hasSavedSendMethodPref.value = true;
});

// Persist selected template per context (only when user/restore actually picked one).
watch(selectedTemplate, (newValue: string) => {
	if (!props.open || !newValue) return;
	// Las plantillas de flujos dedicados (briefing de mesa / tareas) no se
	// persisten: su selección vino de forceTemplateType, y si quedara como pref
	// el próximo diálogo manual del contexto la restauraría con {table.*}/
	// {assignments.*} literales — y sin aparecer en el selector, no hay forma
	// de ver qué está seleccionado. Nótese que NO vale isHiddenFromManualSelector
	// aquí: en el flujo forzado forceTemplateType === type la devolvería false.
	const tmpl = (allMessageTemplates.value || []).find((t: any) => t.id === newValue);
	if (tmpl && MANUAL_HIDDEN_TEMPLATE_TYPES.includes(tmpl.type)) return;
	saveTemplatePref(newValue);
});

// Apply a previously remembered template once the templates list finishes loading.
// When `forceTemplateType` is set (e.g. table briefing flow), it takes priority
// over the remembered preference for this open.
watch(
	[allMessageTemplates, templatesLoading],
	([templates, loading]) => {
		if (!props.open) return;
		if (loading) return;
		const list = templates || [];
		if (list.length === 0) return;

		if (props.forceTemplateType) {
			// Puede haber DOS plantillas del mismo tipo: la propia de la comunidad
			// (o del retiro) y la global de fallback. Gana la propia — es la que el
			// coordinador personalizó. Sin este desempate quedaba a merced del
			// orden en que llegara la lista.
			const candidates = list.filter((t: any) => t.type === props.forceTemplateType);
			// M6: among the own ones, the type's "predeterminada", else the
			// oldest — the same order the server uses (list order is arbitrary).
			const forced =
				effectiveDefaultTemplate(candidates.filter((t: any) => t.communityId || t.retreatId)) ?? candidates[0];
			if (forced) {
				selectedTemplate.value = forced.id;
				pendingTemplateId.value = null;
				return;
			}
		}

		if (!pendingTemplateId.value) return;
		const pending = list.find((t: any) => t.id === pendingTemplateId.value);
		// Una pref que apunte a una plantilla de flujo dedicado (guardada por el
		// flujo forzado antes del filtro de persistencia) no se restaura: sin el
		// contexto del flujo sus variables quedan literales y el selector manual
		// ni siquiera la lista. Con `exists` a secas el bug se veía en prod con
		// TABLE_LEADER_BRIEFING.
		if (pending && !MANUAL_HIDDEN_TEMPLATE_TYPES.includes(pending.type)) {
			selectedTemplate.value = pendingTemplateId.value!;
		}
		pendingTemplateId.value = null;
	},
	{ immediate: false },
);

// Re-render the preview when the selected contact changes so that
// {participant.emergencyContact*} variables resolve to the chosen contact.
watch(selectedContact, () => {
	if (!selectedTemplate.value) return;
	// El contacto define el DESTINATARIO. Al cambiarlo, regeneramos el mensaje para
	// que refleje a la nueva persona (nombre via {participant.recipientName}/
	// {participant.emergencyContactName}). Descartamos edición/borrador previo: el
	// mensaje anterior era para otro destinatario. Sin esto, si había un borrador
	// restaurado (isUserEditing=true) el nombre quedaba stale al cambiar de contacto.
	isUserEditing.value = false;
	draftRestored.value = false;
	updateMessagePreview();
});

// Re-render the preview when responsibilities finish loading so that
// {participant.palanquero*} variables get filled in (the fetch is async
// and may complete after the template was already selected).
watch(
	() => responsabilityStore.responsibilities,
	() => {
		if (selectedTemplate.value && !isUserEditing.value) {
			updateMessagePreview();
		}
	},
	{ deep: true },
);

onUnmounted(() => {
	cleanupDrafts();
});
</script>

<style scoped>
.email-preview-content {
	font-family: Arial, sans-serif;
	line-height: 1.6;
	margin: 0;
	padding: 20px;
	background-color: #f5f5f5;
}

.email-preview-content :deep(.email-container) {
	max-width: 600px;
	margin: 0 auto;
	background-color: white;
	padding: 30px;
	border-radius: 8px;
	box-shadow: 0 2px 10px rgba(0,0,0,0.1);
}

.email-preview-content :deep(.email-body) {
	margin-bottom: 30px;
}

.email-preview-content :deep(.email-footer) {
	text-align: center;
	color: #666;
	font-size: 12px;
	border-top: 1px solid #e0e0e0;
	padding-top: 20px;
}
</style>
