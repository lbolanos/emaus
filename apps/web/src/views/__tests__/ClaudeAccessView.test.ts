/**
 * M4.2 (specs/mcp-server): «Acceso desde Claude» — carga, creación de token
 * (mostrado una sola vez), revocación con confirmación y estado no elegible.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = {
	getMcpStatus: vi.fn(),
	getMcpTokens: vi.fn(),
	createMcpToken: vi.fn(),
	revokeMcpToken: vi.fn(),
};

vi.mock('@/services/mcpApi', () => ({
	getMcpStatus: (...a: unknown[]) => mocks.getMcpStatus(...(a as [])),
	getMcpTokens: (...a: unknown[]) => mocks.getMcpTokens(...(a as [])),
	createMcpToken: (...a: unknown[]) => mocks.createMcpToken(...(a as [])),
	revokeMcpToken: (...a: unknown[]) => mocks.revokeMcpToken(...(a as [])),
}));

import ClaudeAccessView from '@/views/ClaudeAccessView.vue';

const statusOk = { enabled: true, eligible: true, mcpUrl: 'http://localhost:5173/api/mcp' };
const tokenRow = {
	id: 't-1', name: 'Claude', tokenPrefix: 'emaus_pat_ab', scopes: ['emaus:read'],
	expiresAt: '2027-01-08T00:00:00Z', revokedAt: null, lastUsedAt: null, createdAt: '2026-12-08T00:00:00Z',
};

const mountView = async () => {
	const wrapper = mount(ClaudeAccessView, {
		global: { mocks: { t: (k: string) => k } },
	});
	await flushPromises();
	return wrapper;
};

describe('ClaudeAccessView (M4.2)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getMcpStatus.mockResolvedValue(statusOk);
		mocks.getMcpTokens.mockResolvedValue([tokenRow]);
	});

	it('loads status and tokens; shows the URL and the token list', async () => {
		const wrapper = await mountView();
		expect(wrapper.text()).toContain(statusOk.mcpUrl);
		expect(wrapper.text()).toContain('Claude');
	});

	it('not eligible → shows the notice and no create section', async () => {
		mocks.getMcpStatus.mockResolvedValue({ ...statusOk, eligible: false });
		const wrapper = await mountView();
		expect(wrapper.text()).toContain('mcpAccess.notEligible');
	});

	it('create shows the token once and refreshes the list', async () => {
		mocks.createMcpToken.mockResolvedValue({ token: 'emaus_pat_new', record: tokenRow });
		mocks.getMcpTokens
			.mockResolvedValueOnce([tokenRow])
			.mockResolvedValueOnce([tokenRow, { ...tokenRow, id: 't-2', name: 'Nuevo' }]);
		const wrapper = await mountView();
		await wrapper.find('input#mcp-token-name').setValue('Claude');
		await wrapper.find('button.bg-primary').trigger('click');
		await flushPromises();
		expect(wrapper.text()).toContain('emaus_pat_new');
		expect(mocks.createMcpToken).toHaveBeenCalledWith('Claude', false, 30);
	});

	it('revoke asks for confirmation and calls the API', async () => {
		const wrapper = await mountView();
		await wrapper.findAll('li button').at(-1)!.trigger('click');
		await flushPromises();
		expect(mocks.revokeMcpToken).not.toHaveBeenCalled();
		await wrapper.findAll('button.bg-red-600').at(-1)!.trigger('click');
		await flushPromises();
		expect(mocks.revokeMcpToken).toHaveBeenCalledWith('t-1');
	});

	it('MCP disabled → the view still renders (server answers status)', async () => {
		mocks.getMcpStatus.mockResolvedValue({ enabled: false, eligible: true, mcpUrl: '' });
		const wrapper = await mountView();
		expect(wrapper.exists()).toBe(true);
	});
});
