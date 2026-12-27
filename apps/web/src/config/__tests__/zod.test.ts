import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('zod under the site CSP (no unsafe-eval)', () => {
	it('never reaches for `new Function`, not even to probe for it', async () => {
		vi.resetModules();
		delete (globalThis as any).__zod_globalConfig;
		const compile = vi.fn(() => () => {});
		vi.stubGlobal('Function', compile);
		try {
			await import('../zod');
			const { z } = await import('zod');
			expect(z.object({ a: z.string() }).safeParse({ a: 'x' }).success).toBe(true);
			expect(compile).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('main.ts loads it before every module that may build a schema', () => {
		const main = readFileSync(resolve(__dirname, '../../main.ts'), 'utf-8');
		const imports = [...main.matchAll(/import\(\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
		expect(main).not.toMatch(/^import .* from /m);
		expect(imports.slice(0, 2)).toEqual(['./assets/main.css', './config/zod']);
	});
});
