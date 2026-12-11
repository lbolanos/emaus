/**
 * Every i18n key the «Acceso desde Claude» view uses must exist in es.json AND
 * en.json. The global vue-i18n mock returns the key itself, so a missing key
 * passes the component tests and shows up raw on the page — that is how
 * `mcpAccess.create.warning` shipped (frontend rule: verify a new key in both
 * locales). The reverse is checked too: one locale cannot lack a key the
 * other has.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import es from '../../locales/es.json';
import en from '../../locales/en.json';

const view = readFileSync(join(__dirname, '..', 'ClaudeAccessView.vue'), 'utf-8');

const staticKeys = [...view.matchAll(/\bt\(\s*'(mcpAccess\.[a-zA-Z0-9_.]+)'/g)].map((match) => match[1]);

const resolve = (messages: any, key: string): unknown =>
	key.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), messages);

const leafKeys = (value: unknown, prefix = 'mcpAccess'): string[] =>
	Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
		typeof child === 'string' ? [`${prefix}.${key}`] : leafKeys(child, `${prefix}.${key}`),
	);

describe('«Acceso desde Claude» i18n keys', () => {
	it('finds the keys in the view (the regex still matches)', () => {
		expect(new Set(staticKeys).size).toBeGreaterThan(20);
		expect(staticKeys).toContain('mcpAccess.create.warning');
		expect(staticKeys).toContain('mcpAccess.errors.revoke');
	});

	it('both locales define exactly the same keys', () => {
		expect(leafKeys(en.mcpAccess).sort()).toEqual(leafKeys(es.mcpAccess).sort());
	});

	it.each([...new Set(staticKeys)])('"%s" resolves to text in es.json and en.json', (key) => {
		for (const [name, messages] of [
			['es', es],
			['en', en],
		] as const) {
			const value = resolve(messages, key);
			expect(value, `${key} missing in ${name}.json`).toBeTypeOf('string');
			expect((value as string).trim(), `${key} empty in ${name}.json`).not.toBe('');
		}
	});

	it('every key under mcpAccess is one the view uses', () => {
		const orphans = leafKeys(es.mcpAccess).filter((key) => !staticKeys.includes(key));
		expect(orphans).toEqual([]);
	});
});
