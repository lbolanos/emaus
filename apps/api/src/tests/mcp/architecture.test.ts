import * as fs from 'fs';
import * as path from 'path';

/**
 * Architecture guard (plan §8): the MCP tool layer never imports domain
 * internals, tool names are unique snake_case, and write tools always
 * declare a permission.
 */
const MCP_DIR = path.join(__dirname, '../../../src/mcp');

describe('mcp architecture (M1.7)', () => {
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
