<script setup lang="ts">
import { computed, ref, watch, reactive, onMounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { useToast } from '@repo/ui'
import { z, type ZodIssue } from 'zod'
import { participantSchema, Participant, validatePhoneForCountry, phoneValidationMessage, normalizeEmail } from '@repo/types'
import { useParticipantStore } from '@/stores/participantStore'
import { getApiUrl } from '@/config/runtimeConfig'
import { getRecaptchaToken, RECAPTCHA_ACTIONS } from '@/services/recaptcha'
import { checkParticipantExists, confirmExistingRegistration } from '@/services/api'
import {
  emailsNeedingProof,
  isNetworkError,
  retryOnceOnNetworkError,
  serverErrorMessage,
  wasRetriedAfterNoResponse,
} from '@/services/apiError'
import { reportClientError } from '@/services/clientErrorReport'
import { localizeRegistrationIssue } from '@/utils/registrationValidationMessages'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui'
import { Button } from '@repo/ui'
import { Input } from '@repo/ui'
import { Label } from '@repo/ui'
import { Checkbox } from '@repo/ui'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@repo/ui'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@repo/ui'

import { storeLocale } from '@/i18n'
import Step1PersonalInfo from '@/components/registration/Step1PersonalInfo.vue'
import ShirtConfirmBanner from '@/components/registration/ShirtConfirmBanner.vue'
import Step2AddressInfo from '@/components/registration/Step2AddressInfo.vue'
import Step3ServiceInfo from '@/components/registration/Step3ServiceInfo.vue'
import Step4EmergencyContact from '@/components/registration/Step4EmergencyContact.vue'
import Step5OtherInfo from '@/components/registration/Step5OtherInfo.vue'
import Step5ServerInfo from '@/components/registration/Step5ServerInfo.vue'
import AngelitoAvailabilityEditor from '@/components/AngelitoAvailabilityEditor.vue'
import EmailProofDialog from '@/components/registration/EmailProofDialog.vue'
import { shirtSizeLabel } from '@/utils/shirtPrice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@repo/ui'

const props = defineProps<{ retreatId?: string; slug?: string; type: string }>()
const participantStore = useParticipantStore()
const route = useRoute()
const { t, locale } = useI18n()
const { toast } = useToast()

const isTestMode = computed(() => route.query.test === 'true')

const switchLocale = (lang: string) => {
  locale.value = lang
  storeLocale(lang)
}

const validRetreatId = ref(props.retreatId || '')
const isLoading = ref(true)
// True while handing the walker over to the parish's own registration site.
const isRedirectingExternally = ref(false)
const retreatData = ref<any>(null)

// Solo preguntar por comidas (nº de comidas del angelito / comida del viernes del
// servidor) cuando el retiro tiene configurado un valor por comida > 0.
const mealChargesEnabled = computed(() => Number(retreatData.value?.mealCost) > 0)

// País del retiro (casa): define la regla de longitud de teléfono.
const retreatCountry = computed<string | undefined>(() => retreatData.value?.country || undefined)

const EMERGENCY_PHONE_FIELDS = [
  'emergencyContact1HomePhone', 'emergencyContact1WorkPhone', 'emergencyContact1CellPhone',
  'emergencyContact2HomePhone', 'emergencyContact2WorkPhone', 'emergencyContact2CellPhone',
]

// El autocompletado de contactos del celular pega espacios y caracteres Unicode
// invisibles junto al correo: `.email()` los rechaza con el correo viéndose
// perfecto en pantalla. Se sanean antes de validar, en el campo obligatorio y en
// los opcionales (donde además un valor que queda vacío pasa a `undefined`).
const requiredEmailField = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((val) => (typeof val === 'string' ? normalizeEmail(val) : val), schema)

const optionalEmailField = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((val) => {
    if (typeof val !== 'string') return val === null ? undefined : val
    const normalized = normalizeEmail(val)
    return normalized === '' ? undefined : normalized
  }, schema)

// Agrega issues de Zod por cada teléfono inválido (solo dígitos + longitud por país del retiro).
const addPhoneIssues = (fields: string[], data: Record<string, any>, ctx: z.RefinementCtx) => {
  for (const field of fields) {
    const result = validatePhoneForCountry(data[field], retreatCountry.value)
    if (!result.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: phoneValidationMessage(result)! })
    }
  }
}

const getInitialFormData = (): Partial<Omit<Participant, 'id'>> & { hasDisability?: boolean; isAngelito?: boolean; availability?: Array<{ startTime: string; endTime: string }> } => ({
  retreatId: validRetreatId.value,
  type: props.type as 'walker' | 'server' | 'waiting' | 'partial_server',
  sacraments: (props.type === 'server' || props.type === 'partial_server')
    ? ['baptism', 'communion', 'confirmation']
    : [],
  firstName: '',
  registrationDate: undefined,
  lastName: '',
  nickname: '',
  birthDate: new Date(),
  maritalStatus: undefined,
  street: '',
  houseNumber: '',
  postalCode: '',
  neighborhood: '',
  city: 'Ciudad de México',
  state: 'CDMX',
  country: 'MX',
  parish: '',
  homePhone: '',
  workPhone: '',
  cellPhone: '',
  email: '',
  occupation: '',
  snores: undefined,
  hasMedication: undefined,
  medicationDetails: '',
  medicationSchedule: '',
  hasDietaryRestrictions: undefined,
  dietaryRestrictionsDetails: '',
  hasDisability: undefined,
  disabilitySupport: '',
  emergencyContact1Name: '',
  emergencyContact1Relation: '',
  emergencyContact1HomePhone: '',
  emergencyContact1WorkPhone: '',
  emergencyContact1CellPhone: '',
  emergencyContact1Email: '',
  emergencyContact2Name: '',
  emergencyContact2Relation: '',
  emergencyContact2HomePhone: '',
  emergencyContact2WorkPhone: '',
  emergencyContact2CellPhone: '',
  emergencyContact2Email: '',
  tshirtSize: undefined,
  needsWhiteShirt: null,
  needsBlueShirt: null,
  needsJacket: null,
  invitedBy: '',
  isInvitedByEmausMember: undefined,
  inviterHomePhone: '',
  inviterWorkPhone: '',
  inviterCellPhone: '',
  inviterEmail: undefined,
  pickupLocation: '',
  arrivesOnOwn: true,
  isAngelito: false,
  availability: [],
  // Comidas (paz y salvo v2): servidor → comida del viernes; angelito → nº comidas
  takesFridayMeal: false,
  mealCount: null,
  acceptedPrivacyNotice: false,
  acceptedSensitiveDataConsent: false,
})

const formData = ref(getInitialFormData())

const isServerType = computed(() => props.type === 'server' || props.type === 'partial_server')
const isRegistrationClosed = computed(() => Boolean(retreatData.value?.isRegistrationClosed))
// Retiro anunciado (visible en landing con fechas) cuyo registro aún no abrió.
// El `=== false` (y no `!`) mantiene abiertos los payloads viejos sin el campo.
const isRegistrationNotOpen = computed(() => retreatData.value?.registrationOpen === false)

function formatDateRange(retreat: { startDate?: string; endDate?: string } | null): string {
  if (!retreat?.startDate) return ''
  // Las fechas date-only llegan como medianoche UTC: formatearlas en TZ local
  // corre el día (2027-03-05 se pintaría como 4 de marzo en CST). Parsear el
  // prefijo YYYY-MM-DD a componentes locales, igual que LandingView.
  const fmt = (d: string) => {
    const match = d.match(/^(\d{4})-(\d{2})-(\d{2})/)
    const date = match
      ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
      : new Date(d)
    return date.toLocaleDateString(locale.value === 'en' ? 'en-US' : 'es-MX', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
  }
  return retreat.endDate ? `${fmt(retreat.startDate)} – ${fmt(retreat.endDate)}` : fmt(retreat.startDate)
}
const showEmailLookup = ref(false)
const emailLookup = ref('')
const isSearching = ref(false)

const existingParticipantName = ref('')
// Quien respondió "no soy yo" en la pantalla de identidad no puede quedarse con el
// correo del registro ajeno: el alta lo tomaría como suyo y sobrescribiría esa ficha.
const deniedIdentity = ref(false)
const isConfirming = ref(false)
/**
 * Pantalla de confirmación al terminar el registro. Persistente (se cierra con
 * botón, nunca sola) y con folio: sin ella el caminante volvía a la landing sin
 * saber si quedó inscrito y se registraba otra vez (reporte Emaús Veracruz,
 * 2026-11-29). `mode='already'` es el 409: informa el hecho sin anunciar éxito.
 */
type SuccessScreenInfo = {
  mode: 'success' | 'already'
  titleKey: string
  name: string
  folio: number | string | null
  description?: string
}
const successScreen = ref<SuccessScreenInfo | null>(null)
// Folio visible: iniciales del retiro (parroquia) + número secuencial —
// "San Miguel Arcángel" → SMA-7. El número es el idOnRetreat operativo que
// imprimen gafetes y listados; el prefijo sólo vive en esta pantalla.
const retreatInitials = computed(() => {
  // String(): retreatData llega tipado como any del fetch p\u00fablico, y sin esto
  // los callbacks de filter/map pierden el tipo contextual (TS7006 en CI).
  const parish = String(retreatData.value?.parish ?? '').trim()
  if (!parish) return ''
  return parish
    .split(/\s+/)
    .filter(
      (w) => w.length > 1 && !['de', 'del', 'la', 'el', 'los', 'las', 'y', 'en'].includes(w.toLowerCase()),
    )
    .map((w) => w
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .charAt(0)
      .toUpperCase())
    .join('')
})
const folioCode = computed(() => {
  const n = successScreen.value?.folio
  if (n == null) return null
  return retreatInitials.value ? `${retreatInitials.value}-${n}` : `Nº ${n}`
})
const resetWizardForNewRegistration = () => {
  completedSteps.value.clear()
  currentStep.value = 1
  deniedIdentity.value = false
  existingParticipantName.value = ''
  formData.value = getInitialFormData()
}
const closeSuccessScreen = () => {
  successScreen.value = null
  resetWizardForNewRegistration()
  isDialogOpen.value = false
}
const registerAnotherFromSuccess = () => {
  successScreen.value = null
  resetWizardForNewRegistration()
}
const lookupShirtSizes = ref<Record<string, string>>({})

// Round 5, B1: an email that already has a record is someone's data. The API
// answers 403 `EMAIL_PROOF_REQUIRED` instead of applying the registration, and
// only a code mailed to that address —exchanged for a ticket— unlocks it. The
// request that was refused is sent again with the ticket; if the person goes
// back from the prompt, nothing was sent and nothing changed.
const emailProof = ref<{ email: string } | null>(null)
let settleEmailProof: ((ticket: string | null) => void) | null = null

const closeEmailProof = (ticket: string | null) => {
  emailProof.value = null
  const settle = settleEmailProof
  settleEmailProof = null
  settle?.(ticket)
}

/** Resolves with the ticket, with '' when no proof was needed after all, or with null if the person goes back. */
const proveEmail = (email: string) =>
  new Promise<string | null>((resolve) => {
    settleEmailProof = resolve
    emailProof.value = { email }
  })

// Shirt types a server may request for this retreat. Same criteria as Step5ServerInfo:
// used by step 5 / the summary and by the email-lookup confirm flow.
const serverShirtTypes = computed(() => {
  const types = retreatData.value?.shirtTypes || []
  return [...types]
    .filter((t: any) => t.optionalForServers)
    .sort((a: any, b: any) => a.sortOrder - b.sortOrder)
})

const isDialogOpen = ref(false)
const currentStep = ref(1)
const totalSteps = computed(() => 6)
const completedSteps = ref(new Set<number>())

const stepLabels = computed(() => [
  t('serverRegistration.tabs.personalInfo'),
  t('serverRegistration.tabs.addressInfo'),
  t('serverRegistration.tabs.serviceInfo'),
  t('serverRegistration.tabs.emergencyContact'),
  props.type === 'walker' ? t('walkerRegistration.tabs.otherInfo') : t('serverRegistration.tabs.serverInfo'),
  t('serverRegistration.summary.title'),
])
const progressPercent = computed(() => Math.round(((currentStep.value - 1) / (totalSteps.value - 1)) * 100))

const draftKey = computed(() => `registration-draft:${props.type}:${validRetreatId.value || props.retreatId || props.slug || 'unknown'}`)

const formErrors = reactive<Record<string, string>>({})

// Define schemas for each new step
const step1Schema = z.object({
  firstName: z.string().min(1, 'First Name is required'),
  lastName: z.string().min(1, 'Last Name is required'),
  nickname: z.string().min(1, 'Nickname is required'),
  birthDate: z.string().min(1, 'Birth Date is required'),
  maritalStatus: z.enum(['S', 'C', 'D', 'V', 'O']),
  parish: z.string().optional(),
  homePhone: z.string().optional(),
  workPhone: z.string().optional(),
  cellPhone: z.string().optional(),
  email: requiredEmailField(z.string().email('Invalid email address').min(1, 'Email is required')),
  occupation: z.string().min(1, 'Occupation is required'),
  acceptedPrivacyNotice: z.literal(true, {
    errorMap: () => ({ message: 'Debes aceptar el aviso de privacidad' }),
  }),
}).refine(data => data.cellPhone || data.workPhone || data.homePhone, {
  message: 'At least one phone number (Cell, Work, or Home) is required.',
  path: ['phoneNumbers'],
}).superRefine((data, ctx) => {
  addPhoneIssues(['homePhone', 'workPhone', 'cellPhone'], data, ctx)
})

const step2Schema = z.object({
  street: z.string().min(1, 'Street is required'),
  houseNumber: z.string().min(1, 'House Number is required'),
  postalCode: z.string().min(1, 'Postal Code is required'),
  neighborhood: z.string().min(1, 'Neighborhood is required'),
  city: z.string().min(1, 'City is required'),
  state: z.string().min(1, 'State is required'),
  country: z.string().min(1, 'Country is required'),
})

const sacramentsField = isServerType.value
  ? z.array(z.enum(['baptism', 'communion', 'confirmation', 'marriage', 'none'])).optional()
  : z.array(z.enum(['baptism', 'communion', 'confirmation', 'marriage', 'none'])).min(1, 'At least one sacrament must be selected')

const step3Schema = z.object({
  snores: z.boolean({ required_error: 'This field is required' }),
  hasMedication: z.boolean({ required_error: 'This field is required' }),
  medicationDetails: z.string().optional(),
  medicationSchedule: z.string().optional(),
  hasDietaryRestrictions: z.boolean({ required_error: 'This field is required' }),
  dietaryRestrictionsDetails: z.string().optional(),
  hasDisability: z.boolean().optional(),
  disabilitySupport: z.string().optional(),
  acceptedSensitiveDataConsent: z.boolean().optional(),
  sacraments: sacramentsField,
}).refine((data) => {
  if (data.hasMedication && (!data.medicationDetails || data.medicationDetails.trim() === '')) {
    return false
  }
  return true
}, {
  message: 'Medication details are required if you have medication.',
  path: ['medicationDetails'],
}).refine((data) => {
  if (data.hasMedication && (!data.medicationSchedule || data.medicationSchedule.trim() === '')) {
    return false
  }
  return true
}, {
  message: 'Medication schedule is required if you have medication.',
  path: ['medicationSchedule'],
}).refine((data) => {
  if (data.hasDietaryRestrictions && (!data.dietaryRestrictionsDetails || data.dietaryRestrictionsDetails.trim() === '')) {
    return false
  }
  return true
}, {
  message: 'Dietary restrictions details are required if you have dietary restrictions.',
  path: ['dietaryRestrictionsDetails'],
}).refine((data) => {
  if (data.hasDisability && (!data.disabilitySupport || data.disabilitySupport.trim() === '')) {
    return false
  }
  return true
}, {
  message: 'Debe seleccionar al menos un tipo de apoyo si tiene capacidad diferente.',
  path: ['disabilitySupport'],
}).refine((data) => {
  // Los datos de salud son sensibles (LFPDPPP art. 9): solo se recaban con
  // consentimiento expreso. Quien no declara ninguno no ve la casilla.
  const declaresHealthData = Boolean(
    data.hasMedication || data.hasDietaryRestrictions || data.hasDisability,
  )
  return !declaresHealthData || data.acceptedSensitiveDataConsent === true
}, {
  message: 'Debes autorizar el uso de tus datos de salud para continuar',
  path: ['acceptedSensitiveDataConsent'],
})

// For servers: emergency contacts are optional
const step4ServerSchema = z.object({
  emergencyContact1Name: z.string().optional(),
  emergencyContact1Relation: z.string().optional(),
  emergencyContact1HomePhone: z.string().optional(),
  emergencyContact1WorkPhone: z.string().optional(),
  emergencyContact1CellPhone: z.string().optional(),
  emergencyContact1Email: optionalEmailField(
    z.string().email({ message: 'Invalid email address' }).optional(),
  ),
  emergencyContact2Name: z.string().optional(),
  emergencyContact2Relation: z.string().optional(),
  emergencyContact2HomePhone: z.string().optional(),
  emergencyContact2WorkPhone: z.string().optional(),
  emergencyContact2CellPhone: z.string().optional(),
  emergencyContact2Email: optionalEmailField(
    z.string().email({ message: 'Invalid email address' }).optional(),
  ),
}).superRefine((data, ctx) => {
  addPhoneIssues(EMERGENCY_PHONE_FIELDS, data, ctx)
})

// For walkers: 2 emergency contacts required, each with email and cell phone
const step4WalkerSchema = z.object({
  emergencyContact1Name: z.string().min(1, 'Emergency Contact 1 Name is required'),
  emergencyContact1Relation: z.string().min(1, 'Emergency Contact 1 Relation is required'),
  emergencyContact1HomePhone: z.string().optional(),
  emergencyContact1WorkPhone: z.string().optional(),
  emergencyContact1CellPhone: z.string().min(1, 'Cell phone is required for Emergency Contact 1'),
  emergencyContact1Email: optionalEmailField(
    z.string().email({ message: 'Invalid email address' }).min(1, 'Email is required for Emergency Contact 1'),
  ),
  emergencyContact2Name: z.string().min(1, 'Emergency Contact 2 Name is required'),
  emergencyContact2Relation: z.string().min(1, 'Emergency Contact 2 Relation is required'),
  emergencyContact2HomePhone: z.string().optional(),
  emergencyContact2WorkPhone: z.string().optional(),
  emergencyContact2CellPhone: z.string().min(1, 'Cell phone is required for Emergency Contact 2'),
  emergencyContact2Email: optionalEmailField(
    z.string().email({ message: 'Invalid email address' }).min(1, 'Email is required for Emergency Contact 2'),
  ),
}).superRefine((data, ctx) => {
  addPhoneIssues(EMERGENCY_PHONE_FIELDS, data, ctx)
})

const step5WalkerSchema = z.object({
  tshirtSize: z.string({ required_error: 'T-shirt size is required' }).min(1, 'T-shirt size is required'),
  invitedBy: z.string().optional(),
  isInvitedByEmausMember: z.boolean().optional(),
  inviterHomePhone: z.string().optional(),
  inviterWorkPhone: z.string().optional(),
  inviterCellPhone: z.string().optional(),
  inviterEmail: optionalEmailField(
    z.string().email({ message: 'Invalid inviter email address' }).optional(),
  ),
  pickupLocation: z.string().optional(),
  arrivesOnOwn: z.boolean().optional(),
}).superRefine((data, ctx) => {
  addPhoneIssues(['inviterHomePhone', 'inviterWorkPhone', 'inviterCellPhone'], data, ctx)
})

const step5ServerSchema = z.object({
  shirtSizes: z
    .array(z.object({ shirtTypeId: z.string(), size: z.string().min(1) }))
    .optional(),
})

const stepSchemas = computed(() => {
  const schemas: any[] = [step1Schema, step2Schema, step3Schema]
  if (props.type === 'walker') {
    schemas.push(step4WalkerSchema)
    schemas.push(step5WalkerSchema)
  } else {
    schemas.push(step4ServerSchema)
    schemas.push(step5ServerSchema)
  }
  return schemas
})

const validateStep = (step: number) => {
  const schema = stepSchemas.value[step - 1]
  if (!schema) return true

  // Clear previous errors
  for (const key in formErrors) {
    delete formErrors[key]
  }

  const result = schema.safeParse(formData.value)
  if (!result.success) {
    result.error.errors.forEach((e: ZodIssue) => {
      formErrors[e.path.join('.')] = localizeRegistrationIssue(e, t)
    })
    console.error(`Validation errors in step ${step}:`, result.error.errors)
    // The fields are marked in red with their own message; the toast only says
    // where to look (it used to list raw field keys and English messages).
    toast({
      title: t('serverRegistration.toasts.fixStepTitle', { step }),
      description: t('serverRegistration.toasts.fixStepDescription', { step }),
      variant: 'destructive',
    })
    return false
  }
  return true
}

// Watch for changes in formData to clear errors
watch(formData, (newValue, oldValue) => {
  for (const key in formErrors) {
    if (newValue[key as keyof typeof newValue] !== oldValue[key as keyof typeof oldValue]) {
      delete formErrors[key]
    }
  }
}, { deep: true })

// Tras un error de validación, lleva al usuario al primer campo en rojo (y lo
// enfoca si es un input). En móvil el toast es fácil de no ver: sin esto, "el
// botón Siguiente no hace nada". Best-effort: si no hay error visible, no hace nada.
const scrollToFirstError = async () => {
  await nextTick()
  const container = document.querySelector('[data-registration-step]') ?? document
  const target = container.querySelector('.border-red-500') as HTMLElement | null
  if (!target) return
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  if ((target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && typeof target.focus === 'function') {
    target.focus({ preventScroll: true })
  }
}

const nextStep = () => {
  if (validateStep(currentStep.value)) {
    completedSteps.value.add(currentStep.value)
    if (currentStep.value < totalSteps.value) {
      currentStep.value++
    }
  } else {
    scrollToFirstError()
  }
}

const prevStep = () => {
  if (currentStep.value === 1 && isServerType.value) {
    showEmailLookup.value = true
    return
  }
  if (currentStep.value > 1) {
    currentStep.value--
  }
  // Leaving the summary invalidates a pending shirt question: its confirm
  // button must not submit from a step the person never reviewed the question on.
  shirtConfirmSource.value = null
}

const goToStep = (step: number) => {
  if (step === currentStep.value) return
  if (step < currentStep.value || completedSteps.value.has(step - 1)) {
    currentStep.value = step
    shirtConfirmSource.value = null
  }
}

// Auto-save draft to localStorage
const SENSITIVE_KEYS_TO_SKIP = new Set(['acceptedPrivacyNotice', 'acceptedSensitiveDataConsent'])
function saveDraft() {
  if (!isDialogOpen.value) return
  try {
    const data = { ...formData.value }
    for (const k of SENSITIVE_KEYS_TO_SKIP) delete (data as any)[k]
    localStorage.setItem(draftKey.value, JSON.stringify({ data, step: currentStep.value, savedAt: Date.now() }))
  } catch {
    // localStorage may be full or disabled
  }
}
function loadDraft() {
  try {
    const raw = localStorage.getItem(draftKey.value)
    if (!raw) return false
    const parsed = JSON.parse(raw)
    if (!parsed || !parsed.data) return false
    // Discard drafts older than 7 days
    if (parsed.savedAt && Date.now() - parsed.savedAt > 7 * 24 * 60 * 60 * 1000) {
      localStorage.removeItem(draftKey.value)
      return false
    }
    formData.value = { ...formData.value, ...parsed.data, retreatId: validRetreatId.value }
    // Resume where the draft left off. Safari on iOS reloads the tab on its own
    // when memory runs short, and landing back on step 1 reads as "it threw me
    // out and I lost everything" even though the answers were restored.
    const savedStep = Number(parsed.step)
    if (Number.isInteger(savedStep) && savedStep > 1 && savedStep <= totalSteps.value) {
      const done = new Set(completedSteps.value)
      for (let step = 1; step < savedStep; step++) done.add(step)
      completedSteps.value = done
      currentStep.value = savedStep
    }
    return true
  } catch {
    return false
  }
}
function clearDraft() {
  try {
    localStorage.removeItem(draftKey.value)
  } catch {
    // localStorage may be disabled (private browsing, quota, etc.) — safe to ignore.
  }
}

watch(formData, saveDraft, { deep: true })
watch(currentStep, saveDraft)

const handleEmailLookup = async () => {
  if (!emailLookup.value || !emailLookup.value.includes('@')) {
    toast({
      title: 'Error',
      description: t('serverRegistration.toasts.invalidEmail'),
      variant: 'destructive',
    })
    return
  }

  isSearching.value = true
  try {
    const recaptchaToken = await getRecaptchaToken(RECAPTCHA_ACTIONS.PARTICIPANT_EMAIL_CHECK)
    const result = await checkParticipantExists(
      emailLookup.value,
      recaptchaToken,
      validRetreatId.value || undefined,
    )

    if (result.registeredInRetreat) {
      const fallback =
        result.registeredGroup === 'walker'
          ? t('serverRegistration.emailLookup.alreadyRegisteredAsWalker')
          : result.registeredGroup === 'server'
            ? t('serverRegistration.emailLookup.alreadyRegisteredAsServer')
            : t('serverRegistration.emailLookup.alreadyRegistered')
      toast({
        title: 'Error',
        description: result.alreadyRegisteredMessage || fallback,
        variant: 'destructive',
      })
      return
    }

    if (result.exists) {
      const name = [result.firstName, result.lastName].filter(Boolean).join(' ')
      existingParticipantName.value = name
      formData.value.email = emailLookup.value
      // Por defecto NO marcar como angelito al entrar al flujo de confirmación
      ;(formData.value as any).isAngelito = false
      ;(formData.value as any).availability = []
      showEmailLookup.value = false
    } else {
      formData.value.email = emailLookup.value
      toast({ title: t('serverRegistration.emailLookup.notFound') })
      showEmailLookup.value = false
    }
  } catch (error) {
    console.error('Email lookup error:', error)
    // On error, just proceed with the email pre-filled
    formData.value.email = emailLookup.value
    showEmailLookup.value = false
  } finally {
    isSearching.value = false
  }
}

const skipEmailLookup = () => {
  showEmailLookup.value = false
}

/**
 * Un fallo del que el servidor no dejó constancia: sin respuesta, o con una
 * respuesta que no es del API (página de nginx, challenge de Cloudflare). Son
 * los únicos que hay que reportar — un 400 o un 409 con su mensaje ya quedó
 * registrado del lado del servidor, y meterlos en el canal [CLIENT ERROR] le
 * quita justo el valor que tiene: que ahí solo hay lo que nadie más vio.
 */
const isUnrecordedFailure = (error: any): boolean =>
  isNetworkError(error) || !serverErrorMessage(error) || isRecaptchaRejection(error)

/**
 * Rechazo de reCAPTCHA. Las seis variantes que devuelve el API traen la palabra
 * en el mensaje ("token is required", "verification failed: …", "score too low",
 * "hostname mismatch", "configuration error", "Failed to verify …").
 *
 * Se reportan al canal [CLIENT ERROR] aunque traigan mensaje: el API los
 * devuelve sin escribir nada en su log, así que hoy son invisibles — en nginx
 * solo queda un 400 pelado. El 2026-09-08 a las 18:27 un iPhone se llevó uno y
 * no hay forma de saber cuántos más.
 */
const isRecaptchaRejection = (error: any): boolean =>
  /recaptcha/i.test(serverErrorMessage(error) ?? '')

/**
 * Qué decirle a la persona sobre un fallo al guardar su registro. Lo usan los
 * dos caminos que escriben: confirmar identidad y enviar el formulario.
 */
const describeRegistrationError = (error: any): string => {
  if (isNetworkError(error)) return t('serverRegistration.errors.connectionLost')
  // El mensaje de reCAPTCHA viene de Google, en inglés y sin nada que hacer con
  // él: "reCAPTCHA verification failed: browser-error" no le dice nada a nadie.
  if (isRecaptchaRejection(error)) return t('serverRegistration.errors.recaptcha')
  const fromServer = serverErrorMessage(error)
  if (fromServer) return fromServer
  // Respondió algo que no es del API: página de nginx, challenge de Cloudflare.
  const status = error?.response?.status
  return status
    ? t('serverRegistration.errors.serverError', { status })
    : t('serverRegistration.errors.unknown')
}

const handleConfirmIdentity = async () => {
  isConfirming.value = true
  try {
    const effectiveType =
      props.type === 'server' && (formData.value as any).isAngelito
        ? 'partial_server'
        : props.type
    const shirtSizes = Object.entries(lookupShirtSizes.value)
      .filter(([, size]) => size && size !== 'null')
      .map(([shirtTypeId, size]) => ({ shirtTypeId, size }))
    // Si marcó angelito, validar disponibilidad y enviarla al backend
    let availability: Array<{ startTime: string; endTime: string }> | undefined
    if ((formData.value as any).isAngelito) {
      const blocks = ((formData.value as any).availability ?? []) as Array<{ startTime: string; endTime: string }>
      if (!Array.isArray(blocks) || blocks.length === 0) {
        toast({
          title: 'Error',
          description: t('serverRegistration.fields.angelitoAvailability.required'),
          variant: 'destructive',
        })
        isConfirming.value = false
        return
      }
      for (const b of blocks) {
        const s = new Date(b.startTime)
        const e = new Date(b.endTime)
        if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
          toast({
            title: 'Error',
            description: t('serverRegistration.fields.angelitoAvailability.invalidRange'),
            variant: 'destructive',
          })
          isConfirming.value = false
          return
        }
      }
      availability = blocks
    }
    // Comidas (paz y salvo v2): angelito → nº comidas; servidor → comida del viernes.
    const meals = (formData.value as any).isAngelito
      ? { mealCount: (formData.value as any).mealCount ?? null }
      : { takesFridayMeal: (formData.value as any).takesFridayMeal ?? false }
    // Cada intento pide su propio token: el de reCAPTCHA v3 es de un solo uso
    // y vive dos minutos.
    let emailProofTicket: string | undefined
    const sendConfirmation = async () => {
      const recaptchaToken = await getRecaptchaToken(RECAPTCHA_ACTIONS.PARTICIPANT_REGISTER)
      try {
        return await confirmExistingRegistration(
          emailLookup.value,
          validRetreatId.value,
          effectiveType,
          recaptchaToken,
          shirtSizes,
          availability,
          meals,
          emailProofTicket,
        )
      } catch (error: any) {
        const emails = emailsNeedingProof(error)
        if (emails.length === 0) throw error
        const ticket = await proveEmail(emails[0])
        if (ticket === null) return null
        emailProofTicket = ticket
        return sendConfirmation()
      }
    }

    // Repetir la confirmación no duplica nada: el servidor la rechaza con 409
    // si ya está hecha (assertNotDoubleRegisteredInRetreat).
    const confirmed = await retryOnceOnNetworkError(sendConfirmation, {
      onRetry: (err) => console.warn('Confirm registration: sin respuesta, reintentando una vez', err),
    })
    if (confirmed === null) return
    successScreen.value = {
      mode: 'success',
      titleKey: 'serverRegistration.successScreen.title',
      name:
        existingParticipantName.value ||
        [confirmed?.firstName, confirmed?.lastName].filter(Boolean).join(' '),
      folio: confirmed?.registrationNumber ?? null,
    }
    clearDraft()
  } catch (error: any) {
    console.error('Confirm registration error:', error)
    // Este fallo no deja rastro en el servidor cuando la petición no llega:
    // sin este reporte solo queda la captura de pantalla de la persona.
    const retried = wasRetriedAfterNoResponse(error)
    if (isUnrecordedFailure(error)) {
      reportClientError({
        context: 'confirm-registration',
        message: String(error?.message ?? 'unknown'),
        status: error?.response?.status,
        retried,
      })
    }
    // Un 409 después de nuestro propio reintento significa que el primer
    // intento sí había entrado: no es un fallo, ya quedó registrada.
    const alreadyRegistered = retried && error?.response?.status === 409
    if (alreadyRegistered) {
      successScreen.value = {
        mode: 'already',
        titleKey: 'serverRegistration.errors.alreadyRegisteredTitle',
        name: existingParticipantName.value,
        folio: null,
        description: describeRegistrationError(error),
      }
    } else {
      toast({
        title: 'Error',
        description: describeRegistrationError(error),
        variant: 'destructive',
      })
    }
  } finally {
    isConfirming.value = false
  }
}

const handleDenyIdentity = () => {
  existingParticipantName.value = ''
  // El correo se limpia a propósito: si siguiera prellenado, el alta reutilizaría la
  // ficha de la otra persona y le pisaría nombre e historial.
  deniedIdentity.value = true
  // A shirt question left open does not survive denying this identity: the next
  // identity screen must ask again, not inherit the cancelled answer.
  shirtConfirmSource.value = null
  formData.value.email = ''
  toast({
    title: t('serverRegistration.emailLookup.deniedTitle'),
    description: t('serverRegistration.emailLookup.deniedUseAnotherEmail'),
  })
}

// Shirts: the select ships with "No necesita" preselected, so submitting with
// no size is almost never a conscious decision. Registration asks once;
// confirming continues the submit and going back leaves the selects in view.
// The banner holds UI state, not a memory of an answer: anything that changes
// the context it describes (step navigation, denying the identity, picking a
// size, closing the dialog) must clear it, or its confirm button fires the
// submit from a screen that never saw the question.
const shirtConfirmSource = ref<'lookup' | 'form' | null>(null)
const isSubmitting = ref(false)

const anyServerShirtChosen = (source: 'lookup' | 'form'): boolean => {
  const sizes = source === 'lookup'
    ? lookupShirtSizes.value
    : ((formData.value as any).shirtSizesByType ?? {}) as Record<string, string>
  return Object.values(sizes).some((size) => size && size !== 'null')
}

const needsShirtConfirm = (source: 'lookup' | 'form'): boolean =>
  props.type === 'server'
  && serverShirtTypes.value.length > 0
  && !anyServerShirtChosen(source)

/** "Sí, soy yo, regístrame" button: asks about shirts before confirming. */
const attemptConfirmIdentity = () => {
  if (needsShirtConfirm('lookup')) {
    shirtConfirmSource.value = 'lookup'
    return
  }
  handleConfirmIdentity()
}

/** Summary "Enviar" button: asks about shirts before the final submit. */
const attemptSubmit = () => {
  if (needsShirtConfirm('form')) {
    shirtConfirmSource.value = 'form'
    return
  }
  onSubmit()
}

const confirmNoShirtNeeded = () => {
  const source = shirtConfirmSource.value
  shirtConfirmSource.value = null
  if (source === 'lookup') handleConfirmIdentity()
  else onSubmit()
}

const backToShirtSelection = () => {
  const source = shirtConfirmSource.value
  shirtConfirmSource.value = null
  // In the multi-step form, the shirt selects live on step 5.
  if (source === 'form') currentStep.value = 5
}

// Picking a size while the banner is open answers the question by itself:
// the confirm button's wording would contradict the payload being sent.
watch(
  () => [lookupShirtSizes.value, (formData.value as any).shirtSizesByType] as const,
  () => {
    if (shirtConfirmSource.value === 'lookup' && anyServerShirtChosen('lookup')) {
      shirtConfirmSource.value = null
    }
    if (shirtConfirmSource.value === 'form' && anyServerShirtChosen('form')) {
      shirtConfirmSource.value = null
    }
  },
  { deep: true },
)

// Reset email lookup when dialog opens for server types
watch(isDialogOpen, (open) => {
  // A half-answered shirt banner does not survive the dialog closing.
  shirtConfirmSource.value = null
  // Nor an open code prompt: whoever was waiting for it gets its answer.
  if (!open && emailProof.value) closeEmailProof(null)
  if (open && isServerType.value) {
    showEmailLookup.value = true
    emailLookup.value = ''
    existingParticipantName.value = ''
    deniedIdentity.value = false
    lookupShirtSizes.value = {}
  }
  if (open) {
    // Restore draft when dialog opens
    if (loadDraft()) {
      toast({
        title: t('serverRegistration.draft.restoredTitle'),
        description: t('serverRegistration.draft.restoredDesc'),
      })
    }
  }
})

watch(() => props.retreatId, (newRetreatId) => {
  formData.value.retreatId = newRetreatId
}, { immediate: true })

const onSubmit = async () => {
  // A submit already in flight owns the dialog: a second Enviar click (or the
  // shirt banner re-armed mid-flight) would race the first one and surface the
  // loser's 409 next to the winner's success toast.
  if (isSubmitting.value) return
  isSubmitting.value = true
  try {
    await submitRegistration()
  } finally {
    isSubmitting.value = false
  }
}

const submitRegistration = async () => {
  // Clear previous errors
  for (const key in formErrors) {
    delete formErrors[key]
  }

  // Re-validate ALL steps to catch fields cleared after initial step validation
  for (let step = 1; step <= totalSteps.value - 1; step++) {
    if (!validateStep(step)) {
      currentStep.value = step
      scrollToFirstError()
      toast({
        title: t('serverRegistration.toasts.validationTitle'),
        description: t('serverRegistration.toasts.fixStepDescription', { step }),
        variant: 'destructive',
      })
      return
    }
  }

  // Step 1 validation just enforced literal true on acceptedPrivacyNotice.
  // Stamp the acceptance timestamp and re-affirm the boolean so the route validator (and audit log) get a consistent body.
  formData.value.acceptedPrivacyNotice = true
  ;(formData.value as any).acceptedPrivacyNoticeAt = new Date().toISOString()

  // If server marked as angelito, register as partial_server (sin cama/mesa).
  // Ya NO se fuerza beca: el angelito paga las comidas que indique (mealCount).
  if (props.type === 'server' && (formData.value as any).isAngelito) {
    formData.value.type = 'partial_server'

    // Validar disponibilidad: al menos un bloque, sin rangos invertidos
    const blocks = ((formData.value as any).availability ?? []) as Array<{ startTime: string; endTime: string }>
    if (!Array.isArray(blocks) || blocks.length === 0) {
      formErrors.availability = t('serverRegistration.fields.angelitoAvailability.required')
      currentStep.value = 5
      toast({
        title: t('serverRegistration.toasts.validationTitle'),
        description: t('serverRegistration.fields.angelitoAvailability.required'),
        variant: 'destructive',
      })
      return
    }
    for (const b of blocks) {
      const s = new Date(b.startTime)
      const e = new Date(b.endTime)
      if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
        formErrors.availability = t('serverRegistration.fields.angelitoAvailability.invalidRange')
        currentStep.value = 5
        toast({
          title: t('serverRegistration.toasts.validationTitle'),
          description: t('serverRegistration.fields.angelitoAvailability.invalidRange'),
          variant: 'destructive',
        })
        return
      }
    }
  }

  // For servers, make emergency contact fields optional in the final schema
  const baseSchema = participantSchema.omit({ id: true, registrationDate: true, lastUpdatedDate: true });
  const finalSchema = props.type !== 'walker'
    ? baseSchema.extend({
        emergencyContact1Name: z.string().optional(),
        emergencyContact1Relation: z.string().optional(),
        emergencyContact1CellPhone: z.string().optional(),
      })
    : baseSchema;

  const zodResult = finalSchema.safeParse(formData.value)
  if (!zodResult.success) {
    zodResult.error.errors.forEach((e) => {
      formErrors[e.path.join('.')] = localizeRegistrationIssue(e, t)
    })
    console.error('Validation Error:', zodResult.error.errors)
    toast({
      title: t('serverRegistration.toasts.validationTitle'),
      description: t('serverRegistration.toasts.reviewAllSteps'),
      variant: 'destructive',
    })
    return
  }
  const result = { data: zodResult.data as Omit<Participant, 'id' | 'registrationDate' | 'lastUpdatedDate'> }

  // Adjuntar disponibilidad cuando es angelito (fuera del schema base de Participant)
  if ((formData.value as any).isAngelito && Array.isArray((formData.value as any).availability)) {
    ;(result.data as any).availability = (formData.value as any).availability
  }

  // Tras un "no soy yo", el alta no puede adoptar una ficha ajena aunque el correo
  // coincida: el backend la rechaza en vez de sobrescribirla.
  if (deniedIdentity.value) {
    ;(result.data as any).claimExisting = false
  }

  // Para walkers: convertir tshirtSize al shirtType correspondiente en participant_shirt_size.
  // El tipo del walker es el marcado requiredForWalkers, o el primero por sortOrder.
  if (props.type === 'walker' && (result.data as any).tshirtSize) {
    const allTypes: any[] = retreatData.value?.shirtTypes || []
    const walkerType = allTypes.find((t: any) => t.requiredForWalkers) ||
      [...allTypes].sort((a: any, b: any) => a.sortOrder - b.sortOrder)[0]
    if (walkerType) {
      ;(result.data as any).shirtSizes = [{ shirtTypeId: walkerType.id, size: (result.data as any).tshirtSize }]
    }
  }

  try {
    if (isTestMode.value) {
      // Get reCAPTCHA token for bot protection
      const recaptchaToken = await getRecaptchaToken(RECAPTCHA_ACTIONS.PARTICIPANT_REGISTER)
      const dryRunResult = await participantStore.createParticipant(result.data, recaptchaToken, true)
      const warnings = dryRunResult?.warnings?.length
        ? dryRunResult.warnings.join('\n')
        : ''
      if (dryRunResult?.valid) {
        toast({
          title: 'Validación exitosa',
          // The dry run cannot ask for the mailed code: it says it will be needed.
          description: [
            warnings || 'Todos los datos son válidos. No se guardó nada en la base de datos.',
            dryRunResult?.emailProofRequired
              ? t('serverRegistration.emailProof.dryRunNotice', { email: result.data.email })
              : '',
          ].filter(Boolean).join('\n'),
        })
      } else {
        toast({
          title: 'Validación fallida',
          description: dryRunResult?.error || 'Error de validación',
          variant: 'destructive',
        })
      }
      // Keep form open — don't reset
      return
    }

    // Repetir el alta no duplica a nadie: `createParticipant` reusa la ficha
    // por correo y rechaza con 409 si ya hay registro en este retiro.
    //
    // Cada intento pide su propio token: el de reCAPTCHA v3 es de un solo uso.
    // Reusarlo rompe justo el caso que motiva el reintento — si el primer
    // intento llegó al servidor y solo se perdió la respuesta, el token ya se
    // consumió y el segundo muere con "timeout-or-duplicate" en vez de dar el
    // 409 que se lee como "ya estabas registrado".
    let emailProofTicket: string | undefined
    const createWithProof = async () => {
      const recaptchaToken = await getRecaptchaToken(RECAPTCHA_ACTIONS.PARTICIPANT_REGISTER)
      try {
        return await participantStore.createParticipant(
          emailProofTicket ? { ...result.data, emailProofTicket } : result.data,
          recaptchaToken,
        )
      } catch (error: any) {
        const emails = emailsNeedingProof(error)
        if (emails.length === 0) throw error
        const ticket = await proveEmail(emails[0])
        if (ticket === null) return null
        emailProofTicket = ticket
        return createWithProof()
      }
    }
    const created = await retryOnceOnNetworkError(createWithProof, {
      onRetry: (err) => console.warn('Registro: sin respuesta, reintentando una vez', err),
    })
    // The person went back from the code prompt: the form stays as it was.
    if (created === null) return
    successScreen.value = {
      mode: 'success',
      titleKey: 'serverRegistration.successScreen.title',
      name:
        [created?.firstName, created?.lastName].filter(Boolean).join(' ') ||
        [formData.value.firstName, formData.value.lastName].filter(Boolean).join(' '),
      folio: created?.registrationNumber ?? null,
    }
    clearDraft()
  } catch (error: any) {
    console.error('Submission error:', error)
    const retried = wasRetriedAfterNoResponse(error)
    // El 409 por correo ajeno (Regla 3) NO es "ya estabas registrado": el alta se
    // rechazó y no hay fila de esta persona en ningún lado. Contarlo con los demás
    // 409 haría que, tras un reintento nuestro, se le anunciara en tono tranquilo
    // que quedó inscrito — justo el engaño que ese aviso quiere evitar.
    const emailOwnedByOther =
      error?.response?.data?.code === 'EMAIL_BELONGS_TO_ANOTHER_PARTICIPANT'
    const alreadyRegistered = error?.response?.status === 409 && !emailOwnedByOther

    if (isUnrecordedFailure(error)) {
      reportClientError({
        context: 'participant-registration',
        message: String(error?.message ?? 'unknown'),
        status: error?.response?.status,
        retried,
      })
    }

    if (alreadyRegistered) {
      // Un 409 tras nuestro propio reintento suele significar que el primer
      // intento sí entró. Pero NO se anuncia como éxito: con un correo
      // compartido —caso real en este proyecto— la fila puede ser de otra
      // persona, y decirle "quedaste registrado" a quien no lo está lo manda
      // a un retiro sin lugar. Se dice el hecho que es cierto en los dos
      // casos, sin variante destructiva si el reintento fue nuestro, y sin
      // cerrar el formulario para no perder lo que escribió (el botón de la
      // pantalla regresa a los datos tal como estaban).
      successScreen.value = {
        mode: 'already',
        titleKey: retried
          ? 'serverRegistration.errors.alreadyRegisteredTitle'
          : 'serverRegistration.toasts.registrationFailedTitle',
        name: [formData.value.firstName, formData.value.lastName].filter(Boolean).join(' '),
        folio: null,
        description:
          serverErrorMessage(error) || t('serverRegistration.emailLookup.alreadyRegistered'),
      }
    } else {
      toast({
        title: t('serverRegistration.toasts.submissionFailedTitle'),
        description: describeRegistrationError(error),
        variant: 'destructive',
      })
    }
  }
}

/**
 * A row of the final summary. `rawLabel` marks labels that already come in the user's
 * language (the shirt type name configured for the retreat) and must not go through $t().
 */
type SummaryItem = { label: string; value?: string; rawLabel?: boolean }

const summaryData = computed<SummaryItem[]>(() => {
  const data: SummaryItem[] = [
    { label: 'serverRegistration.fields.firstName', value: formData.value.firstName },
    { label: 'serverRegistration.fields.lastName', value: formData.value.lastName },
    { label: 'serverRegistration.fields.email', value: formData.value.email },
    { label: 'serverRegistration.fields.cellPhone', value: formData.value.cellPhone },
    { label: 'serverRegistration.fields.snores', value: formData.value.snores ? 'common.yes' : 'common.no' },
    { label: 'serverRegistration.fields.hasMedication', value: formData.value.hasMedication ? 'common.yes' : 'common.no' },
    { label: 'serverRegistration.fields.hasDietaryRestrictions', value: formData.value.hasDietaryRestrictions ? 'common.yes' : 'common.no' },
  ]

  // The emergency contact is optional for servers. Built piecewise and skipped when
  // empty, otherwise the row rendered as "() -".
  const ecName = (formData.value.emergencyContact1Name ?? '').trim()
  const ecRelation = (formData.value.emergencyContact1Relation ?? '').trim()
  const ecPhone = [
    formData.value.emergencyContact1CellPhone,
    formData.value.emergencyContact1WorkPhone,
    formData.value.emergencyContact1HomePhone,
  ]
    .map((phone) => (phone ?? '').trim())
    .find(Boolean) ?? ''
  if (ecName || ecPhone || ecRelation) {
    data.push({
      label: 'serverRegistration.emergencyContact1',
      value: [ecName, ecRelation ? `(${ecRelation})` : ''].filter(Boolean).join(' ')
        + (ecPhone ? ` - ${ecPhone}` : ''),
    })
  }

  if (props.type === 'walker') {
    data.push({ label: 'walkerRegistration.fields.invitedBy', value: formData.value.invitedBy },
              { label: 'walkerRegistration.fields.tshirtSize.label', value: formData.value.tshirtSize }
    )
  } else {
    // Server sizes live in shirtSizesByType (per-retreat shirt types), not in the legacy
    // needsWhiteShirt/needsBlueShirt/needsJacket fields, which this form no longer fills
    // and which made the summary say "No necesita" every time.
    const sizesByType = ((formData.value as any).shirtSizesByType ?? {}) as Record<string, string>
    for (const t of serverShirtTypes.value) {
      const size = sizesByType[t.id]
      data.push({
        label: t.name,
        rawLabel: true,
        // With prices configured the row shows the effective price for the
        // chosen size; without them it stays the bare size (as before).
        value: !size || size === 'null' ? 'serverRegistration.fields.noSizeNeeded' : shirtSizeLabel(t, size),
      })
    }
  }

  return data
})

// Validate retreat ID on mount
onMounted(async () => {
  try {
    let response: Response

    if (props.slug) {
      response = await fetch(`${getApiUrl()}/retreats/public/slug/${props.slug}`)
    } else if (props.retreatId) {
      response = await fetch(`${getApiUrl()}/retreats/public/${props.retreatId}`)
    } else {
      throw new Error('No retreat identifier provided')
    }

    if (response.ok) {
      const retreat = await response.json()
      if (retreat && retreat.isPublic) {
        // The parish runs walker registration on its own site: hand the walker
        // over instead of rendering a second form, which would split
        // registrations across two systems and two payment instructions.
        // Servers keep registering here. The protocol check is defence in
        // depth — the write schema already rejects non-http(s) URLs, but a
        // value stored before that validation must never reach location.replace.
        // A finished retreat must show "this retreat has ended" here, not hand
        // the walker to a form for a weekend that already happened — we cannot
        // assume the parish closed theirs.
        const external = retreat.externalRegistrationUrl
        if (
          !isServerType.value &&
          !retreat.isRegistrationClosed &&
          retreat.registrationOpen !== false &&
          external &&
          /^https?:\/\//i.test(external)
        ) {
          isRedirectingExternally.value = true
          window.location.replace(external)
          return
        }
        validRetreatId.value = retreat.id
        retreatData.value = retreat
      } else {
        throw new Error('Retreat not found or not public')
      }
    } else {
      throw new Error('Retreat not found')
    }

    // Update formData with valid retreat ID
    formData.value.retreatId = validRetreatId.value
  } catch (error) {
    toast({
      title: t('common.error'),
      description: t('serverRegistration.toasts.invalidLink'),
      variant: 'destructive',
    })
  } finally {
    // Keep the form disabled while the browser navigates away, so the walker
    // cannot start filling a form that is about to be replaced.
    if (!isRedirectingExternally.value) {
      isLoading.value = false
    }
  }
})

// Expuesto para pruebas: permite validar pasos y leer/escribir el estado del
// formulario sin tener que conducir todo el flujo de UI.
defineExpose({ validateStep, formData, formErrors, retreatData, retreatCountry, currentStep, summaryData })
</script>

<template>
  <div class="relative h-screen w-full">
    <!-- Dry-run test mode banner -->
    <div v-if="isTestMode" class="fixed top-0 left-0 right-0 z-50 bg-yellow-400 text-yellow-900 text-center py-2 px-4 font-bold text-sm shadow-md">
      MODO PRUEBA — Los envíos no se guardarán en la base de datos
    </div>
    <div
      class="absolute inset-0 bg-cover bg-center"
      :class="{ 'pt-10': isTestMode }"
      style="background-image: url('/header_bck.png');"
    >
    
    <div class="relative z-10 flex flex-col items-center justify-center h-full text-white text-center px-4" >
      <div class="absolute top-4 right-4">
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="icon" class="text-white hover:bg-white/20 rounded-full">
              <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                <circle cx="4" cy="10" r="2" />
                <circle cx="10" cy="10" r="2" />
                <circle cx="16" cy="10" r="2" />
              </svg>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem @click="switchLocale('es')" :class="{ 'font-bold': locale === 'es' }">
              Espa&#241;ol
            </DropdownMenuItem>
            <DropdownMenuItem @click="switchLocale('en')" :class="{ 'font-bold': locale === 'en' }">
              English
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div v-if="isRegistrationClosed" class="bg-black/20 backdrop-blur-sm rounded-2xl p-8 max-w-2xl mx-auto border border-white/10 shadow-2xl">
        <div class="w-20 h-20 mx-auto mb-6 bg-white/10 rounded-full flex items-center justify-center">
          <svg class="w-10 h-10 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
          </svg>
        </div>
        <h1 class="text-3xl md:text-4xl font-bold mb-4">{{ $t('serverRegistration.retreatClosed.title') }}</h1>
        <p class="text-lg md:text-xl opacity-90">{{ $t('serverRegistration.retreatClosed.description') }}</p>
      </div>
      <div v-else-if="isRegistrationNotOpen" class="bg-black/20 backdrop-blur-sm rounded-2xl p-8 max-w-2xl mx-auto border border-white/10 shadow-2xl">
        <div class="w-20 h-20 mx-auto mb-6 bg-white/10 rounded-full flex items-center justify-center">
          <svg class="w-10 h-10 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>
          </svg>
        </div>
        <h1 class="text-3xl md:text-4xl font-bold mb-4">{{ $t('walkerRegistration.registrationNotOpen.title') }}</h1>
        <p class="text-lg md:text-xl opacity-90 mb-4">{{ $t('walkerRegistration.registrationNotOpen.description') }}</p>
        <p v-if="retreatData?.startDate" class="text-xl font-semibold text-yellow-200">{{ formatDateRange(retreatData) }}</p>
      </div>
      <div v-else class="bg-black/20 backdrop-blur-sm rounded-2xl p-8 max-w-2xl mx-auto border border-white/10 shadow-2xl">
        <div class="mb-6">
          <div class="w-20 h-20 mx-auto mb-6 bg-white/10 rounded-full flex items-center justify-center">
            <svg class="w-10 h-10 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"></path>
            </svg>
          </div>
          <h1 class="text-4xl md:text-5xl font-bold mb-4">{{ $t( props.type === 'walker' ? 'walkerRegistration.landing.title' : 'serverRegistration.landing.title') }}</h1>
          <p v-if="retreatData?.parish" class="text-2xl md:text-3xl font-semibold mb-3 text-yellow-200">{{ retreatData.parish }}</p>
          <p class="text-lg md:text-xl mb-6 opacity-90">{{ $t( props.type === 'walker' ? 'walkerRegistration.landing.subtitle' : 'serverRegistration.landing.subtitle') }}</p>
        </div>

        <div v-if="props.type === 'walker'" class="mb-8 space-y-4">
          <div class="flex items-center justify-center space-x-3 mb-6">
            <svg class="w-6 h-6 text-yellow-300" fill="currentColor" viewBox="0 0 20 20">
              <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/>
            </svg>
            <span class="text-lg font-medium">Transforma tu vida</span>
          </div>
          <div class="flex items-center justify-center space-x-3 mb-6">
            <svg class="w-6 h-6 text-green-300" fill="currentColor" viewBox="0 0 20 20">
              <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"/>
            </svg>
            <span class="text-lg font-medium">Encuentra tu propósito</span>
          </div>
          <div class="flex items-center justify-center space-x-3">
            <svg class="w-6 h-6 text-blue-300" fill="currentColor" viewBox="0 0 20 20">
              <path d="M13 6a3 3 0 11-6 0 3 3 0 016 0zM18 8a2 2 0 11-4 0 2 2 0 014 0zM14 15a4 4 0 00-8 0v3h8v-3zM6 8a2 2 0 11-4 0 2 2 0 014 0zM16 18v-3a5.972 5.972 0 00-.75-2.906A3.005 3.005 0 0119 15v3h-3zM4.75 12.094A5.973 5.973 0 004 15v3H1v-3a3 3 0 013.75-2.906z"/>
            </svg>
            <span class="text-lg font-medium">Construye amistades para siempre</span>
          </div>
        </div>

        <div class="space-y-4">
          <Dialog v-model:open="isDialogOpen">
            <DialogTrigger as-child>
              <Button size="lg" class="bg-white text-black hover:bg-gray-100 font-semibold text-lg px-8 py-3 rounded-full transition-all duration-300 transform hover:scale-105 shadow-lg" :disabled="isLoading">
                <span v-if="isLoading" class="flex items-center space-x-2">
                  <svg class="animate-spin h-5 w-5 text-black" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  <span>Cargando...</span>
                </span>
                <span v-else class="flex items-center space-x-2">
                  {{ $t('serverRegistration.landing.cta') }}
                  <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 8l4 4m0 0l-4 4m4-4H3"></path>
                  </svg>
                </span>
              </Button>
            </DialogTrigger>
        <DialogContent class="sm:max-w-[680px] md:max-w-[760px] max-h-[92vh] flex flex-col overflow-hidden p-4 sm:p-6">
          <!-- Success / already-registered screen: persistente y con folio. El
               caminante debe poder saber —y demostrar— que su registro quedó. -->
          <template v-if="successScreen">
            <div class="py-10 px-4 flex flex-col items-center justify-center text-center space-y-5">
              <div
                class="w-20 h-20 rounded-full flex items-center justify-center animate-[bounceIn_0.5s_ease-out]"
                :class="successScreen.mode === 'success' ? 'bg-green-100 dark:bg-green-900/30' : 'bg-amber-100 dark:bg-amber-900/30'"
              >
                <svg v-if="successScreen.mode === 'success'" class="w-10 h-10 text-green-600 dark:text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" />
                </svg>
                <svg v-else class="w-10 h-10 text-amber-600 dark:text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h2 class="text-2xl font-bold text-foreground">{{ $t(successScreen.titleKey) }}</h2>
              <p v-if="successScreen.name" class="text-lg font-medium text-foreground">{{ successScreen.name }}</p>
              <p v-if="retreatData?.parish" class="text-sm text-muted-foreground">{{ retreatData.parish }} · {{ formatDateRange(retreatData) }}</p>

              <div
                v-if="successScreen.mode === 'success' && successScreen.folio != null"
                class="rounded-xl border bg-muted/40 px-8 py-4 space-y-1"
                data-testid="registration-success-folio"
              >
                <p class="text-xs uppercase tracking-wide text-muted-foreground">{{ $t('serverRegistration.successScreen.folioLabel') }}</p>
                <p class="text-4xl font-bold font-mono tabular-nums text-foreground">{{ folioCode }}</p>
              </div>
              <p v-if="successScreen.mode === 'success'" class="text-sm text-muted-foreground max-w-md">
                {{ $t('serverRegistration.successScreen.folioHint') }}
              </p>
              <p v-else class="text-sm text-muted-foreground max-w-md whitespace-pre-line">
                {{ successScreen.description || $t('serverRegistration.successScreen.alreadyHint') }}
              </p>

              <div class="flex flex-col-reverse sm:flex-row gap-3 pt-2">
                <template v-if="successScreen.mode === 'success'">
                  <Button variant="outline" size="lg" @click="registerAnotherFromSuccess">
                    {{ $t('serverRegistration.successScreen.registerAnother') }}
                  </Button>
                  <Button size="lg" @click="closeSuccessScreen">
                    {{ $t('serverRegistration.successScreen.done') }}
                  </Button>
                </template>
                <Button v-else size="lg" @click="successScreen = null">
                  {{ $t('serverRegistration.successScreen.backToForm') }}
                </Button>
              </div>
            </div>
          </template>

          <!-- Email Lookup Step (for server types) -->
          <template v-else-if="showEmailLookup">
            <DialogHeader>
              <DialogTitle>{{ $t('serverRegistration.emailLookup.title') }}</DialogTitle>
              <DialogDescription>{{ $t('serverRegistration.emailLookup.description') }}</DialogDescription>
            </DialogHeader>
            <div class="px-2 py-6 sm:px-6">
              <div class="flex items-center gap-3 rounded-lg border bg-muted/40 p-4">
                <div class="shrink-0">
                  <svg class="w-5 h-5 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </div>
                <Input
                  id="email-lookup"
                  v-model="emailLookup"
                  type="email"
                  class="border-0 bg-transparent shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 text-base p-0 h-auto"
                  :placeholder="$t('serverRegistration.emailLookup.placeholder')"
                  @keyup.enter="handleEmailLookup"
                />
              </div>
            </div>
            <DialogFooter class="gap-2 sm:gap-0">
              <Button variant="ghost" @click="skipEmailLookup" :disabled="isSearching" class="text-muted-foreground">
                {{ $t('serverRegistration.emailLookup.skip') }}
              </Button>
              <Button @click="handleEmailLookup" :disabled="isSearching || !emailLookup.includes('@')">
                <svg v-if="isSearching" class="animate-spin h-4 w-4 mr-2" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                  <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                <svg v-else class="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                {{ $t('serverRegistration.emailLookup.search') }}
              </Button>
            </DialogFooter>
          </template>

          <!-- Confirm Identity Screen -->
          <template v-else-if="existingParticipantName">
            <div class="flex-1 overflow-y-auto overflow-x-hidden min-h-0 py-6 px-4 sm:px-6 flex flex-col items-center text-center space-y-6">
              <!-- Avatar circle with initials -->
              <div class="w-24 h-24 rounded-full bg-primary/10 border-2 border-primary/20 flex items-center justify-center shrink-0">
                <span class="text-3xl font-bold text-primary">
                  {{ existingParticipantName.split(' ').map((n: string) => n[0]).slice(0, 2).join('').toUpperCase() }}
                </span>
              </div>

              <!-- Name and question -->
              <div class="space-y-2">
                <h2 class="text-2xl font-bold text-foreground">
                  {{ $t('serverRegistration.emailLookup.confirmIdentity') }}
                </h2>
                <p class="text-lg text-muted-foreground max-w-md">
                  {{ $t('serverRegistration.emailLookup.confirmMessage', { name: existingParticipantName }) }}
                </p>
              </div>

              <!-- Email shown as context -->
              <div class="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-muted text-sm text-muted-foreground">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
                {{ emailLookup }}
              </div>

              <!-- Angelito toggle for server email-lookup flow -->
              <button
                v-if="props.type === 'server'"
                type="button"
                class="w-full max-w-md flex items-start gap-3 rounded-lg border p-3 text-left transition-all"
                :class="formData.isAngelito
                  ? 'border-purple-400 bg-purple-100 dark:border-purple-600 dark:bg-purple-950'
                  : 'border-purple-200 bg-purple-50 hover:bg-purple-100/70 dark:border-purple-800 dark:bg-purple-950/50'"
                @click="formData.isAngelito = !formData.isAngelito"
              >
                <div
                  class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 mt-0.5 transition-colors"
                  :class="formData.isAngelito
                    ? 'border-purple-600 bg-purple-600 text-white'
                    : 'border-purple-300 bg-white dark:bg-purple-950'"
                >
                  <svg v-if="formData.isAngelito" class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <div class="space-y-0.5 flex-1">
                  <div class="font-medium text-sm">{{ $t('serverRegistration.fields.isAngelito') }}</div>
                  <p class="text-xs text-muted-foreground">{{ $t('serverRegistration.fields.isAngelitoHint') }}</p>
                </div>
              </button>

              <!-- Editor de disponibilidad cuando se marca como angelito -->
              <div
                v-if="props.type === 'server' && formData.isAngelito"
                class="w-full text-left rounded-lg border border-purple-200 bg-purple-50/40 dark:border-purple-800 dark:bg-purple-950/20 p-3 space-y-2"
              >
                <div>
                  <Label class="block text-sm font-medium">
                    {{ $t('serverRegistration.fields.angelitoAvailability.title') }}
                  </Label>
                  <p class="text-xs text-muted-foreground mt-0.5">
                    {{ $t('serverRegistration.fields.angelitoAvailability.hint') }}
                  </p>
                </div>
                <AngelitoAvailabilityEditor
                  v-model="formData.availability"
                  :min-date="retreatData?.startDate"
                  :max-date="retreatData?.endDate"
                />

                <!-- Nº de comidas del angelito (solo si el retiro cobra comidas) -->
                <div v-if="mealChargesEnabled" class="space-y-1 pt-2 border-t border-purple-200 dark:border-purple-800">
                  <Label for="lookup-mealCount" class="block text-sm font-medium">
                    {{ $t('serverRegistration.fields.mealCount') }}
                  </Label>
                  <p class="text-xs text-muted-foreground">
                    {{ $t('serverRegistration.fields.mealCountHint') }}
                  </p>
                  <Input
                    id="lookup-mealCount"
                    type="number"
                    min="0"
                    class="max-w-[8rem]"
                    v-model.number="formData.mealCount"
                  />
                </div>
              </div>

              <!-- Comida del viernes para servidores (solo si el retiro cobra comidas) -->
              <div
                v-if="props.type === 'server' && !formData.isAngelito && mealChargesEnabled"
                class="w-full max-w-md flex items-start gap-3 rounded-lg border p-3 text-left"
              >
                <Checkbox
                  id="lookup-takesFridayMeal"
                  :model-value="!!formData.takesFridayMeal"
                  @update:model-value="(v: boolean) => (formData.takesFridayMeal = v)"
                />
                <div class="space-y-0.5">
                  <Label for="lookup-takesFridayMeal" class="font-medium text-sm">
                    {{ $t('serverRegistration.fields.takesFridayMeal') }}
                  </Label>
                  <p class="text-xs text-muted-foreground">
                    {{ $t('serverRegistration.fields.takesFridayMealHint') }}
                  </p>
                </div>
              </div>

              <!-- Shirt size selectors in lookup confirm flow -->
              <div v-if="props.type === 'server' && serverShirtTypes.length > 0" class="w-full max-w-md text-left space-y-3 border-t pt-4">
                <p class="text-sm font-medium">{{ $t('serverRegistration.fields.shirtsAskTitle') }}</p>
                <p class="text-xs text-muted-foreground">{{ $t('serverRegistration.fields.shirtsAskHint') }}</p>
                <div v-for="t in serverShirtTypes" :key="t.id">
                  <Label :for="`lookup-shirt-${t.id}`">{{ t.name }}</Label>
                  <Select
                    :model-value="lookupShirtSizes[t.id] ?? 'null'"
                    @update:model-value="(v: any) => (lookupShirtSizes[t.id] = v)"
                  >
                    <SelectTrigger :id="`lookup-shirt-${t.id}`">
                      <SelectValue :placeholder="$t('serverRegistration.fields.shirtSizePlaceholder')" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="null">{{ $t('serverRegistration.fields.noSizeNeeded') }}</SelectItem>
                      <SelectItem
                        v-for="s in (t.availableSizes && t.availableSizes.length > 0 ? t.availableSizes : ['M','L','XL','XXL'])"
                        :key="s"
                        :value="s"
                      >{{ s }}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <!-- Shirts: submitting with no size is rarely a conscious choice -->
            <div v-if="shirtConfirmSource === 'lookup'" class="shrink-0 border-t pt-4 px-4 sm:px-6 text-left">
              <ShirtConfirmBanner :disabled="isConfirming" @confirm="confirmNoShirtNeeded" @back="backToShirtSelection" />
            </div>

            <!-- Footer fijo: botones siempre visibles aunque el contenido scrollee -->
            <div class="shrink-0 border-t pt-4 px-4 sm:px-6 flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
              <Button
                variant="outline"
                size="lg"
                @click="handleDenyIdentity"
                :disabled="isConfirming"
                class="sm:min-w-[180px]"
              >
                {{ $t('serverRegistration.emailLookup.denyButton') }}
              </Button>
              <Button
                size="lg"
                @click="attemptConfirmIdentity"
                :disabled="isConfirming"
                class="sm:min-w-[180px]"
              >
                <svg v-if="isConfirming" class="animate-spin h-4 w-4 mr-2" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                  <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                <svg v-else class="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
                </svg>
                {{ $t('serverRegistration.emailLookup.confirmButton') }}
              </Button>
            </div>
          </template>

          <!-- Regular Form Steps -->
          <template v-else>
            <DialogHeader class="space-y-3 shrink-0">
              <div class="flex items-start justify-between gap-3">
                <div class="flex-1 min-w-0">
                  <DialogTitle class="flex flex-wrap items-center gap-2 text-lg">
                    {{ $t( props.type === 'walker' ? 'walkerRegistration.title' : 'serverRegistration.title') }}
                    <span v-if="retreatData?.parish" class="rounded-full bg-primary/10 text-primary text-xs font-semibold px-2.5 py-0.5">{{ retreatData.parish }}</span>
                  </DialogTitle>
                  <DialogDescription class="mt-1">
                    {{ stepLabels[currentStep - 1] }}
                  </DialogDescription>
                </div>
                <span class="shrink-0 rounded-full border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                  {{ currentStep }} / {{ totalSteps }}
                </span>
              </div>

              <!-- Progress bar -->
              <div class="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div class="h-full bg-primary transition-all duration-300 ease-out" :style="{ width: progressPercent + '%' }" />
              </div>

              <!-- Step indicator dots (clickable for completed steps) -->
              <div class="flex items-center justify-between gap-1 px-1">
                <button
                  v-for="(label, idx) in stepLabels"
                  :key="idx"
                  type="button"
                  class="group flex flex-col items-center gap-1 flex-1 min-w-0 cursor-pointer disabled:cursor-not-allowed"
                  :disabled="!(idx + 1 === currentStep || idx + 1 < currentStep || completedSteps.has(idx))"
                  @click="goToStep(idx + 1)"
                >
                  <div
                    class="flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold transition-colors"
                    :class="[
                      currentStep === idx + 1
                        ? 'border-primary bg-primary text-primary-foreground'
                        : completedSteps.has(idx + 1) || idx + 1 < currentStep
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-muted-foreground/30 bg-background text-muted-foreground',
                    ]"
                  >
                    <svg v-if="(completedSteps.has(idx + 1) || idx + 1 < currentStep) && currentStep !== idx + 1" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" />
                    </svg>
                    <span v-else>{{ idx + 1 }}</span>
                  </div>
                  <span class="hidden sm:block text-[10px] truncate w-full text-center" :class="currentStep === idx + 1 ? 'text-foreground font-medium' : 'text-muted-foreground'">
                    {{ label }}
                  </span>
                </button>
              </div>
            </DialogHeader>

            <div class="flex-1 overflow-y-auto overflow-x-hidden min-h-0 px-1 sm:px-2 py-4" data-registration-step>
              <transition name="step-fade" mode="out-in">
                <div :key="currentStep">
                  <Step1PersonalInfo v-if="currentStep === 1" v-model="formData" :errors="formErrors" />
                  <Step2AddressInfo v-else-if="currentStep === 2" v-model="formData" :errors="formErrors" />
                  <Step3ServiceInfo v-else-if="currentStep === 3" v-model="formData" :errors="formErrors" :type="(props.type as 'walker' | 'server' | 'partial_server' | 'waiting')" />
                  <Step4EmergencyContact v-else-if="currentStep === 4" v-model="formData" :errors="formErrors" :type="(props.type as 'walker' | 'server')" />
                  <Step5OtherInfo v-else-if="currentStep === 5 && props.type === 'walker'" v-model="formData" :errors="formErrors" :showPickupInfo="retreatData?.flyer_options?.showPickupInfo ?? true" :shirt-types="retreatData?.shirtTypes" />
                  <Step5ServerInfo v-else-if="currentStep === 5 && props.type === 'server'" v-model="formData" :errors="formErrors" :shirt-types="retreatData?.shirtTypes" :retreat-start-date="retreatData?.startDate" :retreat-end-date="retreatData?.endDate" :meal-charges-enabled="mealChargesEnabled" />

                  <!-- Step 6: Summary -->
                  <div v-else-if="currentStep === totalSteps">
                    <div v-if="isTestMode" class="mb-4 rounded-lg border border-yellow-400 bg-yellow-50 dark:bg-yellow-900/20 p-4 text-yellow-800 dark:text-yellow-200 text-sm">
                      <strong>MODO PRUEBA:</strong> Al enviar, solo se validarán los datos. No se creará ningún registro ni se enviará correo de confirmación.
                    </div>
                    <Card>
                      <CardHeader>
                        <CardTitle>{{ $t('serverRegistration.summary.title') }}</CardTitle>
                        <CardDescription>{{ $t('serverRegistration.summary.description') }}</CardDescription>
                      </CardHeader>
                      <CardContent class="space-y-2">
                        <div v-for="(item, idx) in summaryData" :key="`${idx}-${item.label}`" class="flex flex-wrap gap-2 justify-between border-b pb-1.5 last:border-0">
                          <span class="font-medium text-muted-foreground text-sm">{{ item.rawLabel ? item.label : $t(item.label) }}</span>
                          <span class="text-sm">{{ item.value?.includes('Registration.') || item.value?.includes('common.') ? $t(item.value) : item.value }}</span>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                </div>
              </transition>
            </div>
            <!-- Shirts: submitting with no size is rarely a conscious choice -->
            <div v-if="shirtConfirmSource === 'form'" class="shrink-0 border-t pt-4 px-1 sm:px-2">
              <ShirtConfirmBanner :disabled="isSubmitting" @confirm="confirmNoShirtNeeded" @back="backToShirtSelection" />
            </div>

            <DialogFooter class="gap-2 sm:gap-0 shrink-0 border-t pt-4">
              <Button variant="outline" @click="prevStep" v-if="currentStep > 1 || isServerType">
                <svg class="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7" />
                </svg>
                {{ $t('common.previous') }}
              </Button>
              <Button @click="nextStep" v-if="currentStep < totalSteps">
                {{ $t('common.next') }}
                <svg class="w-4 h-4 ml-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
                </svg>
              </Button>
              <Button @click="attemptSubmit" :disabled="isSubmitting" v-if="currentStep === totalSteps" class="bg-green-600 hover:bg-green-700">
                <svg class="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
                </svg>
                {{ $t('common.submit') }}
              </Button>
            </DialogFooter>
          </template>
        </DialogContent>
        </Dialog>
      </div>
      </div>
    </div>
    </div>
    <EmailProofDialog
      v-if="emailProof"
      :email="emailProof.email"
      @verified="closeEmailProof($event)"
      @cancel="closeEmailProof(null)"
    />
  </div>
</template>

<style scoped>
.step-fade-enter-active,
.step-fade-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}
.step-fade-enter-from {
  opacity: 0;
  transform: translateX(8px);
}
.step-fade-leave-to {
  opacity: 0;
  transform: translateX(-8px);
}
</style>