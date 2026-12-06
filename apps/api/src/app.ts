import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Env } from './config/env.js';
import { createErrorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { requestId } from './middleware/request-id.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import type { Logger } from './shared/logger.js';

export interface AppDependencies {
  env: Env;
  logger: Logger;
  now?: () => Date;
}

/** Compoe o Express sem iniciar o servidor (facilita testes com Supertest). */
export function createApp({ env, logger, now = () => new Date() }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(pinoHttp({ logger, genReqId: (req) => (req as express.Request).requestId }));
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ALLOWED_ORIGINS, credentials: true }));
  app.use(express.json({ limit: '256kb' }));

  app.use(createHealthRouter(now));

  app.use(notFound);
  app.use(createErrorHandler(logger));

  return app;
}
