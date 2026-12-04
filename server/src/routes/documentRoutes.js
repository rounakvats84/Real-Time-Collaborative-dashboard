import { Router } from 'express';
import { z } from 'zod';
import {
  configureInviteLink,
  createDocument,
  deleteDocument,
  getDocument,
  joinByInviteLink,
  listDocuments,
  removeCollaborator,
  shareDocument,
  updateCollaboratorRole,
  updateDocument,
} from '../controllers/documentController.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import versionRoutes from './versionRoutes.js';

const router = Router();

const createDocSchema = z.object({
  title: z.string().trim().max(160).optional(),
  content: z.string().optional(),
});

const updateDocSchema = z.object({
  title: z.string().trim().max(160).optional(),
  content: z.string().optional(),
});

const shareDocSchema = z.object({
  email: z.string().trim().email('Valid collaborator email is required'),
  role: z.enum(['admin', 'editor', 'viewer']),
});

const updateRoleSchema = z.object({
  role: z.enum(['admin', 'editor', 'viewer']),
});

const inviteLinkSchema = z.object({
  enabled: z.boolean().optional(),
  role: z.enum(['editor', 'viewer']).optional(),
  regenerate: z.boolean().optional(),
});

router.use(requireAuth);

router.get('/', listDocuments);
router.post('/', validateBody(createDocSchema), createDocument);
router.post('/join/:token', joinByInviteLink);

router.get('/:id', getDocument);
router.patch('/:id', validateBody(updateDocSchema), updateDocument);
router.delete('/:id', deleteDocument);

router.post('/:id/share', validateBody(shareDocSchema), shareDocument);
router.patch('/:id/collaborators/:userId', validateBody(updateRoleSchema), updateCollaboratorRole);
router.delete('/:id/collaborators/:userId', removeCollaborator);
router.post('/:id/invite-link', validateBody(inviteLinkSchema), configureInviteLink);

router.use('/:id/versions', versionRoutes);

export default router;
