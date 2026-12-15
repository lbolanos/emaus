<script setup lang="ts">
/**
 * Round 5, B1: registering over a record that already carries the email takes
 * proof that the email is one's own. Asks for the one-time code the API mailed
 * to that address and hands back the ticket a verified code is exchanged for.
 *
 * The caller keeps its request and sends it again with the ticket: nothing is
 * written on either side until it does.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	Input,
	Label,
} from '@repo/ui'
import { requestEmailProofCode, verifyEmailProofCode } from '@/services/api'
import { isNetworkError, serverErrorMessage } from '@/services/apiError'
import { getRecaptchaToken, RECAPTCHA_ACTIONS } from '@/services/recaptcha'

const props = defineProps<{ email: string }>()
const emit = defineEmits<{ verified: [ticket: string]; cancel: [] }>()

const { t } = useI18n()

// Each code asked for is a mail in that mailbox, and both the mailbox and the
// connection have a budget. Waiting a little before asking again keeps an
// impatient tap from spending it.
const RESEND_COOLDOWN_SECONDS = 30

const status = ref<'requesting' | 'entering' | 'verifying' | 'sendFailed'>('requesting')
const code = ref('')
const error = ref('')
const cooldown = ref(0)
let cooldownTimer: ReturnType<typeof setInterval> | null = null

// The field keeps what the person typed —a code pasted from a mail app comes
// with spaces or dashes— and only its digits are counted and sent.
const digits = computed(() => code.value.replace(/\D/g, ''))
const complete = computed(() => digits.value.length === 6)
const busy = computed(() => status.value === 'requesting' || status.value === 'verifying')
const canResend = computed(() => !busy.value && cooldown.value === 0)

const onUpdateOpen = (open: boolean) => {
	if (!open) emit('cancel')
}

const stopCooldown = () => {
	if (cooldownTimer) {
		clearInterval(cooldownTimer)
		cooldownTimer = null
	}
}

const startCooldown = () => {
	stopCooldown()
	cooldown.value = RESEND_COOLDOWN_SECONDS
	cooldownTimer = setInterval(() => {
		cooldown.value -= 1
		if (cooldown.value <= 0) stopCooldown()
	}, 1000)
}

onBeforeUnmount(stopCooldown)

/** What went wrong, in the person's words. */
const describeError = (err: any): string => {
	const serverCode = err?.response?.data?.error
	if (err?.response?.status === 429) {
		return serverErrorMessage(err) || t('serverRegistration.emailProof.errors.serverError')
	}
	if (serverCode === 'EMAIL_PROOF_SEND_FAILED') return t('serverRegistration.emailProof.errors.sendFailed')
	if (serverCode === 'EMAIL_PROOF_CODE_INVALID') return t('serverRegistration.emailProof.errors.invalidCode')
	if (serverCode === 'EMAIL_PROOF_CODE_EXPIRED') return t('serverRegistration.emailProof.errors.expiredCode')
	if (isNetworkError(err)) return t('serverRegistration.errors.connectionLost')
	if (/recaptcha/i.test(serverErrorMessage(err) ?? '')) return t('serverRegistration.emailProof.errors.recaptcha')
	return serverErrorMessage(err) || t('serverRegistration.emailProof.errors.serverError')
}

const requestCode = async () => {
	status.value = 'requesting'
	error.value = ''
	code.value = ''
	const recaptchaToken = await getRecaptchaToken(RECAPTCHA_ACTIONS.PARTICIPANT_EMAIL_PROOF_REQUEST)
	try {
		const result = await requestEmailProofCode(props.email, recaptchaToken || undefined)
		if (!result.required) {
			// No record to protect after all: there is nothing for the code to prove.
			emit('verified', '')
			return
		}
		status.value = 'entering'
		startCooldown()
	} catch (err) {
		status.value = 'sendFailed'
		error.value = describeError(err)
	}
}

const verify = async () => {
	if (!complete.value || busy.value) return
	status.value = 'verifying'
	error.value = ''
	const recaptchaToken = await getRecaptchaToken(RECAPTCHA_ACTIONS.PARTICIPANT_EMAIL_PROOF_VERIFY)
	try {
		const result = await verifyEmailProofCode(props.email, digits.value, recaptchaToken || undefined)
		emit('verified', result.ticket)
	} catch (err) {
		// What was typed did not work: the field starts over.
		code.value = ''
		status.value = 'entering'
		error.value = describeError(err)
	}
}

// Rendered only while it is open, so the code is asked for as it appears.
requestCode()
</script>

<template>
	<Dialog :open="true" @update:open="onUpdateOpen">
		<DialogContent class="sm:max-w-md" data-testid="email-proof-dialog">
			<DialogHeader>
				<DialogTitle>{{ t('serverRegistration.emailProof.title') }}</DialogTitle>
				<DialogDescription>
					{{ t('serverRegistration.emailProof.description', { email }) }}
				</DialogDescription>
			</DialogHeader>
			<form class="space-y-4" @submit.prevent="verify">
				<div class="space-y-2">
					<Label for="email-proof-code">{{ t('serverRegistration.emailProof.codeLabel') }}</Label>
					<Input
						id="email-proof-code"
						v-model="code"
						inputmode="numeric"
						autocomplete="one-time-code"
						autocapitalize="off"
						spellcheck="false"
						class="text-center text-2xl font-mono tracking-[0.4em]"
						:class="{ 'text-destructive': error }"
						:disabled="busy"
						data-testid="email-proof-code"
					/>
				</div>
				<p v-if="error" role="alert" class="text-sm text-destructive" data-testid="email-proof-error">
					{{ error }}
				</p>
				<p v-else-if="status === 'requesting'" class="text-sm text-muted-foreground" aria-live="polite">
					{{ t('serverRegistration.emailProof.sending') }}
				</p>
				<p class="text-xs text-muted-foreground">{{ t('serverRegistration.emailProof.hint') }}</p>
				<DialogFooter class="gap-2 sm:gap-0">
					<Button type="button" variant="ghost" :disabled="busy" @click="emit('cancel')">
						{{ t('serverRegistration.emailProof.back') }}
					</Button>
					<Button type="button" variant="outline" :disabled="!canResend" @click="requestCode">
						{{ cooldown > 0
							? t('serverRegistration.emailProof.resendIn', { seconds: cooldown })
							: t('serverRegistration.emailProof.resend') }}
					</Button>
					<Button type="submit" :disabled="busy || !complete" data-testid="email-proof-verify">
						{{ status === 'verifying'
							? t('serverRegistration.emailProof.verifying')
							: t('serverRegistration.emailProof.verify') }}
					</Button>
				</DialogFooter>
			</form>
		</DialogContent>
	</Dialog>
</template>
