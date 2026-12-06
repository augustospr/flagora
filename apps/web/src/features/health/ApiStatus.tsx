import type { JSX } from 'react';
import { useHealth } from './api';

export function ApiStatus(): JSX.Element {
  const { data, isPending, isError, refetch, isFetching } = useHealth();

  if (isPending) {
    return (
      <p role="status" className="text-slate-500">
        Verificando API…
      </p>
    );
  }

  if (isError) {
    return (
      <div role="alert" className="flex items-center gap-3 text-red-600">
        <span>API indisponível</span>
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="rounded border border-red-300 px-2 py-1 text-sm hover:bg-red-50 disabled:opacity-50"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  return (
    <p role="status" className="text-emerald-600">
      API online <span className="text-xs text-slate-400">({data.time})</span>
    </p>
  );
}
