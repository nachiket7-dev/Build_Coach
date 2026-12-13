import { Router } from 'express';
import { requireAuth } from '../middleware/auth';

const router = Router();

router.get('/', requireAuth, async (_req, res) => {
  res.json([]);
});

router.delete('/:id', async (req, res) => {
  res.status(204).end();
});

export default router;
