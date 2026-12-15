/**
 * reCAPTCHA v3 action names, shared by the web (which mints each token for one
 * action) and the API (which checks that a token was minted for the endpoint
 * receiving it). One list on both sides: a token minted on a cheap form cannot
 * be replayed on login or registration (round 5, M2).
 */
export const RECAPTCHA_ACTIONS = {
	NEWSLETTER_SUBSCRIBE: 'newsletter_subscribe',
	COMMUNITY_JOIN: 'community_join',
	PUBLIC_CONTACT: 'public_contact',
	LOGIN: 'login',
	PASSWORD_RESET_REQUEST: 'password_reset_request',
	PASSWORD_RESET: 'password_reset',
	USER_REGISTER: 'user_register',
	PARTICIPANT_REGISTER: 'participant_register',
	INVITATION_ACCEPT: 'invitation_accept',
	COMMUNITY_INVITATION_ACCEPT: 'community_invitation_accept',
	PUBLIC_ATTENDANCE_TOGGLE: 'public_attendance_toggle',
	PARTICIPANT_EMAIL_CHECK: 'participant_email_check',
	PARTICIPANT_EMAIL_PROOF_REQUEST: 'participant_email_proof_request',
	PARTICIPANT_EMAIL_PROOF_VERIFY: 'participant_email_proof_verify',
	SANTISIMO_SIGNUP: 'santisimo_signup',
	COMMUNITY_REGISTER: 'community_register',
} as const;

export type RecaptchaAction = (typeof RECAPTCHA_ACTIONS)[keyof typeof RECAPTCHA_ACTIONS];
