import { Router } from 'express';
import { analyze, execute, analyzeTable } from '../controllers/visionAssignmentController';
import { isAuthenticated } from '../middleware/isAuthenticated';
import { requirePermission, requireRetreatAccess } from '../middleware/authorization';

const router = Router();

router.use(isAuthenticated);
// The retreat travels in the body. `requireRetreatAccess` crosses it with
// `table:update`: holding that permission in another retreat is not enough
// (round 6, 2026-12-24). The service then keeps every table and walker of the
// request inside that retreat.
const retreatGuard = [requirePermission('table:update'), requireRetreatAccess('retreatId', 'body')];
router.post('/analyze', ...retreatGuard, analyze);
router.post('/execute', ...retreatGuard, execute);
router.post('/analyze-table', ...retreatGuard, analyzeTable);

export default router;
