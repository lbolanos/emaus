<template>
	<div class="container mx-auto p-6">
		<div class="mb-6">
			<h1 class="text-2xl font-bold text-gray-900">{{ t('mcpAccess.title') }}</h1>
			<p class="text-gray-600 mt-2">{{ t('mcpAccess.description') }}</p>
		</div>

		<!-- The status could not be loaded: say so instead of showing an empty page -->
		<div v-if="loadFailed" role="alert" class="max-w-2xl bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-800">
			{{ t('mcpAccess.errors.load') }}
		</div>

		<!-- Installed but switched off: an empty state, not an error -->
		<div v-else-if="disabled" class="max-w-2xl bg-gray-50 border border-gray-200 rounded-lg p-4 text-sm text-gray-700">
			{{ t('mcpAccess.notEnabled') }}
		</div>

		<!-- Not eligible (A1) -->
		<div v-else-if="!eligible" class="max-w-2xl bg-yellow-50 border border-yellow-200 rounded-lg p-4 text-sm text-yellow-800">
			{{ t('mcpAccess.notEligible') }}
		</div>

		<template v-else>
			<!-- Create / revoke failures: visible, not only in the console -->
			<div v-if="actionError" role="alert" class="max-w-2xl bg-red-50 border border-red-200 rounded-lg p-4 mb-6 text-sm text-red-800">
				{{ actionError }}
			</div>

			<!-- Connect instructions -->
			<div class="max-w-2xl bg-white rounded-lg shadow-md border border-gray-200 p-6 mb-6">
				<h2 class="font-semibold text-gray-900 mb-2">{{ t('mcpAccess.connect.title') }}</h2>
				<div class="flex items-center gap-2">
					<code class="flex-1 bg-gray-50 border border-gray-200 rounded px-3 py-2 text-sm break-all">{{ mcpUrl }}</code>
					<button
						type="button"
						class="px-3 py-2 text-sm border border-gray-200 rounded hover:bg-gray-50"
						@click="copyUrl"
					>
						{{ copiedUrl ? t('mcpAccess.copied') : t('mcpAccess.copy') }}
					</button>
				</div>
				<p class="text-sm text-gray-600 mt-2">{{ t('mcpAccess.connect.how') }}</p>
			</div>

			<!-- Retreats someone refused the assistant for: said here, so a refusal inside Claude is understood -->
			<div v-if="blockedRetreats.length > 0" class="max-w-2xl bg-yellow-50 border border-yellow-200 rounded-lg p-4 mb-6 text-sm text-yellow-900">
				<p class="font-medium">{{ t('mcpAccess.blocked.title') }}</p>
				<ul class="list-disc pl-5 mt-1">
					<li v-for="retreat in blockedRetreats" :key="retreat.id">
						{{
							retreat.aiAssistantRefusals === 1
								? t('mcpAccess.blocked.itemOne', { parish: retreat.parish, count: 1 })
								: t('mcpAccess.blocked.item', { parish: retreat.parish, count: retreat.aiAssistantRefusals })
						}}
					</li>
				</ul>
				<p class="mt-1 text-yellow-800">{{ t('mcpAccess.blocked.hint') }}</p>
			</div>

			<!-- Create token -->
			<div class="max-w-2xl bg-white rounded-lg shadow-md border border-gray-200 p-6 mb-6">
				<h2 class="font-semibold text-gray-900 mb-2">{{ t('mcpAccess.create.title') }}</h2>
				<div class="space-y-3">
					<div>
						<Label for="mcp-token-name">{{ t('mcpAccess.create.name') }}</Label>
						<Input id="mcp-token-name" v-model="newName" :placeholder="t('mcpAccess.create.namePlaceholder')" />
					</div>
					<div class="flex items-center gap-4">
						<label class="flex items-center gap-2 text-sm">
							<input type="radio" :value="false" v-model="newWrite" />
							{{ t('mcpAccess.create.readOnly') }}
						</label>
						<label class="flex items-center gap-2 text-sm">
							<input type="radio" :value="true" v-model="newWrite" />
							{{ t('mcpAccess.create.readWrite') }}
						</label>
					</div>
					<div class="flex items-center gap-4 text-sm">
						<label class="flex items-center gap-2">
							<input type="radio" :value="30" v-model="newDays" />
							{{ t('mcpAccess.create.30days') }}
						</label>
						<label class="flex items-center gap-2">
							<input type="radio" :value="90" v-model="newDays" />
							{{ t('mcpAccess.create.90days') }}
						</label>
					</div>
					<p class="text-xs text-gray-500">{{ t('mcpAccess.create.warning') }}</p>
					<div class="rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
						<p class="font-medium text-gray-900">{{ t('mcpAccess.create.ruleTitle') }}</p>
						<ol class="list-decimal pl-5 mt-1 space-y-1">
							<li>{{ t('mcpAccess.create.rule1') }}</li>
							<li>{{ t('mcpAccess.create.rule2') }}</li>
							<li>{{ t('mcpAccess.create.rule3') }}</li>
							<li>{{ t('mcpAccess.create.rule4') }}</li>
						</ol>
					</div>
					<label class="flex items-start gap-2 text-sm">
						<input v-model="ruleAccepted" type="checkbox" class="mt-0.5" />
						{{ t('mcpAccess.create.acceptRule') }}
					</label>
					<button
						type="button"
						class="px-4 py-2 bg-primary text-primary-foreground rounded text-sm disabled:opacity-50"
						:disabled="!newName.trim() || !ruleAccepted || creating"
						@click="create"
					>
						{{ creating ? t('mcpAccess.create.creating') : t('mcpAccess.create.submit') }}
					</button>

					<!-- Token shown once -->
					<div v-if="newToken" class="bg-green-50 border border-green-200 rounded p-3 space-y-2">
						<p class="text-sm font-medium text-green-900">{{ t('mcpAccess.create.shownOnce') }}</p>
						<code class="block bg-white border border-green-300 rounded px-2 py-1 text-xs break-all">{{ newToken }}</code>
						<button
							type="button"
							class="px-3 py-1 text-xs border border-green-300 rounded hover:bg-green-100"
							@click="copyToken"
						>
							{{ copiedToken ? t('mcpAccess.copied') : t('mcpAccess.copy') }}
						</button>
						<p class="text-xs text-green-800">{{ t('mcpAccess.create.hideHint') }}</p>
					</div>
				</div>
			</div>

			<!-- Token list -->
			<div class="max-w-2xl bg-white rounded-lg shadow-md border border-gray-200 p-6">
				<h2 class="font-semibold text-gray-900 mb-3">{{ t('mcpAccess.list.title') }}</h2>
				<p v-if="tokens.length === 0" class="text-sm text-gray-500">{{ t('mcpAccess.list.empty') }}</p>
				<ul v-else class="divide-y divide-gray-100">
					<li v-for="token in tokens" :key="token.id" class="py-3 flex items-center justify-between gap-4">
						<div class="min-w-0">
							<p class="text-sm font-medium text-gray-900">
								{{ token.name }}
								<span v-if="token.revokedAt" class="ml-2 text-xs text-red-600">{{ t('mcpAccess.list.revoked') }}</span>
							</p>
							<p class="text-xs text-gray-500">
								{{ token.tokenPrefix }}… · {{ t('mcpAccess.list.expires') }} {{ formatDate(token.expiresAt) }}
								<template v-if="token.lastUsedAt"> · {{ t('mcpAccess.list.lastUsed') }} {{ formatDate(token.lastUsedAt) }}</template>
							</p>
						</div>
						<button
							v-if="!token.revokedAt"
							type="button"
							class="px-3 py-1 text-xs border border-red-200 text-red-700 rounded hover:bg-red-50 shrink-0"
							@click="confirmRevokeId = token.id"
						>
							{{ t('mcpAccess.list.revoke') }}
						</button>
					</li>
				</ul>
			</div>

			<!-- Revoke confirmation -->
			<div v-if="confirmRevokeId" class="fixed inset-0 bg-black/40 flex items-center justify-center z-50" @click.self="confirmRevokeId = null">
				<div class="bg-white rounded-lg p-6 max-w-sm w-full mx-4">
					<p class="text-sm text-gray-900 mb-4">{{ t('mcpAccess.list.revokeConfirm') }}</p>
					<div class="flex justify-end gap-2">
						<button type="button" class="px-3 py-2 text-sm border rounded" @click="confirmRevokeId = null">
							{{ t('mcpAccess.list.cancel') }}
						</button>
						<button type="button" class="px-3 py-2 text-sm bg-red-600 text-white rounded" @click="revoke">
							{{ t('mcpAccess.list.revoke') }}
						</button>
					</div>
				</div>
			</div>
		</template>
	</div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Input } from '@repo/ui';
import { Label } from '@repo/ui';
import {
	getMcpStatus,
	getMcpTokens,
	getMcpBlockedRetreats,
	createMcpToken,
	revokeMcpToken,
	type McpTokenRecord,
} from '@/services/mcpApi';

const { t } = useI18n();

const eligible = ref(true);
const mcpUrl = ref('');
const tokens = ref<McpTokenRecord[]>([]);
const blockedRetreats = ref<Array<{ id: string; parish: string; aiAssistantRefusals: number }>>([]);
const newName = ref('');
const newWrite = ref(false);
const newDays = ref<30 | 90>(30);
// Every token is created on its own acceptance of the usage rule (A9).
const ruleAccepted = ref(false);
const creating = ref(false);
const newToken = ref('');
const copiedUrl = ref(false);
const copiedToken = ref(false);
const confirmRevokeId = ref<string | null>(null);
// Shown in the page: a failure that is only logged to the console leaves the
// user with a button that "does nothing" (cap reached, network error, …).
const actionError = ref('');
const loadFailed = ref(false);
// The menu entry is listed for every admin whatever the flag says: with the
// MCP off the page says so instead of offering tokens that cannot work.
const disabled = ref(false);

function formatDate(value: string): string {
	try {
		return new Date(value).toLocaleDateString('es-MX', { dateStyle: 'medium' });
	} catch {
		return value;
	}
}

async function load() {
	try {
		const status = await getMcpStatus();
		loadFailed.value = false;
		eligible.value = status.eligible;
		disabled.value = !status.enabled;
		if (disabled.value) return;
		mcpUrl.value = status.mcpUrl;
		if (eligible.value) {
			tokens.value = await getMcpTokens();
			// A courtesy listing: failing to get it must not turn the page into
			// a "could not load" error.
			try {
				blockedRetreats.value = await getMcpBlockedRetreats();
			} catch {
				blockedRetreats.value = [];
			}
		}
	} catch {
		// Not "not eligible": the server could not be asked.
		loadFailed.value = true;
	}
}

function copyUrl() {
	navigator.clipboard.writeText(mcpUrl.value);
	copiedUrl.value = true;
	setTimeout(() => (copiedUrl.value = false), 2000);
}

function copyToken() {
	navigator.clipboard.writeText(newToken.value);
	copiedToken.value = true;
	setTimeout(() => (copiedToken.value = false), 2000);
}

async function create() {
	creating.value = true;
	newToken.value = '';
	actionError.value = '';
	try {
		const { token } = await createMcpToken(newName.value.trim(), newWrite.value, newDays.value, ruleAccepted.value);
		newToken.value = token;
		newName.value = '';
		ruleAccepted.value = false;
		tokens.value = await getMcpTokens();
	} catch (error: any) {
		actionError.value = error?.response?.data?.message ?? t('mcpAccess.errors.create');
	} finally {
		creating.value = false;
	}
}

async function revoke() {
	const id = confirmRevokeId.value;
	if (!id) return;
	confirmRevokeId.value = null;
	actionError.value = '';
	try {
		await revokeMcpToken(id);
	} catch {
		actionError.value = t('mcpAccess.errors.revoke');
	}
	// Reload either way, so the list reflects what the server actually holds.
	try {
		tokens.value = await getMcpTokens();
	} catch {
		/* the list stays as it was; the action error above is shown */
	}
}

onMounted(load);
</script>
