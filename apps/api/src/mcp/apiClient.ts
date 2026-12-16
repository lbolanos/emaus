import { config } from '../config';
import { LOOPBACK_HEADER, loopbackProof } from './loopback';

/**
 * Loopback HTTP client for MCP tools (plan §4.3). Tools never import domain
 * services: they call the same REST routes the web uses, with the caller's
 * bearer token — so authorization, validation, sensitive-field filtering,
 * audit and realtime are the web's own, by construction (spec D2).
 */
export class ApiError extends Error {
	constructor(
		public status: number,
		message: string,
		/** `error` of the REST body when it carries one (a refusal of the assistant, a rate limit). */
		public code?: string,
	) {
		super(message);
		this.name = 'ApiError';
	}
}

export interface ApiClient {
	get<T = any>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T>;
	post<T = any>(path: string, body?: unknown): Promise<T>;
	put<T = any>(path: string, body?: unknown): Promise<T>;
	patch<T = any>(path: string, body?: unknown): Promise<T>;
	delete<T = any>(path: string): Promise<T>;
}

/** What a route is made of: the segments the tools write and the ids `idSchema` lets through. */
const SEGMENT = /^[A-Za-z0-9_-]*$/;

/** Past this the tool gives up instead of holding the call open (plan §4.3). */
const TIMEOUT_MS = 15_000;

export function createApiClient(rawToken: string, opts?: { baseUrl?: string; forwardedFor?: string }): ApiClient {
	const base = opts?.baseUrl ?? `http://127.0.0.1:${process.env.PORT || 3084}/api`;

	const build = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, query?: Record<string, any>) => {
		// Path guard. Ids come from LLM arguments, and a '.', a '%', a '\' or a
		// '?' inside one would reach another route with the user's token: the
		// URL parser unfolds `%2e` and reads '\' as '/'. The tool schemas refuse
		// such ids; this is the second lock, so a new tool cannot forget it.
		if (!path.startsWith('/') || path.length > 512 || !path.split('/').every((segment) => SEGMENT.test(segment))) {
			throw new ApiError(400, 'Ruta de API inválida');
		}
		const url = new URL(base + path);
		if (query) {
			for (const [k, v] of Object.entries(query)) {
				if (v !== undefined) url.searchParams.set(k, String(v));
			}
		}
		// What the REST sees as `req.originalUrl`: the proof is bound to it.
		const address = `${url.pathname}${url.search}`;
		const headers: Record<string, string> = {
			Authorization: `Bearer ${rawToken}`,
			'Content-Type': 'application/json',
			Accept: 'application/json',
			[LOOPBACK_HEADER]: loopbackProof(`${method} ${address}`),
		};
		if (opts?.forwardedFor) headers['X-Forwarded-For'] = opts.forwardedFor;
		return { url: url.toString(), headers };
	};
	const run = async (url: string, headers: Record<string, string>, init?: RequestInit) => {
		let response: Response;
		try {
			response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
		} catch (error) {
			if ((error as Error)?.name === 'TimeoutError') {
				throw new ApiError(504, 'El API tardó demasiado en responder');
			}
			throw error;
		}
		const text = await response.text();
		let body: any = undefined;
		try {
			body = text ? JSON.parse(text) : undefined;
		} catch {
			body = text;
		}
		if (!response.ok) {
			const message =
				typeof body?.message === 'string'
					? body.message
					: typeof body === 'string' && body
						? body
						: `Error ${response.status}`;
			throw new ApiError(
				response.status,
				message,
				typeof body?.error === 'string' ? body.error : undefined,
			);
		}
		return body;
	};
	return {
		get: async (path, query) => {
			const { url, headers } = build('GET', path, query);
			return run(url, headers);
		},
		post: async (path, requestBody) => {
			const { url, headers } = build('POST', path);
			return run(url, headers, { method: 'POST', body: JSON.stringify(requestBody ?? {}) });
		},
		put: async (path, requestBody) => {
			const { url, headers } = build('PUT', path);
			return run(url, headers, { method: 'PUT', body: JSON.stringify(requestBody ?? {}) });
		},
		patch: async (path, requestBody) => {
			const { url, headers } = build('PATCH', path);
			return run(url, headers, { method: 'PATCH', body: JSON.stringify(requestBody ?? {}) });
		},
		delete: async (path) => {
			const { url, headers } = build('DELETE', path);
			return run(url, headers, { method: 'DELETE' });
		},
	};
}

/** Public URL of the MCP endpoint, from config (spec R1/R2). */
export const mcpPublicUrl = () => config.mcp.publicUrl;
