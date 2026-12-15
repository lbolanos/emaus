/**
 * reCAPTCHA v3 Service
 *
 * Provides a wrapper around Google reCAPTCHA v3 for bot protection
 * on public forms (newsletter subscription, community join requests, etc.)
 */

import type { App } from 'vue';
import { getRecaptchaSiteKey as getRuntimeRecaptchaSiteKey } from '@/config/runtimeConfig';

/**
 * Get the reCAPTCHA site key from runtime config (supports both build-time and runtime injection)
 * Wrapped in a function to allow testing
 */
function getRecaptchaSiteKey(): string {
	return getRuntimeRecaptchaSiteKey() || import.meta.env.VITE_RECAPTCHA_SITE_KEY || '';
}

// Track if script is loaded
let scriptLoaded = false;
let loadPromise: Promise<void> | null = null;

/**
 * Load the reCAPTCHA script dynamically
 */
function loadRecaptchaScript(): Promise<void> {
	if (scriptLoaded) {
		return Promise.resolve();
	}

	if (loadPromise) {
		return loadPromise;
	}

	loadPromise = new Promise((resolve, reject) => {
		// Check if already loaded
		if ((window as any).grecaptcha) {
			scriptLoaded = true;
			resolve();
			return;
		}

		// Create script element
		const script = document.createElement('script');
		script.src = `https://www.google.com/recaptcha/api.js?render=${getRecaptchaSiteKey()}`;
		script.async = true;
		script.defer = true;

		script.onload = () => {
			// Wait for grecaptcha to be ready
			(window as any).grecaptcha.ready(() => {
				scriptLoaded = true;
				resolve();
			});
		};

		script.onerror = () => {
			reject(new Error('Failed to load reCAPTCHA script'));
		};

		document.head.appendChild(script);
	});

	return loadPromise;
}

/**
 * Check if reCAPTCHA is properly configured
 */
export function isRecaptchaConfigured(): boolean {
	const configured =
		!!getRecaptchaSiteKey() && getRecaptchaSiteKey() !== 'YOUR_RECAPTCHA_V3_SITE_KEY_HERE';
	return configured;
}

/** Tags whose focus means the visitor is about to submit something. */
const FORM_FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Fetch the script the first time the visitor focuses a form field.
 *
 * Google's script is ~0.8 MB (decoded) and it used to be preloaded on boot, so
 * every page paid for it — including the ones with no form at all (terms,
 * privacy notice, the projected minute-by-minute). On a phone that competes
 * with the app's own bundle for parse time and memory.
 *
 * Focusing a field happens seconds before a submit, which is plenty for the
 * script to arrive, so nobody waits longer than before; and a visitor who only
 * reads never downloads it. `getRecaptchaToken` awaits the same cached promise,
 * so a submit that somehow beats this still works.
 */
function warmOnFirstFieldFocus(): void {
	if (typeof document === 'undefined') return;

	const onFocusIn = (event: Event) => {
		const target = event.target as HTMLElement | null;
		if (!target || !FORM_FIELD_TAGS.has(target.tagName)) return;
		document.removeEventListener('focusin', onFocusIn, true);
		loadRecaptchaScript().catch(() => {
			// Silent fail — the script is retried when the first token is requested.
		});
	};

	document.addEventListener('focusin', onFocusIn, true);
}

/**
 * Fetch the script now, for screens whose only action is a submit.
 *
 * `warmOnFirstFieldFocus` covers a form: you focus a field seconds before
 * pressing the button. But a screen where the visitor arrives and taps straight
 * away — accepting an invitation, marking attendance from a list — has no focus
 * to hook, and `getRecaptchaToken` would fetch ~0.8 MB with the tap already
 * made. Those call this on mount instead.
 */
export function warmRecaptcha(): void {
	if (!isRecaptchaConfigured()) {
		return;
	}

	loadRecaptchaScript().catch(() => {
		// Silent fail — the script is retried when the first token is requested.
	});
}

/**
 * Plugin to install reCAPTCHA in the Vue app
 */
export function installRecaptcha(app: App): void {
	void app;
	if (!isRecaptchaConfigured()) {
		return;
	}

	warmOnFirstFieldFocus();
}

/**
 * Get a reCAPTCHA token for the specified action
 *
 * @param action - The action name for this token request (e.g., 'subscribe', 'join_community')
 * @returns The reCAPTCHA token, or empty string if not configured
 */
export async function getRecaptchaToken(action: string): Promise<string> {
	if (!isRecaptchaConfigured()) {
		return '';
	}

	try {
		// Ensure script is loaded
		await loadRecaptchaScript();

		const grecaptcha = (window as any).grecaptcha;

		if (!grecaptcha) {
			return '';
		}

		// Execute reCAPTCHA
		const token = await grecaptcha.execute(getRecaptchaSiteKey(), { action });

		if (!token) {
			return '';
		}

		return token;
	} catch (error) {
		return '';
	}
}

/**
 * Available reCAPTCHA action names
 * Use these constants for consistency across the application
 */
export const RECAPTCHA_ACTIONS = {
	NEWSLETTER_SUBSCRIBE: 'newsletter_subscribe',
	COMMUNITY_JOIN: 'community_join',
	PUBLIC_CONTACT: 'public_contact',
	LOGIN: 'login',
	PASSWORD_RESET_REQUEST: 'password_reset_request',
	PASSWORD_RESET: 'password_reset',
	USER_REGISTER: 'user_register',
	PARTICIPANT_REGISTER: 'participant_register',
	INVITATION_ACCEPT: 'invitation_accept',
	COMMUNITY_INVITATION_ACCEPT: 'community_invitation_accept',
	PUBLIC_ATTENDANCE_TOGGLE: 'public_attendance_toggle',
	PARTICIPANT_EMAIL_CHECK: 'participant_email_check',
	PARTICIPANT_EMAIL_PROOF_REQUEST: 'participant_email_proof_request',
	PARTICIPANT_EMAIL_PROOF_VERIFY: 'participant_email_proof_verify',
	SANTISIMO_SIGNUP: 'santisimo_signup',
	COMMUNITY_REGISTER: 'community_register',
} as const;
