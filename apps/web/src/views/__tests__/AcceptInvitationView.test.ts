/**
 * Round 5 (2026-12-14): the API only accepts an invitation together with the
 * token that was mailed. This view used to send the user id alone, and asked
 * for six-character passwords while every other flow asks for eight.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import AcceptInvitationView from '../AcceptInvitationView.vue';

const TOKEN = 'the-token-that-was-mailed';
const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), push: vi.fn() }));

vi.mock('vue-router', () => ({
	useRoute: () => ({ params: { token: TOKEN } }),
	useRouter: () => ({ push: mocks.push }),
}));

vi.mock('@/services/api', () => ({
	api: { get: mocks.apiGet, post: mocks.apiPost },
}));

vi.mock('@/services/recaptcha', () => ({
	getRecaptchaToken: vi.fn(async () => 'recaptcha-token'),
	RECAPTCHA_ACTIONS: { INVITATION_ACCEPT: 'invitation_accept' },
}));

const INVITATION = {
	valid: true,
	user: { id: 'user-1', email: 'invited@example.com', displayName: 'invited' },
	retreats: [],
};

const openForm = async () => {
	const wrapper = mount(AcceptInvitationView, { attachTo: document.body });
	await flushPromises();
	await wrapper.find('button.btn-primary.btn-large').trigger('click');
	return wrapper;
};

const fill = async (wrapper: Awaited<ReturnType<typeof openForm>>, values: Record<string, string>) => {
	for (const [id, value] of Object.entries(values)) {
		await wrapper.find(`#${id}`).setValue(value);
	}
};

const submit = async (wrapper: Awaited<ReturnType<typeof openForm>>) => {
	await wrapper.find('form.registration-form').trigger('submit');
	await flushPromises();
};

describe('AcceptInvitationView (round 5)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.apiGet.mockResolvedValue({ data: INVITATION });
		mocks.apiPost.mockResolvedValue({ data: { success: true } });
	});

	it('checks the link by its token and sends that same token with the acceptance', async () => {
		const wrapper = await openForm();
		await fill(wrapper, {
			displayName: 'Real Invitee',
			password: 'a-password-of-eight',
			confirmPassword: 'a-password-of-eight',
		});

		await submit(wrapper);

		expect(mocks.apiGet).toHaveBeenCalledWith(`/invitations/status/${TOKEN}`);
		expect(mocks.apiPost).toHaveBeenCalledTimes(1);
		const [url, body] = mocks.apiPost.mock.calls[0];
		expect(url).toBe('/invitations/user-1/accept');
		expect(body).toMatchObject({
			displayName: 'Real Invitee',
			password: 'a-password-of-eight',
			token: TOKEN,
			recaptchaToken: 'recaptcha-token',
		});
	});

	it('does not submit a password shorter than eight characters', async () => {
		const wrapper = await openForm();
		await fill(wrapper, { displayName: 'Real Invitee', password: 'seven77', confirmPassword: 'seven77' });

		await submit(wrapper);

		expect(mocks.apiPost).not.toHaveBeenCalled();
		expect(wrapper.text()).toContain('al menos 8 caracteres');
	});

	it('tells the applicant when the API refuses the invitation', async () => {
		mocks.apiPost.mockRejectedValue({
			response: { status: 400, data: { error: 'Invalid or expired invitation' } },
		});
		const wrapper = await openForm();
		await fill(wrapper, {
			displayName: 'Real Invitee',
			password: 'a-password-of-eight',
			confirmPassword: 'a-password-of-eight',
		});

		await submit(wrapper);

		expect(wrapper.text()).toContain('Invalid or expired invitation');
		expect(mocks.push).not.toHaveBeenCalled();
	});
});

describe('AcceptInvitationView: an existing account invited to another retreat', () => {
	// Veracruz XXIV, 2026-12-18: the page told an active user "already accepted"
	// and never let them take the new retreat.
	const EXISTING = {
		valid: true,
		existingUser: true,
		user: { id: 'user-2', email: 'robert@example.com', displayName: 'Robert' },
		retreats: [{ id: 'r-24', parish: 'San Miguel Arcángel', startDate: '2027-02-19', endDate: '2027-02-21' }],
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useRealTimers();
		mocks.apiGet.mockResolvedValue({ data: EXISTING });
		mocks.apiPost.mockResolvedValue({ data: { success: true } });
	});

	it('says the account already exists instead of asking to register', async () => {
		const wrapper = mount(AcceptInvitationView, { attachTo: document.body });
		await flushPromises();

		expect(wrapper.find('[data-testid="existing-user-notice"]').exists()).toBe(true);
		expect(wrapper.text()).toContain('San Miguel Arcángel');
	});

	it('accepts with the token alone, without opening the password form', async () => {
		const wrapper = mount(AcceptInvitationView, { attachTo: document.body });
		await flushPromises();

		await wrapper.find('button.btn-primary.btn-large').trigger('click');
		await flushPromises();

		expect(wrapper.find('form.registration-form').exists()).toBe(false);
		expect(mocks.apiPost).toHaveBeenCalledTimes(1);
		const [url, body] = mocks.apiPost.mock.calls[0];
		expect(url).toBe('/invitations/user-2/accept');
		expect(body).toEqual({ token: TOKEN, recaptchaToken: 'recaptcha-token' });
		expect(wrapper.text()).toContain('El retiro ya está en tu cuenta');
	});

	it('shows the API refusal right there', async () => {
		mocks.apiPost.mockRejectedValue({
			response: { status: 400, data: { error: 'Invalid or expired invitation' } },
		});
		const wrapper = mount(AcceptInvitationView, { attachTo: document.body });
		await flushPromises();

		await wrapper.find('button.btn-primary.btn-large').trigger('click');
		await flushPromises();

		expect(wrapper.text()).toContain('Invalid or expired invitation');
		expect(mocks.push).not.toHaveBeenCalled();
	});
});
