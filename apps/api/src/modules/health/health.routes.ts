import { Router } from 'express';
import type { HealthResponse } from '@flagora/shared';

export function createHealthRouter(now: () => Date): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    const body: HealthResponse = { status: 'ok', time: now().toISOString() };
    res.json(body);
  });

  return router;
}
