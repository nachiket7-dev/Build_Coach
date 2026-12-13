import { Router } from 'express';
import { requireAuth } from '../middleware/auth';

const router = Router();

router.get('/', async (_req, res) => {
  res.json([]);
});

router.get('/:id', async (req, res) => {
  res.json({ id: req.params.id });
});

router.post('/', requireAuth, async (req, res) => {
  res.status(201).json(req.body);
});

export default router;
