import { ErrorResponseSchema } from '@flagora/shared';
import type { z } from 'zod';
import { env } from './env';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** GET tipado: valida a resposta com o schema Zod compartilhado. */
export async function getJson<TSchema extends z.ZodType>(
  path: string,
  schema: TSchema,
  signal?: AbortSignal,
): Promise<z.infer<TSchema>> {
  const response = await fetch(`${env.VITE_API_URL}${path}`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });

  const payload: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const parsed = ErrorResponseSchema.safeParse(payload);
    if (parsed.success) {
      const { code, message, requestId } = parsed.data.error;
      throw new HttpError(response.status, code, message, requestId);
    }
    throw new HttpError(response.status, 'UNKNOWN_ERROR', response.statusText);
  }

  return schema.parse(payload);
}
