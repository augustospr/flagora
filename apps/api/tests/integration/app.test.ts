import request from 'supertest';
import { ErrorResponseSchema, HealthResponseSchema } from '@flagora/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/shared/logger.js';

function buildTestApp(): ReturnType<typeof createApp> {
  const env = loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
  return createApp({
    env,
    logger: createLogger(env),
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  });
}

describe('GET /health', () => {
  it('returns ok with a payload matching the shared contract', async () => {
    const response = await request(buildTestApp()).get('/health');

    expect(response.status).toBe(200);
    const body = HealthResponseSchema.parse(response.body);
    expect(body.time).toBe('2026-01-01T00:00:00.000Z');
  });

  it('sets a generated request id and security headers', async () => {
    const response = await request(buildTestApp()).get('/health');

    expect(response.headers['x-request-id']).toMatch(/^[\w-]{1,64}$/);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('echoes a valid incoming request id and replaces an invalid one', async () => {
    const app = buildTestApp();
    const valid = await request(app).get('/health').set('X-Request-Id', 'abc-123');
    const invalid = await request(app).get('/health').set('X-Request-Id', 'bad id with spaces!');

    expect(valid.headers['x-request-id']).toBe('abc-123');
    expect(invalid.headers['x-request-id']).not.toBe('bad id with spaces!');
  });
});

describe('error handling', () => {
  it('returns the standard error format for unknown routes', async () => {
    const response = await request(buildTestApp()).get('/nope');

    expect(response.status).toBe(404);
    const body = ErrorResponseSchema.parse(response.body);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.requestId).toBe(response.headers['x-request-id']);
  });

  it('returns INVALID_JSON for malformed bodies', async () => {
    const response = await request(buildTestApp())
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{ not json');

    expect(response.status).toBe(400);
    expect(ErrorResponseSchema.parse(response.body).error.code).toBe('INVALID_JSON');
  });

  it('returns PAYLOAD_TOO_LARGE above the body limit', async () => {
    const response = await request(buildTestApp())
      .post('/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(300 * 1024) }));

    expect(response.status).toBe(413);
    expect(ErrorResponseSchema.parse(response.body).error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('CORS', () => {
  it('allows configured origins with credentials and denies others', async () => {
    const app = buildTestApp();
    const allowed = await request(app).get('/health').set('Origin', 'http://localhost:5173');
    const denied = await request(app).get('/health').set('Origin', 'https://evil.example');

    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});
