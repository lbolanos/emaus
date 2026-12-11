import { api } from './api';

/**
 * MCP personal access tokens (specs/mcp-server, D3-a). Functions for the
 * «Acceso desde Claude» settings view. All through the central api service
 * (CSRF + cookies handled there).
 */
export interface McpStatus {
	enabled: boolean;
	eligible: boolean;
	mcpUrl: string;
}

export interface McpTokenRecord {
	id: string;
	name: string;
	tokenPrefix: string;
	scopes: string[];
	expiresAt: string;
	revokedAt: string | null;
	lastUsedAt: string | null;
	createdAt: string;
}

export interface McpCreateResponse {
	token: string;
	record: McpTokenRecord;
}

export const getMcpStatus = async (): Promise<McpStatus> => {
	const response = await api.get('/api-tokens/status');
	return response.data;
};

export const getMcpTokens = async (): Promise<McpTokenRecord[]> => {
	const response = await api.get('/api-tokens');
	return response.data;
};

export const createMcpToken = async (
	name: string,
	write: boolean,
	days: 30 | 90,
): Promise<McpCreateResponse> => {
	const response = await api.post('/api-tokens', { name, write, days });
	return response.data;
};

export const revokeMcpToken = async (id: string): Promise<void> => {
	await api.delete(`/api-tokens/${id}`);
};

export const getMcpWhoami = async (): Promise<{
	user: { id: string; displayName: string | null; email: string | null };
	globalRoles: string[];
	retreats: Array<{ retreatId: string; role: string }>;
	permissions: string[];
}> => {
	const response = await api.get('/api-tokens/whoami');
	return response.data;
};
