/**
 * Round 5 (M3): the CSP nginx sends with the SPA (`script-src … 'unsafe-inline'`)
 * does not stop an XSS. The strict policy travels as Report-Only first; these
 * checks keep the template honest while it does.
 *
 * - Every location that sets the current CSP sends the Report-Only one too
 *   (`add_header` is not inherited once a location sets its own).
 * - The strict policy allows no inline script but the polyfill, by its hash —
 *   computed here from `apps/web/index.html`, so editing that script without
 *   updating nginx fails this test instead of showing up as reports.
 * - Reports go to the API endpoint that logs them.
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';

// Same anchor as the other nginx.conf suites: independent of where jest runs from.
const root = path.join(__dirname, '..', '..', '..', '..', '..');
const nginxConf = readFileSync(path.join(root, 'nginx.conf'), 'utf8');
const indexHtml = readFileSync(path.join(root, 'apps', 'web', 'index.html'), 'utf8');

const policy = (() => {
	const match = /set \$csp_report_only "([^"]+)";/.exec(nginxConf);
	if (!match) throw new Error('nginx.conf: no $csp_report_only');
	return match[1];
})();
const directive = (name: string) =>
	policy
		.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${name} `)) ?? '';

describe('nginx: strict CSP in Report-Only (round 5, M3)', () => {
	it('sends the Report-Only policy wherever it sends the current one', () => {
		const current = nginxConf.match(/add_header Content-Security-Policy "/g) ?? [];
		const reportOnly = nginxConf.match(/add_header Content-Security-Policy-Report-Only \$csp_report_only always;/g) ?? [];
		expect(current.length).toBeGreaterThan(0);
		expect(reportOnly.length).toBe(current.length);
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
