import { Router } from 'express';
import { UserManagementController } from '../controllers/userManagementController';
import { isAuthenticated } from '../middleware/isAuthenticated';
import { requirePermission } from '../middleware/authorization';

const router = Router();
const userManagementController = new UserManagementController();

// All user management routes require authentication
router.use(isAuthenticated);

// Invite user to retreat
router.post('/invite', userManagementController.inviteUserToRetreat.bind(userManagementController));

// There is no "send a password reset mail" route here: the reset flow lives in
// /auth/password/request, which builds its own token. The one that used to sit
// here let any signed-in account mail any address (round 6, 2026-12-24).

// Notify retreat shared
router.post(
	'/notify-shared',
	userManagementController.notifyRetreatShared.bind(userManagementController),
);

// Verify SMTP connection (admin-only operation)
router.get(
	'/verify-smtp',
	requirePermission('user:manage'),
	userManagementController.verifySmtpConnection.bind(userManagementController),
);

export default router;
