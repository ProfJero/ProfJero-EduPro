import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import { setUserTimezone } from '@/lib/dates';
import { clearOfflineDataForUser } from '@/lib/offline/store';
import { disablePush, syncPush } from '@/lib/push';
import { rememberedOn } from '@/lib/features';
import { deriveWorkspaces, type MyContext, type Profile, type Workspace } from './types';
import { isOnline } from '@/lib/connection';

// 3.1 Offline mode: the app must open without internet. The last start-up details are kept on the phone (cleared on
// sign-out with the other pje: keys), and a sign-in that can't be renewed offline is kept until the connection returns.
const ctxKey = (uid: string) => `pje:ctx:${uid}`;
const offlineOn = () => rememberedOn('offline_mode');
function storedSession(): Session | null {
  try {
    const key = (supabase.auth as unknown as { storageKey: string }).storageKey;
    const s = JSON.parse(localStorage.getItem(key) ?? 'null') as Session | null;
    return s?.user?.id && s.refresh_token ? s : null;
  } catch { return null; }
}

type AuthState = {
  session: Session | null;
  user: User | null;
  initialising: boolean;
  profile: Profile | null | undefined;
  context: MyContext | null | undefined;
  workspaces: Workspace[];
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  isAdmin: boolean;
};
const Ctx = createContext<AuthState | null>(null);
type BootBundle = { profile?: Profile | null; settings?: Record<string, unknown>; unread?: number; courses?: unknown[]; classes?: unknown[] };

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [initialising, setInitialising] = useState(true);

  useEffect(() => {
    const load = () => supabase.auth.getSession().then(({ data }) => {
      // Offline with a sign-in that has run out: keep using the stored one (requests can't be made anyway) and
      // renew it as soon as the phone is back online.
      setSession(data.session ?? (!isOnline() && offlineOn() ? storedSession() : null));
      setInitialising(false);
    });
    void load();
    const onOnline = () => { void load(); };
    window.addEventListener('online', onOnline);
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_OUT') qc.clear();
    });
    return () => { sub.subscription.unsubscribe(); window.removeEventListener('online', onOnline); };
  }, [qc]);

  const uid = session?.user.id;
  const contextQ = useQuery({
    queryKey: ['my-context', uid],
    enabled: Boolean(uid),
    staleTime: 10 * 60_000,
    networkMode: 'offlineFirst',
    queryFn: async () => {
      let ctx: MyContext & BootBundle;
      try {
        ctx = unwrap(await supabase.rpc('my_context')) as unknown as MyContext & BootBundle;
        if (offlineOn()) { try { localStorage.setItem(ctxKey(uid!), JSON.stringify(ctx)); } catch { /* storage full */ } }
        else { try { localStorage.removeItem(ctxKey(uid!)); } catch { /* ignore */ } }
      } catch (e) {
        const kept = !isOnline() ? (() => { try { return JSON.parse(localStorage.getItem(ctxKey(uid!)) ?? 'null') as (MyContext & BootBundle) | null; } catch { return null; } })() : null;
        if (!kept) throw e;
        ctx = kept;
      }
      // Phase 0.4 boot bundle: one request fills the caches these pages would otherwise fetch separately.
      if (ctx.profile !== undefined) qc.setQueryData(['profile', uid], ctx.profile);
      if (ctx.settings) qc.setQueryData(['public-settings'], ctx.settings);
      if (typeof ctx.unread === 'number') qc.setQueryData(['notifications', 'unread', uid], ctx.unread);
      if (ctx.courses) qc.setQueryData(['my-courses', uid], ctx.courses);
      if (ctx.classes) qc.setQueryData(['my-classes', uid], ctx.classes);
      return ctx;
    },
  });
  // Filled by my_context above; only fetched on its own after an explicit invalidation.
  const profileQ = useQuery({
    queryKey: ['profile', uid],
    enabled: Boolean(uid) && contextQ.isSuccess,
    queryFn: async () => unwrap(await supabase.from('profiles').select('*').eq('id', uid!).maybeSingle()),
  });

  useEffect(() => { setUserTimezone(profileQ.data?.timezone); }, [profileQ.data?.timezone]);

  // "Last active" is stamped by my_context (at most once a day), so no separate request here.
  useEffect(() => {
    if (!uid) return;
    void syncPush();
  }, [uid]);

  const refresh = useCallback(async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ['profile'] }), qc.invalidateQueries({ queryKey: ['my-context'] })]);
  }, [qc]);

  const signOut = useCallback(async () => {
    if (uid) await clearOfflineDataForUser(uid);
    // Detach this device from the account so the next person here doesn't get our alerts.
    await disablePush({ keepBrowserSubscription: true }).catch(() => undefined);
    await supabase.auth.signOut();
    qc.clear();
    try {
      Object.keys(localStorage).filter((k) => k.startsWith('pje:')).forEach((k) => localStorage.removeItem(k));
    } catch {
      /* storage unavailable */
    }
  }, [qc, uid]);

  const value = useMemo<AuthState>(() => {
    const ctx = contextQ.data;
    const roles = new Set(ctx?.roles ?? []);
    return {
      session,
      user: session?.user ?? null,
      initialising: initialising || (Boolean(uid) && (contextQ.isLoading || profileQ.isLoading)),
      profile: profileQ.data,
      context: ctx,
      workspaces: deriveWorkspaces(ctx),
      refresh,
      signOut,
      isAdmin: roles.has('platform_admin') || roles.has('owner'),
    };
  }, [session, initialising, uid, profileQ.data, profileQ.isLoading, contextQ.data, contextQ.isLoading, refresh, signOut]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
