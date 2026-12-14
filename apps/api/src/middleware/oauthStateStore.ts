import crypto from 'crypto';
import type { Request } from 'express';
import { config } from '../config';

const TEN_MINUTES = 10 * 60 * 1000;
// Both the start of the flow and the provider's redirect back live under it.
const COOKIE_PATH = '/api/auth/google';
const COOKIE_NAME = 'emaus.oauth_state';

/**
 * OAuth state and PKCE verifier kept in a dedicated cookie instead of the
 * session.
 *
 * The session cookie is SameSite=Strict, and the identity provider's redirect
 * back is a cross-site navigation: the browser withholds the session cookie
 * there, so passport's session store would never find the state and every
 * sign-in would fail. This cookie is SameSite=Lax on purpose — a top-level GET
 * redirect is exactly what Lax allows — and carries nothing else: a one-time
 * handle, the verifier and an expiry, signed with the session secret. Without
 * a state bound to the browser, anyone could make a victim's browser finish
 * the attacker's own sign-in (login CSRF).
 */
const sign = (payload: string) =>
	crypto.createHmac('sha256', config.session.secret).update(`oauth-state:${payload}`).digest('base64url');

const parse = (cookie: string | undefined) => {
	if (!cookie) return null;
	const dot = cookie.lastIndexOf('.');
	if (dot <= 0) return null;
	const payload = cookie.slice(0, dot);
	const given = Buffer.from(cookie.slice(dot + 1));
	const expected = Buffer.from(sign(payload));
	if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
	try {
		const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
		return typeof data?.handle === 'string' && typeof data.exp === 'number' ? data : null;
	} catch {
		return null;
	}
};

const readCookie = (req: Request): string | undefined => {
	const header = req.headers.cookie;
	if (!header) return undefined;
	for (const part of header.split(';')) {
		const [name, ...rest] = part.trim().split('=');
		if (name === COOKIE_NAME) return decodeURIComponent(rest.join('='));
	}
	return undefined;
};

const setCookie = (req: Request, value: string) => {
	req.res!.cookie(COOKIE_NAME, value, {
		path: COOKIE_PATH,
		httpOnly: true,
		secure: config.env === 'production',
		sameSite: 'lax',
		maxAge: TEN_MINUTES,
	});
};

const clearCookie = (req: Request) => {
	req.res!.clearCookie(COOKIE_NAME, { path: COOKIE_PATH });
};

type StoreCallback = (err: Error | null, state?: string) => void;
type VerifyCallback = (err: Error | null, ok: boolean | string, info?: unknown) => void;

export const oauthStateStore = {
	// (req, verifier, state, meta, done): passport picks this arity when PKCE is on.
	store(req: Request, verifier: string, _state: unknown, _meta: unknown, done: StoreCallback) {
		const handle = crypto.randomBytes(24).toString('base64url');
		const payload = Buffer.from(
			JSON.stringify({ handle, code_verifier: verifier, exp: Date.now() + TEN_MINUTES }),
			'utf8',
		).toString('base64url');
		setCookie(req, `${payload}.${sign(payload)}`);
		done(null, handle);
	},

	// (req, providedState, meta, done): `done(err, ok, stateOrInfo)`; a string `ok` is the verifier.
	verify(req: Request, providedState: string, _meta: unknown, done: VerifyCallback) {
		// One attempt consumes it, whatever the outcome.
		clearCookie(req);
		const data = parse(readCookie(req));
		if (!data || data.exp < Date.now() || typeof data.code_verifier !== 'string') {
			return done(null, false, { message: 'Invalid authorization request state.' });
		}
		if (data.handle !== providedState) {
			return done(null, false, { message: 'Invalid authorization request state.' });
		}
		return done(null, data.code_verifier);
	},
};
