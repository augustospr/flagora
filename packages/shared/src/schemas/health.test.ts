import { describe, expect, it } from 'vitest';
import { HealthResponseSchema } from './health.js';

describe('HealthResponseSchema', () => {
  it('accepts a valid payload', () => {
    const parsed = HealthResponseSchema.parse({ status: 'ok', time: '2026-01-01T00:00:00.000Z' });
    expect(parsed.status).toBe('ok');
  });

  it('rejects an invalid status', () => {
    expect(
      HealthResponseSchema.safeParse({ status: 'down', time: '2026-01-01T00:00:00.000Z' }).success,
    ).toBe(false);
  });
});
