import { HealthResponseSchema, type HealthResponse } from '@flagora/shared';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { getJson } from '../../lib/http';

export const healthKeys = {
  all: ['health'] as const,
};

export function useHealth(): UseQueryResult<HealthResponse> {
  return useQuery({
    queryKey: healthKeys.all,
    queryFn: ({ signal }) => getJson('/health', HealthResponseSchema, signal),
    refetchInterval: 30_000,
  });
}
