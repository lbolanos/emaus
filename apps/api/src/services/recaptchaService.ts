/**
 * reCAPTCHA v3 Validation Service
 *
 * Provides server-side validation for Google reCAPTCHA v3 tokens
 * to protect public forms from bots and abuse.
 */

interface RecaptchaVerificationResponse {
	success: boolean;
	challenge_ts?: string;
	hostname?: string;
	score?: number;
	action?: string;
	'error-codes'?: string[];
}

interface RecaptchaVerifyOptions {
	/**
	 * Minimum score threshold (0.0 - 1.0)
	 * For v3, typically 0.5 is a good threshold
	 */
	minScore?: number;
	/**
	 * Expected hostname, always enforced. Without it, the token's hostname is
	 * checked against `allowedRecaptchaHostnames()`, observed until enforcing.
	 */
	hostname?: string;
	/**
	 * The action the web minted the token for (`RECAPTCHA_ACTIONS` in
	 * `@repo/types`). A token minted for another form does not count here.
	 */
	action?: string;
}

/**
 * The sites a token may come from: `RECAPTCHA_ALLOWED_HOSTNAMES` (comma list)
 * when set, else the host of `FRONTEND_URL` and its `www.` twin. Empty when
 * neither is set, and then the hostname is not checked.
 */
export function allowedRecaptchaHostnames(): string[] {
	const explicit = (process.env.RECAPTCHA_ALLOWED_HOSTNAMES || '')
		.split(',')
		.map((host) => host.trim().toLowerCase())
		.filter(Boolean);
	if (explicit.length) return explicit;
	try {
		const host = new URL(process.env.FRONTEND_URL || '').hostname.toLowerCase();
		if (!host) return [];
		const bare = host.startsWith('www.') ? host.slice(4) : host;
		return [bare, `www.${bare}`];
	} catch {
		return [];
	}
}

/**
 * Round 5 (M2): a token is only good for the form and the site it was minted
 * on. The first deploy observes — it logs a mismatch and accepts the token —
 * because a wrong pairing would refuse every public registration at once;
 * `RECAPTCHA_ENFORCE_CONTEXT=true` turns the check into a refusal once the
 * production logs show no mismatch.
 */
const enforcesContext = (): boolean => process.env.RECAPTCHA_ENFORCE_CONTEXT === 'true';

/**
 * Resolve a reCAPTCHA minimum-score threshold from an environment variable so
 * thresholds can be tuned in production without a redeploy.
 *
 * Returns `fallback` when the variable is missing, empty, or not a finite
 * number within [0, 1]; invalid values are warned about and ignored.
 */
export function resolveMinScore(envVarName: string, fallback: number): number {
	const raw = process.env[envVarName];
	if (raw === undefined || raw.trim() === '') {
		return fallback;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
		console.warn(
			`⚠️  ${envVarName}="${raw}" no es un score reCAPTCHA válido (0.0-1.0); usando ${fallback}`,
		);
		return fallback;
	}
	return parsed;
}

export class RecaptchaService {
	private verifyUrl = 'https://www.google.com/recaptcha/api/siteverify';

	private getSecretKey(): string {
		return process.env.RECAPTCHA_SECRET_KEY || '';
	}

	constructor() {
		// Constructor silently validates configuration
	}

	/**
	 * Verify a reCAPTCHA token
	 *
	 * @param token - The reCAPTCHA token from the client
	 * @param options - Optional validation parameters
	 * @returns Promise that resolves to true if the token is valid
	 */
	async verifyToken(
		token: string | undefined,
		options: RecaptchaVerifyOptions = {},
	): Promise<{ valid: boolean; error?: string; score?: number }> {
		const secretKey = this.getSecretKey();

		// Skip verification in development environment (but not in test)
		if (process.env.NODE_ENV === 'development') {
			return { valid: true };
		}

		// If no secret key is configured or a placeholder key is used, skip verification.
		// IMPORTANT: Do NOT blindly bypass for keys starting with '6Lf_' — that prefix
		// matches real Google test keys AND could match production keys.
		if (!secretKey || secretKey === 'YOUR_RECAPTCHA_V3_SECRET_KEY_HERE') {
			// Round 5 (M2): in production a missing key used to switch the check off
			// for every public form without a sound. It now refuses instead.
			if (process.env.NODE_ENV === 'production') {
				console.error('reCAPTCHA secret key not configured in production — refusing the request');
				return { valid: false, error: 'reCAPTCHA configuration error' };
			}
			console.warn('⚠️  reCAPTCHA secret key not configured — skipping verification');
			return { valid: true };
		}

		// If no token was provided (but secret key is configured), fail validation
		if (!token || token.trim() === '') {
			return {
				valid: false,
				error: 'reCAPTCHA token is required',
			};
		}

		try {
			// Make request to Google's verification API
			const response = await fetch(this.verifyUrl, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: new URLSearchParams({
					secret: secretKey,
					response: token,
				}),
			});

			const data: RecaptchaVerificationResponse = await response.json();

			// Check if verification was successful
			if (!data.success) {
				const errorCodes = data['error-codes'] || [];

				// FAIL CLOSED: a misconfigured secret must be fixed, not silently bypassed
				if (errorCodes.includes('invalid-input-secret')) {
					console.error('reCAPTCHA invalid-input-secret: check RECAPTCHA_SECRET_KEY env var');
					return { valid: false, error: 'reCAPTCHA configuration error' };
				}

				return {
					valid: false,
					error: `reCAPTCHA verification failed: ${errorCodes.join(', ')}`,
				};
			}

			// Check score threshold. When the caller doesn't specify one, fall back to the
			// RECAPTCHA_MIN_SCORE env var (default 0.5) so it can be tuned without a redeploy.
			const minScore = options.minScore ?? resolveMinScore('RECAPTCHA_MIN_SCORE', 0.5);
			if (data.score !== undefined && data.score < minScore) {
				return {
					valid: false,
					error: `reCAPTCHA score too low (${data.score.toFixed(2)} < ${minScore})`,
					score: data.score,
				};
			}

			// A hostname the caller names is always enforced.
			if (options.hostname && data.hostname !== options.hostname) {
				return {
					valid: false,
					error: `reCAPTCHA hostname mismatch`,
				};
			}

			// The form and the site the token was minted for (round 5, M2).
			const mismatches: string[] = [];
			if (options.action && data.action !== options.action) {
				mismatches.push(`action "${data.action ?? ''}" instead of "${options.action}"`);
			}
			const hosts = options.hostname ? [] : allowedRecaptchaHostnames();
			const tokenHost = (data.hostname || '').toLowerCase();
			if (hosts.length && !hosts.includes(tokenHost)) {
				mismatches.push(`hostname "${tokenHost}" not in ${hosts.join(', ')}`);
			}
			if (mismatches.length) {
				if (enforcesContext()) {
					return { valid: false, error: 'reCAPTCHA token was not issued for this form' };
				}
				console.warn(`[recaptcha] token context mismatch (observed, not enforced): ${mismatches.join('; ')}`);
			}

			// Return success with score if available
			return {
				valid: true,
				score: data.score,
			};
		} catch (error) {
			return {
				valid: false,
				error: 'Failed to verify reCAPTCHA token',
			};
		}
	}

	/**
	 * Middleware helper to verify reCAPTCHA token in a request
	 * Returns an error response if validation fails, otherwise calls next()
	 */
	static createVerifyMiddleware(options?: RecaptchaVerifyOptions) {
		const service = new RecaptchaService();

		return async (req: any, res: any, next: any) => {
			const token = req.body?.recaptchaToken || req.headers['x-recaptcha-token'];

			const result = await service.verifyToken(token, options);

			if (!result.valid) {
				return res.status(400).json({
					message: result.error || 'reCAPTCHA verification failed',
				});
			}

			// Optionally attach score to request for logging/analysis
			if (result.score !== undefined) {
				req.recaptchaScore = result.score;
			}

			next();
		};
	}
}

export default RecaptchaService;
