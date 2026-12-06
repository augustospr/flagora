import { z } from 'zod';

const EnvSchema = z.object({
  VITE_API_URL: z.url().default('http://localhost:3000'),
});

export const env = EnvSchema.parse(import.meta.env);
