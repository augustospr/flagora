import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

function renderApp(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows loading and then the API as online', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ status: 'ok', time: '2026-01-01T00:00:00.000Z' })),
    );
    renderApp();

    expect(screen.getByRole('heading', { name: 'Flagora' })).toBeInTheDocument();
    expect(screen.getByText('Verificando API…')).toBeInTheDocument();
    expect(await screen.findByText(/API online/)).toBeInTheDocument();
  });

  it('shows an error state and can retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r1' } }, 500),
      )
      .mockResolvedValueOnce(jsonResponse({ status: 'ok', time: '2026-01-01T00:00:00.000Z' }));
    vi.stubGlobal('fetch', fetchMock);
    renderApp();

    expect(await screen.findByText('API indisponível')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText(/API online/)).toBeInTheDocument();
  });
});
