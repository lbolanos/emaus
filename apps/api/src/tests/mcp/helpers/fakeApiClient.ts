import { ApiError } from '../../../mcp/apiClient';

/** Test double for the loopback client (plan §8): records calls, returns canned values. */
export interface RecordedCall {
	method: string;
	path: string;
	body?: unknown;
	query?: Record<string, any>;
	opts?: any;
}

export function fakeApiClient(responses: Record<string, any> = {}) {
	const calls: RecordedCall[] = [];
	const failRoutes = new Map<string, () => never>();
	const api = {
		calls,
		failWithRoute: (p: string, err: () => never) => failRoutes.set(p, err),
		async get(path: string, query?: Record<string, any>) {
			calls.push({ method: 'GET', path, query });
			const fail = failRoutes.get(path);
			if (fail) throw fail();
			return responses[`${path}`] ?? [];
		},
		async post(path: string, body?: unknown, opts?: any) {
			calls.push({ method: 'POST', path, body, opts });
			const fail = failRoutes.get(path);
			if (fail) throw fail();
			return responses[`${path}`] ?? { ok: true };
		},
		async put(path: string, body?: unknown, opts?: any) {
			calls.push({ method: 'PUT', path, body, opts });
			const fail = failRoutes.get(path);
			if (fail) throw fail();
			return responses[`${path}`] ?? { ok: true };
		},
		async patch(path: string, body?: unknown, opts?: any) {
			calls.push({ method: 'PATCH', path, body, opts });
			const fail = failRoutes.get(path);
			if (fail) throw fail();
			return responses[`${path}`] ?? { ok: true };
		},
		async delete(path: string, opts?: any) {
			calls.push({ method: 'DELETE', path, opts });
			const fail = failRoutes.get(path);
			if (fail) throw fail();
			return responses[`${path}`] ?? { ok: true };
		},
		failWith: new Map<string, ApiError>(),
	};
	return api;
}

export type FakeApi = ReturnType<typeof fakeApiClient>;

/** Runs a tool through its declared handler (the same wrapper server.ts applies minus sanitize). */
export async function runTool(def: any, input: unknown, api: FakeApi): Promise<any> {
	const input2 = def.input.parse?.(input ?? {}) ?? input;
	return def.handler(input2, api);
}

export { createApiClient, ApiError };
