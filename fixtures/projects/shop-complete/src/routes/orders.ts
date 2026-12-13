import { Router } from 'express';
import { requireAuth } from '../middleware/auth';

const router = Router();
router.use(requireAuth);

router.get('/', async (_req, res) => {
  res.json([]);
});

router.post('/', async (req, res) => {
  res.status(201).json(req.body);
});

router.delete('/:id', async (req, res) => {
  res.status(204).end();
});

export default router;
