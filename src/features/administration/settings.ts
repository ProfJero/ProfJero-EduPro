import { useQuery } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import { useAuth } from '@/features/authentication/AuthProvider';

export function usePublicSettings() {
  const { session, context } = useAuth();
  return useQuery({
    queryKey: ['public-settings'],
    // Signed in: my_context delivers these, so wait for it instead of fetching twice.
    enabled: !session || Boolean(context),
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const rows = unwrap(await supabase.from('platform_settings').select('key, value').eq('is_public', true));
      return Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
    },
  });
}
