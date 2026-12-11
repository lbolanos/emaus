import { config } from '../config';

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
	) {
		super(message);
		this.name = 'ApiError';
	}
}

export interface WriteOpts {
	/** Sent as Idempotency-Key when the target route supports it. */
	idempotencyKey?: string;
}

export interface ApiClient {
	get<T = any>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T>;
	post<T = any>(path: string, body?: unknown, opts?: WriteOpts): Promise<T>;
	put<T = any>(path: string, body?: unknown, opts?: WriteOpts): Promise<T>;
	patch<T = any>(path: string, body?: unknown, opts?: WriteOpts): Promise<T>;
	delete<T = any>(path: string, opts?: WriteOpts): Promise<T>;
}

export function createApiClient(rawToken: string, opts?: { baseUrl?: string; forwardedFor?: string }): ApiClient {
	const base = opts?.baseUrl ?? `http://127.0.0.1:${process.env.PORT || 3084}/api`;
	const build = (path: string, query?: Record<string, any>, extra?: Record<string, string>) => {
		// Path guard (specs/mcp-server): los IDs de las tools vienen de
		// argumentos del LLM — un id con '/', '..' o un path absoluto
		// reescribiría el endpoint destino (path traversal hacia otras rutas
		// del API con el token del usuario). Exigir ruta relativa simple.
		if (!path.startsWith('/') || path.includes('..') || /https?:/i.test(path)) {
			throw new ApiError(400, 'Ruta de API inválida');
		}
		const url = new URL(base + path);
		if (query) {
			for (const [k, v] of Object.entries(query)) {
				if (v !== undefined) url.searchParams.set(k, String(v));
			}
		}
		const headers: Record<string, string> = {
			Authorization: `Bearer ${rawToken}`,
			'Content-Type': 'application/json',
			Accept: 'application/json',
		};
		if (opts?.forwardedFor) headers['X-Forwarded-For'] = opts.forwardedFor;
		if (extra) Object.assign(headers, extra);
		return { url: url.toString(), headers };
	};
	const run = async (url: string, headers: Record<string, string>, init?: RequestInit) => {
		const response = await fetch(url, { ...init, headers });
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
			throw new ApiError(response.status, message);
		}
		return body;
	};
	return {
		get: async (path, query) => {
			const { url, headers } = build(path, query);
			return run(url, headers);
		},
		post: async (path, requestBody, wOpts) => {
			const { url, headers } = build(path, undefined, wOpts?.idempotencyKey ? { 'Idempotency-Key': wOpts.idempotencyKey } : undefined);
			return run(url, headers, { method: 'POST', body: JSON.stringify(requestBody ?? {}) });
		},
		put: async (path, requestBody, wOpts) => {
			const { url, headers } = build(path, undefined, wOpts?.idempotencyKey ? { 'Idempotency-Key': wOpts.idempotencyKey } : undefined);
			return run(url, headers, { method: 'PUT', body: JSON.stringify(requestBody ?? {}) });
		},
		patch: async (path, requestBody, wOpts) => {
			const { url, headers } = build(path, undefined, wOpts?.idempotencyKey ? { 'Idempotency-Key': wOpts.idempotencyKey } : undefined);
			return run(url, headers, { method: 'PATCH', body: JSON.stringify(requestBody ?? {}) });
		},
		delete: async (path, wOpts) => {
			const { url, headers } = build(path, undefined, wOpts?.idempotencyKey ? { 'Idempotency-Key': wOpts.idempotencyKey } : undefined);
			return run(url, headers, { method: 'DELETE' });
		},
	};
}

/** Public URL of the MCP endpoint, from config (spec R1/R2). */
export const mcpPublicUrl = () => config.mcp.publicUrl;
