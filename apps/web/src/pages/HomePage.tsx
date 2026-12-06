import type { JSX } from 'react';
import { ApiStatus } from '../features/health/ApiStatus';

export function HomePage(): JSX.Element {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-6">
      <h1 className="text-3xl font-bold text-slate-900">Flagora</h1>
      <p className="text-slate-600">Feature flags e experimentação para o seu time.</p>
      <ApiStatus />
    </main>
  );
}
