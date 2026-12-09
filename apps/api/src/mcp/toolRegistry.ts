import { z } from 'zod4';

/** The registry entry every MCP tool declares (plan §4.2). */
export interface ToolDef<I = any> {
	/** snake_case, unique across the catalog. */
	name: string;
	/** Spanish; states what it returns and when to use it. */
	description: string;
	/** zod4 object schema — every field carries .describe() in Spanish. */
	input: z.ZodType<I>;
	/**
	 * The permission of the REST route the tool invokes (plan.md §5). null
	 * only for tools without a REST counterpart (whoami).
	 */
	permission: string | null;
	/** Write tools demand the emaus:write scope (R8). */
	write: boolean;
	handler: (input: I, api: any) => Promise<unknown>;
}

export function defineTool<I>(def: ToolDef<I>): ToolDef<I> {
	return def;
}

const registry: ToolDef[] = [];

/** Registers into the catalog (called by each tools/*.ts module). */
export function registerTool(def: ToolDef): void {
	registry.push(def);
}

export function allTools(): ToolDef[] {
	return registry;
}
