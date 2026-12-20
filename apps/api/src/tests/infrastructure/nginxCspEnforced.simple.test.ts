/**
 * Round 5 (M3): the CSP nginx sent with the SPA (`script-src … 'unsafe-inline'`)
 * did not stop an XSS. The strict policy travelled as Report-Only first and is
 * now the only one, enforced; these checks keep the template honest.
 *
 * - No location falls back to a lax policy, and none keeps a Report-Only copy.
 * - The policy allows no inline script but the polyfill, by its hash —
 *   computed here from `apps/web/index.html`, so editing that script without
 *   updating nginx fails this test instead of breaking the page.
 * - No 'unsafe-eval': the web build must not need it, which holds only while
 *   vue-i18n uses its JIT compiler (it compiles with `new Function` otherwise,
 *   and every page that translates a message renders blank).
 * - Every stylesheet a component @imports is allowed in connect-src too: the
 *   flyer export fetches it to embed the fonts.
 * - Reports go to the API endpoint that logs them.
 */
import { createHash } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import path from 'path';

// Same anchor as the other nginx.conf suites: independent of where jest runs from.
const root = path.join(__dirname, '..', '..', '..', '..', '..');
const nginxConf = readFileSync(path.join(root, 'nginx.conf'), 'utf8');
const indexHtml = readFileSync(path.join(root, 'apps', 'web', 'index.html'), 'utf8');
const viteConfig = readFileSync(path.join(root, 'apps', 'web', 'vite.config.ts'), 'utf8');

const policy = (() => {
	const match = /set \$csp_strict "([^"]+)";/.exec(nginxConf);
	if (!match) throw new Error('nginx.conf: no $csp_strict');
	return match[1];
})();
const directive = (name: string) =>
	policy
		.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${name} `)) ?? '';

describe('nginx: strict CSP, enforced (round 5, M3)', () => {
	it('enforces the strict policy everywhere: no literal policy and no Report-Only copy left', () => {
		const enforced = nginxConf.match(/add_header Content-Security-Policy \$csp_strict always;/g) ?? [];
		const anyCsp = nginxConf.match(/add_header Content-Security-Policy\S* /g) ?? [];
		expect(enforced.length).toBeGreaterThan(0);
		// Every CSP header of the template is the strict variable, enforced.
		expect(anyCsp.length).toBe(enforced.length);
		expect(nginxConf).not.toContain('Content-Security-Policy-Report-Only');
	});

	it("the web build does not need 'unsafe-eval': vue-i18n compiles without `new Function`", () => {
		expect(viteConfig).toMatch(/__INTLIFY_JIT_COMPILATION__:\s*true/);
	});

	it('allows no inline script but the polyfill of index.html, by its hash', () => {
		const inline = [...indexHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
		expect(inline.length).toBeGreaterThan(0);
		const scriptSrc = directive('script-src');
		expect(scriptSrc).not.toContain("'unsafe-inline'");
		expect(scriptSrc).not.toContain("'unsafe-eval'");
		for (const body of inline) {
			const hash = createHash('sha256').update(body).digest('base64');
			expect(scriptSrc).toContain(`'sha256-${hash}'`);
		}
	});

	it('lets the flyer export fetch every stylesheet the components @import, and its fonts', () => {
		// html-to-image (RetreatFlyerView) re-downloads each @import'ed stylesheet and the font
		// files it names with fetch(), so they fall under connect-src, not only style-src and
		// font-src. Without that the exported image silently uses the fallback font.
		const webSrc = path.join(root, 'apps', 'web', 'src');
		const walk = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(full);
				return /\.(vue|css)$/.test(entry.name) ? [full] : [];
			});
		const origins = new Set<string>();
		for (const file of walk(webSrc)) {
			for (const m of readFileSync(file, 'utf8').matchAll(/@import\s+url\(\s*['"]?(https:\/\/[^/'")]+)/g)) {
				origins.add(m[1]);
			}
		}
		// The components do import Google Fonts: an empty set would mean the scan is broken.
		expect(origins).toContain('https://fonts.googleapis.com');
		const connectSrc = directive('connect-src').split(/\s+/);
		const styleSrc = directive('style-src').split(/\s+/);
		for (const origin of origins) {
			expect(styleSrc).toContain(origin);
			expect(connectSrc).toContain(origin);
		}
		if (origins.has('https://fonts.googleapis.com')) {
			expect(connectSrc).toContain('https://fonts.gstatic.com');
			expect(directive('font-src').split(/\s+/)).toContain('https://fonts.gstatic.com');
		}
	});

	it('closes plugins, base tags, foreign forms and framing', () => {
		expect(directive('object-src')).toBe("object-src 'none'");
		expect(directive('base-uri')).toBe("base-uri 'self'");
		expect(directive('form-action')).toBe("form-action 'self'");
		expect(directive('frame-ancestors')).toBe("frame-ancestors 'self'");
	});

	it('reports to the API endpoint that logs violations', () => {
		expect(directive('report-uri')).toBe('report-uri /api/telemetry/public/csp-report');
	});

	it('does not announce the nginx version, and lets API responses carry each header once', () => {
		expect((nginxConf.match(/server_tokens off;/g) ?? []).length).toBe(2);
		const api = nginxConf.slice(nginxConf.indexOf('location /api {'), nginxConf.indexOf('}', nginxConf.indexOf('location /api {')));
		expect(api).toContain('proxy_hide_header Content-Security-Policy;');
		expect(api).toContain('proxy_hide_header Strict-Transport-Security;');
	});

	it("gives API responses nginx's headers in place of helmet's: inherited from the server level", () => {
		// /api hides helmet's copies. It must set no add_header of its own (that would cut the
		// inheritance) and the HTTPS server must set them before its first location.
		const api = nginxConf.slice(nginxConf.indexOf('location /api {'), nginxConf.indexOf('}', nginxConf.indexOf('location /api {')));
		expect(api).not.toContain('add_header');
		const https = nginxConf.slice(nginxConf.indexOf('listen 443'));
		const serverLevel = https.slice(0, https.search(/\n {4}location /));
		for (const header of ['Strict-Transport-Security', 'X-Content-Type-Options', 'Content-Security-Policy', 'Referrer-Policy']) {
			expect(serverLevel).toContain(`add_header ${header} `);
		}
	});
});
