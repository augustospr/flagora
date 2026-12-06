import { QueryClient } from '@tanstack/react-query';
import { HttpError } from '../lib/http';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) =>
          !(error instanceof HttpError && error.status < 500) && failureCount < 2,
      },
    },
  });
}
