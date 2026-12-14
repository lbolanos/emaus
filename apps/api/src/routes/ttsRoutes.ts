import { Router } from 'express';
import { speak, voices } from '../controllers/ttsController';
import { isAuthenticated } from '../middleware/isAuthenticated';
import { ttsLimiter } from '../middleware/rateLimiting';

const router = Router();

router.use(isAuthenticated);
router.post('/speak', ttsLimiter, speak);
router.get('/voices', voices);

export default router;
