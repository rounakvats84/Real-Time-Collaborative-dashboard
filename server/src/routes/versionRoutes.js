import { Router } from 'express';
import { z } from 'zod';
import {
  createCheckpoint,
  getVersion,
  listVersions,
  rollbackVersion,
} from '../controllers/versionController.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router({ mergeParams: true });

const createCheckpointSchema = z.object({
  label: z.string().trim().max(120).optional(),
});

router.use(requireAuth);

router.get('/', listVersions);
router.post('/', validateBody(createCheckpointSchema), createCheckpoint);
router.get('/:versionId', getVersion);
router.post('/:versionId/rollback', rollbackVersion);

export default router;
