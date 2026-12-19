import { Router } from 'express';
import {
	createParticipant,
	createCoupleParticipant,
	deleteParticipant,
	getAllParticipants,
	getParticipantById,
	getParticipantNextMeeting,
	getParticipantShirtOrder,
	importParticipants,
	updateParticipant,
	updateSelfParticipant,
	checkParticipantEmail,
	confirmExistingParticipantEmail,
	checkInParticipant,
	updateAttendanceConfirmation,
	updateParticipantPhones,
	changeParticipantEmail,
	getReceptionStats,
	getParticipantByDeleteToken,
	deleteParticipantByDeleteToken,
	logHealthDataExport,
} from '../controllers/participantController';
import {
	requestEmailProof,
	verifyEmailProof,
} from '../controllers/participantEmailProofController';
import {
	emailProofEmailLimiter,
	emailProofRequestLimiter,
	emailProofVerifyLimiter,
} from '../middleware/rateLimiting';
import { validateRequest } from '../middleware/validateRequest';
import { emailProofRequestSchema, emailProofVerifySchema } from '@repo/types';
import {
	createParticipantSchema,
	createCoupleParticipantSchema,
	updateParticipantSchema,
	updateParticipantPhonesSchema,
	changeParticipantEmailSchema,
	logHealthDataExportSchema,
} from '@repo/types';
import { isAuthenticated } from '../middleware/isAuthenticated';
import { requirePermission, requireRetreatAccess } from '../middleware/authorization';
import { idempotency } from '../middleware/idempotency';
import { publicParticipantLimiter, emailCheckLimiter } from '../middleware/rateLimiting';

const router = Router();

// Public routes for walker and server registration (with dedicated rate limiters)
router.post('/new', publicParticipantLimiter, validateRequest(createParticipantSchema), createParticipant);

// Public couple registration (retiros retreat_type='couples'): one submit → both spouses linked
router.post(
	'/couple/new',
	publicParticipantLimiter,
	validateRequest(createCoupleParticipantSchema),
	createCoupleParticipant,
);

// Public check-email with reCAPTCHA protection and rate limiting
router.get('/check-email/:email', emailCheckLimiter, checkParticipantEmail);

// Public confirm-registration: auto-register existing participant for a retreat
router.post('/confirm-registration', publicParticipantLimiter, confirmExistingParticipantEmail);

// Round 5, B1: proof that the email of an existing record is the person's own.
// Public (the registration is), rate-limited, reCAPTCHA-checked in the controller.
router.post(
	'/email-proof/request',
	emailProofEmailLimiter,
	emailProofRequestLimiter,
	validateRequest(emailProofRequestSchema),
	requestEmailProof,
);
router.post(
	'/email-proof/verify',
	emailProofVerifyLimiter,
	validateRequest(emailProofVerifySchema),
	verifyEmailProof,
);

// Public self-service data deletion (LFPDPPP/GDPR) — token-based, rate-limited
router.get('/delete-data/:token', publicParticipantLimiter, getParticipantByDeleteToken);
router.post('/delete-data/:token', publicParticipantLimiter, deleteParticipantByDeleteToken);

router.use(isAuthenticated);

router.get(
  '/',
  requirePermission('participant:list'),
  requireRetreatAccess('retreatId', 'query'),
  getAllParticipants,
);
router.get('/:id', requirePermission('participant:read'), getParticipantById);
router.get(
	'/:id/next-meeting',
	requirePermission('participant:read'),
	getParticipantNextMeeting,
);
router.get(
	'/:id/shirt-order',
	requirePermission('participant:read'),
	getParticipantShirtOrder,
);
router.post(
	'/import/:retreatId',
	requirePermission('participant:create'),
	requireRetreatAccess('retreatId'),
	importParticipants,
);
router.get(
	'/reception/:retreatId',
	requirePermission('participant:list'),
	requireRetreatAccess('retreatId'),
	getReceptionStats,
);
router.put('/self', updateSelfParticipant);
router.put(
	'/:id/checkin',
	requirePermission('participant:update'),
	requireRetreatAccess('retreatId', 'body'),
	idempotency,
	checkInParticipant,
);
router.patch(
	'/:id/attendance-confirmation',
	requirePermission('participant:update'),
	requireRetreatAccess('retreatId', 'body'),
	updateAttendanceConfirmation,
);
// Quick phone edit (palancas): narrow schema also strips the body so the
// controller never sees fields outside the three phones + retreatId.
router.patch(
	'/:id/phones',
	validateRequest(updateParticipantPhonesSchema, { assignParsedBody: true }),
	requirePermission('participant:update'),
	requireRetreatAccess('retreatId', 'body'),
	updateParticipantPhones,
);
// Email correction (specs/participant-email-change, D1): the email is global
// identity, so it lives behind its own permission and schema. `assignParsedBody`
// so the controller receives the normalized email (invisible-chars stripped)
// and nothing else. contextRetreatId is optional context for the audit event.
// The permission is crossed in the controller against the retreats the person
// attends (round 5 D): the change is global, the right to make it is not.
router.patch(
	'/:id/email',
	validateRequest(changeParticipantEmailSchema, { assignParsedBody: true }),
	requirePermission('participant:identity:update'),
	changeParticipantEmail,
);
router.put(
	'/:id',
	validateRequest(updateParticipantSchema),
	requirePermission('participant:update'),
	// Only the writes queued without signal carry a key (specs/offline-mode): the
	// no-show cancellation (FR-15b) and the field edits with expectedValues (D13).
	// Regular edits of the record do not carry the header and are untouched.
	idempotency,
	updateParticipant,
);
router.delete('/:id', requirePermission('participant:delete'), deleteParticipant);
router.post(
	'/health-export-audit',
	requirePermission('participant:health'),
	validateRequest(logHealthDataExportSchema),
	logHealthDataExport,
);

export default router;
