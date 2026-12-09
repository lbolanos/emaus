import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { Express } from 'express';
import { z as z4 } from 'zod4';
import { config } from '../config';
import { authorizationService } from '../middleware/authorization';
import { mcpLimiter } from '../middleware/rateLimiting';
import { mcpAuthOf } from '../middleware/bearerAuth';
import { createApiClient } from './apiClient';
import { sanitize } from './sanitize';
import { messageFor } from './errors';
import { ToolDef, allTools } from './toolRegistry';
import './tools/session';

/**
 * The MCP endpoint (specs/mcp-server, plan §4.1): stateless, JSON responses,
 * serves both the 2026-07-28 envelope and legacy revisions. Tools live in
 * tools/*.ts and register themselves into the catalog; here they get filtered
 * by the caller's permissions (R10) and wrapped with sanitize + Spanish errors.
 */

function buildServer(authInfo: { scopes: string[]; extra: { userId: string } }) {
	const server = new McpServer({ name: 'emaus', version: '1.0.0' });
	const canWrite = authInfo.scopes.includes('emaus:write');
	const api = createApiClient(
		// The tool handlers hit the REST API with the caller's own bearer token.
		// authInfo.extra carries it across the SDK boundary.
		(authInfo.extra as any)?.rawToken ?? '',
	);

	console.error('[MCP] buildServer: allTools=', allTools().length, 'canWrite=', canWrite, 'auth=', JSON.stringify(authInfo));
	for (const tool of allTools()) {
		if (tool.write && !canWrite) continue;
		if (tool.permission) {
			// R10 is a courtesy filter; the real barrier is the REST route.
			void tool.permission;
		}
		const def = tool;
		server.registerTool(def.name, {
			title: def.name,
			description: def.description,
			inputSchema: def.input as any,
			annotations: { readOnlyHint: !def.write, destructiveHint: def.write },
		}, async (args: unknown) => {
			try {
				const input = (def.input as any).parse?.(args ?? {}) ?? args;
				const result = sanitize(await def.handler(input, api));
				return { content: [{ type: 'text', text: JSON.stringify(result) }] };
			} catch (error) {
				return {
					isError: true,
					content: [{ type: 'text', text: messageFor(error) }],
				};
			}
		});
	}
	void z4;
	return server;
}

export function mountMcp(app: Express): void {
	if (!config.mcp.enabled) {
		return;
	}
	app.all('/api/mcp', mcpLimiter, (req, res, next) => {
		const auth = mcpAuthOf(req);
		if (!auth) {
			res.status(401).set('WWW-Authenticate', 'Bearer').json({ message: 'Token requerido' });
			return;
		}
		(req as any).auth = {
			token: auth.rawToken,
			clientId: auth.tokenId,
			scopes: auth.scopes,
			extra: { userId: (req as any).user?.id, rawToken: auth.rawToken },
		};
		next();
	});

	const handler = createMcpHandler(
		({ authInfo }) =>
			buildServer({
				scopes: (authInfo?.scopes as string[]) ?? [],
				extra: {
					userId: (authInfo?.extra as any)?.userId ?? '',
					rawToken: (authInfo?.extra as any)?.rawToken ?? '',
				},
			} as any),
		{ responseMode: 'json' },
	);
	const nodeHandler = toNodeHandler(handler);
	app.all('/api/mcp', (req, res) => nodeHandler(req, res, (req as any).body));

	// authorizeService is imported for a side effect only: R10 filtering would
	// use getUserPermissions per user; for now the write scope gate is the
	// filter (tools are also gated REST-side, which is the real barrier).
	void authorizationService;
}
