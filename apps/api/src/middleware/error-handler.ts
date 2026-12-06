import type { ErrorRequestHandler } from 'express';
import type { ErrorResponse } from '@flagora/shared';
import { ZodError } from 'zod';
import type { Logger } from '../shared/logger.js';
import { AppError, ValidationError } from '../shared/errors.js';

interface BodyParserError {
  type: string;
  status: number;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    typeof error.type === 'string' &&
    error.type.startsWith('entity.') &&
    'status' in error &&
    typeof error.status === 'number'
  );
}

function toAppError(error: unknown): AppError | undefined {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) {
    return new ValidationError(
      'Invalid request',
      error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }
  if (isBodyParserError(error)) {
    if (error.type === 'entity.too.large') {
      return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    }
    return new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
  return undefined;
}

/** Unico ponto que converte erros em resposta HTTP. 5xx nunca vaza detalhes internos. */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    const appError = toAppError(error);
    if (appError === undefined) {
      logger.error({ err: error, requestId: req.requestId }, 'Unhandled error');
    }

    const status = appError?.status ?? 500;
    const body: ErrorResponse = {
      error: {
        code: appError?.code ?? 'INTERNAL_ERROR',
        message: appError?.message ?? 'Internal server error',
        ...(appError?.details !== undefined ? { details: appError.details } : {}),
        requestId: req.requestId,
      },
    };
    res.status(status).json(body);
  };
}
