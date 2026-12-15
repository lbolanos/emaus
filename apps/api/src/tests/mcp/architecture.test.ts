import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod4';
import { ID_PATTERN, allTools } from '../../mcp/toolRegistry';
// The catalog as the server loads it: tools register themselves on import.
import '../../mcp/tools';

/**
 * Architecture guard (plan §8): the MCP tool layer never imports domain
 * internals, tool names are unique snake_case, write tools always declare a
 * permission, and every id a tool accepts is an idSchema.
 */
const MCP_DIR = path.join(__dirname, '../../../src/mcp');

describe('mcp architecture (M1.7)', () => {
	it('every id a tool accepts is an idSchema: nothing that could reshape a route', () => {
		// A tool puts its ids straight into the path it calls. Without the
		// pattern a '%2e%2e' or a '\' inside one reached another route with the
		// user's token (see mcp/boundary.setup.test.ts).
		const offenders: string[] = [];
		let ids = 0;
		for (const tool of allTools()) {
			const schema = z.toJSONSchema(tool.input as any) as { properties?: Record<string, { pattern?: string }> };
			for (const [key, property] of Object.entries(schema.properties ?? {})) {
				if (!/Id$/.test(key)) continue;
				ids++;
				if (property.pattern !== ID_PATTERN.source) offenders.push(`${tool.name}.${key}`);
			}
		}
		expect(offenders).toEqual([]);
		// The guard looked at ids at all: a renamed suffix would empty it silently.
		expect(ids).toBeGreaterThanOrEqual(40);
	});

	it('tools and registry never import services/entities/data-source/middleware', () => {
		const files = listTs(path.join(MCP_DIR, 'tools'))
			.concat([path.join(MCP_DIR, 'toolRegistry.ts'), path.join(MCP_DIR, 'sanitize.ts')]);
		for (const file of files) {
			const src = fs.readFileSync(file, 'utf8');
			expect(src).not.toMatch(/from\s+'(.*)(services|entities|data-source|middleware)(.*)'/);
		}
	});

	it('every tool name is unique and snake_case; write tools declare a permission', () => {
		const registrySrc = fs.readFileSync(path.join(MCP_DIR, 'toolRegistry.ts'), 'utf8');
		void registrySrc;
		const toolFiles = listTs(path.join(MCP_DIR, 'tools'));
		const names: string[] = [];
		const writeWithoutPermission: string[] = [];
		for (const file of toolFiles) {
			const src = fs.readFileSync(file, 'utf8');
			for (const match of src.matchAll(/name: '([a-z0-9_]+)'/g)) {
				names.push(match[1]);
			}
			for (const block of src.split('defineTool(').slice(1)) {
				const name = block.match(/name: '([a-z0-9_]+)'/)?.[1];
				const write = /write:\s*true/.test(block.split('handler:')[0]);
				if (name && write && !/permission:\s*'[^']+'/.test(block.split('handler:')[0])) {
					writeWithoutPermission.push(name);
				}
			}
		}
		expect(new Set(names).size).toBe(names.length);
		for (const n of names) {
			expect(n).toMatch(/^[a-z0-9_]+$/);
		}
		expect(writeWithoutPermission).toEqual([]);
	});
});

function listTs(dir: string): string[] {
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter((f) => f.endsWith('.ts'))
		.map((f) => path.join(dir, f));
}
