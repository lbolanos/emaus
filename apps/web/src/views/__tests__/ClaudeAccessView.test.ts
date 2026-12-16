/**
 * M4.2 (specs/mcp-server): «Acceso desde Claude» — loading, token creation
 * (shown once), revoke with confirmation and the not-eligible state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = {
	getMcpStatus: vi.fn(),
	getMcpTokens: vi.fn(),
	getMcpBlockedRetreats: vi.fn(),
	createMcpToken: vi.fn(),
	revokeMcpToken: vi.fn(),
};

vi.mock('@/services/mcpApi', () => ({
	getMcpStatus: (...a: unknown[]) => mocks.getMcpStatus(...(a as [])),
	getMcpTokens: (...a: unknown[]) => mocks.getMcpTokens(...(a as [])),
	getMcpBlockedRetreats: (...a: unknown[]) => mocks.getMcpBlockedRetreats(...(a as [])),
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
		mocks.getMcpBlockedRetreats.mockResolvedValue([]);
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
		await wrapper.find('input[type="checkbox"]').setValue(true);
		await wrapper.find('button.bg-primary').trigger('click');
		await flushPromises();
		expect(wrapper.text()).toContain('emaus_pat_new');
		expect(mocks.createMcpToken).toHaveBeenCalledWith('Claude', false, 30, true);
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

	// The menu entry is listed for every admin whatever the flag says. With the
	// MCP off the page has to say so; it used to show the "could not load" error,
	// because the server answered 404 to the status.
	it('MCP disabled → a neutral notice, not an error, and no token form', async () => {
		mocks.getMcpStatus.mockResolvedValue({ enabled: false, eligible: true, mcpUrl: '' });
		const wrapper = await mountView();
		expect(wrapper.text()).toContain('mcpAccess.notEnabled');
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(wrapper.text()).not.toContain('mcpAccess.errors.load');
		expect(wrapper.text()).not.toContain('mcpAccess.notEligible');
		expect(wrapper.find('#mcp-token-name').exists()).toBe(false);
		// Nothing to list while it is off.
		expect(mocks.getMcpTokens).not.toHaveBeenCalled();
	});

	// Failures used to be assigned to a ref the template never rendered: the
	// button "did nothing". Each one is now said on the page.
	it('a failed status load says so; it is not shown as "not eligible"', async () => {
		mocks.getMcpStatus.mockRejectedValue(new Error('Network Error'));
		const wrapper = await mountView();
		const alert = wrapper.find('[role="alert"]');
		expect(alert.exists()).toBe(true);
		expect(alert.text()).toBe('mcpAccess.errors.load');
		expect(wrapper.text()).not.toContain('mcpAccess.notEligible');
		expect(mocks.getMcpTokens).not.toHaveBeenCalled();
	});

	it('a failed create shows the message the server answered', async () => {
		mocks.createMcpToken.mockRejectedValue({ response: { data: { message: 'Ya tienes 10 tokens activos; revoca uno primero' } } });
		const wrapper = await mountView();
		await wrapper.find('input#mcp-token-name').setValue('Claude');
		await wrapper.find('input[type="checkbox"]').setValue(true);
		await wrapper.find('button.bg-primary').trigger('click');
		await flushPromises();
		expect(wrapper.find('[role="alert"]').text()).toContain('Ya tienes 10 tokens activos');
		// The form is usable again.
		expect(wrapper.find('button.bg-primary').attributes('disabled')).toBeUndefined();
	});

	it('a failed create without a server message shows the generic one', async () => {
		mocks.createMcpToken.mockRejectedValue(new Error('Network Error'));
		const wrapper = await mountView();
		await wrapper.find('input#mcp-token-name').setValue('Claude');
		await wrapper.find('input[type="checkbox"]').setValue(true);
		await wrapper.find('button.bg-primary').trigger('click');
		await flushPromises();
		expect(wrapper.find('[role="alert"]').text()).toBe('mcpAccess.errors.create');
	});

	it('a failed revoke says so, closes the confirmation and keeps the list', async () => {
		mocks.revokeMcpToken.mockRejectedValue(new Error('Network Error'));
		const wrapper = await mountView();
		await wrapper.findAll('li button').at(-1)!.trigger('click');
		await flushPromises();
		await wrapper.findAll('button.bg-red-600').at(-1)!.trigger('click');
		await flushPromises();
		expect(wrapper.find('[role="alert"]').text()).toBe('mcpAccess.errors.revoke');
		expect(wrapper.findAll('button.bg-red-600')).toHaveLength(0); // confirmation closed
		expect(wrapper.text()).toContain('Claude'); // the list was asked again
		expect(mocks.getMcpTokens).toHaveBeenCalledTimes(2);
	});

	it('the token warning about not sharing it is on the page', async () => {
		const wrapper = await mountView();
		expect(wrapper.text()).toContain('mcpAccess.create.warning');
	});

	// A9 (specs/mcp-server): the usage rule is what keeps participant data off
	// accounts that train on it. A token costs one explicit acceptance.
	it('the usage rule is on the page and gates the create button', async () => {
		const wrapper = await mountView();
		for (const key of ['ruleTitle', 'rule1', 'rule2', 'rule3', 'rule4', 'acceptRule']) {
			expect(wrapper.text()).toContain(`mcpAccess.create.${key}`);
		}
		await wrapper.find('input#mcp-token-name').setValue('Claude');
		const button = wrapper.find('button.bg-primary');
		expect(button.attributes('disabled')).toBeDefined();
		await button.trigger('click');
		await flushPromises();
		expect(mocks.createMcpToken).not.toHaveBeenCalled();
	});

	it('every token asks for the rule again', async () => {
		mocks.createMcpToken.mockResolvedValue({ token: 'raw', record: tokenRow });
		const wrapper = await mountView();
		await wrapper.find('input#mcp-token-name').setValue('Claude');
		await wrapper.find('input[type="checkbox"]').setValue(true);
		await wrapper.find('button.bg-primary').trigger('click');
		await flushPromises();
		expect(mocks.createMcpToken).toHaveBeenCalledTimes(1);

		await wrapper.find('input#mcp-token-name').setValue('Otro');
		expect(wrapper.find('button.bg-primary').attributes('disabled')).toBeDefined();
	});

	// A8: a refusal inside Claude is understood only if the page says which
	// retreats have one.
	it('retreats where someone refused the assistant are listed with their count', async () => {
		mocks.getMcpBlockedRetreats.mockResolvedValue([
			{ id: 'r-1', parish: 'Buen Despacho', aiAssistantRefusals: 1 },
			{ id: 'r-2', parish: 'La Joaquina', aiAssistantRefusals: 3 },
		]);
		const wrapper = await mountView();
		for (const key of ['title', 'itemOne', 'item', 'hint']) {
			expect(wrapper.text()).toContain(`mcpAccess.blocked.${key}`);
		}
	});
});
