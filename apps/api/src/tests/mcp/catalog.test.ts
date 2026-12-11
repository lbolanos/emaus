/**
 * The live server exposes exactly what `tools/index.ts` registers. A tool
 * module that is not imported there is unreachable in production even though
 * its own contract tests pass (they import the module directly) — that is how
 * M2/M3/M5 shipped 37 tools the running server never listed.
 */
import * as fs from 'fs';
import * as path from 'path';
import { allTools } from '../../mcp/toolRegistry';
// The ONLY tool import in this file, mirroring the server's single import.
import '../../mcp/tools';

const MCP_DIR = path.join(__dirname, '../../mcp');

describe('MCP tool catalog', () => {
	it('tools/index registers every tool defined on disk', () => {
		const dir = path.join(MCP_DIR, 'tools');
		const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
		const defined: string[] = [];
		for (const file of files) {
			const src = fs.readFileSync(path.join(dir, file), 'utf8');
			for (const match of src.matchAll(/\n\tname: '([a-z0-9_]+)',/g)) {
				defined.push(match[1]);
			}
		}
		expect(files.length).toBeGreaterThan(0);
		expect(new Set(defined).size).toBe(defined.length);
		expect([...allTools()].map((t) => t.name).sort()).toEqual([...defined].sort());
		expect(defined.length).toBeGreaterThanOrEqual(39);
	});

	it('the server imports the catalog index and nothing else from tools/', () => {
		const serverSrc = fs.readFileSync(path.join(MCP_DIR, 'server.ts'), 'utf8');
		const toolImports = [...serverSrc.matchAll(/import\s+'(\.\/tools[^']*)'/g)].map((m) => m[1]);
		expect(toolImports).toEqual(['./tools']);
	});
});
