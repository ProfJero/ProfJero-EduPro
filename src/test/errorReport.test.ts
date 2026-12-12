import { describe, expect, it, vi } from 'vitest';

const then = vi.fn();
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn(() => ({ then })) } }));

describe('reportError', () => {
  it('actually sends the report (a Supabase builder only sends once then() is called)', async () => {
    const { reportError } = await import('@/components/app/ErrorBoundary');
    reportError(new Error('boom'), '/admin/limits');
    expect(then).toHaveBeenCalledTimes(1);
  });
});
