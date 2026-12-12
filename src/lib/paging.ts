/** 1.9 Pagination: one page of a list at a time, with the page number kept in the address so Back and refresh keep it. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

export const PAGE_SIZE = 25;
/** 3.1: in low-data mode (with Offline mode on) lists load 10 at a time. */
export const LOW_DATA_PAGE_SIZE = 10;
export function defaultPageSize() {
  if (typeof document === 'undefined') return PAGE_SIZE;
  return document.documentElement.classList.contains('low-data') && offlineModeRemembered() ? LOW_DATA_PAGE_SIZE : PAGE_SIZE;
}
/** The Offline mode switch as last seen on this phone (same store as useFeature; no import to keep this module light). */
function offlineModeRemembered() {
  try { return (JSON.parse(localStorage.getItem('pj-features') ?? '{}') as Record<string, boolean>).offline_mode === true; } catch { return false; }
}

export type PagerState = { page: number; size: number; total: number; onPage: (p: number) => void; busy?: boolean };

/** The 0-based page held in the address as ?<key>=N (1-based, absent on page 1). Changing it adds a history entry. */
export function usePageParam(key = 'page'): [number, (p: number) => void] {
  const [params, setParams] = useSearchParams();
  const page = Math.max(0, (Number.parseInt(params.get(key) ?? '1', 10) || 1) - 1);
  const setPage = useCallback((p: number) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (p <= 0) next.delete(key); else next.set(key, String(p + 1));
      return next;
    });
  }, [key, setParams]);
  return [page, setPage];
}

/** A text value kept in the address (for searches), so Back returns to the same results. */
export function useSearchParamState(key: string, pageKey = 'page'): [string, (v: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? '';
  const set = useCallback((v: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(key, v); else next.delete(key);
      next.delete(pageKey);
      return next;
    }, { replace: true });
  }, [key, pageKey, setParams]);
  return [value, set];
}

/** A value that settles `ms` after the last change (search boxes: one request per pause, not per key). */
export function useDebounced<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/**
 * A search box whose search is kept in the address (?q=) and applied once typing stops.
 * Back/Forward change the address; the box follows it, and a half-typed old value is never pushed over it.
 */
export function useSearchBox(key = 'q', pageKey = 'page') {
  const [q, setQ] = useSearchParamState(key, pageKey);
  const [term, setTerm] = useState(q);
  const typed = useDebounced(term.trim());
  const last = useRef(q);
  useEffect(() => { if (q !== last.current) { last.current = q; setTerm(q); } }, [q]);
  useEffect(() => { if (typed === term.trim() && typed !== last.current) { last.current = typed; setQ(typed); } }, [typed, term, setQ]);
  return { q, term, setTerm };
}

export const rangeOf = (page: number, size = PAGE_SIZE): [number, number] => [page * size, page * size + size - 1];

/** Turn a PostgREST response made with select(..., { count: 'exact' }).range(...) into rows and a total. The total comes in the same request. */
export function pageOf<T>(res: { data: T[] | null; error: { message: string } | null; count: number | null }): { rows: T[]; total: number } {
  if (res.error) throw res.error;
  return { rows: res.data ?? [], total: res.count ?? res.data?.length ?? 0 };
}

/**
 * One page of a server list. `fetch` gets the row range and returns the rows and the total.
 * The previous page stays on screen while the next loads; a page past the end (after a filter
 * change or deletions) moves back to the last page.
 */
export function usePagedQuery<T>({ queryKey, fetch, param = 'page', size = defaultPageSize(), enabled = true }: {
  queryKey: readonly unknown[]; fetch: (from: number, to: number) => Promise<{ rows: T[]; total: number }>;
  param?: string; size?: number; enabled?: boolean;
}) {
  const [page, setPage] = usePageParam(param);
  const q = useQuery({
    queryKey: [...queryKey, 'page', page, size],
    queryFn: () => { const [from, to] = rangeOf(page, size); return fetch(from, to); },
    placeholderData: keepPreviousData,
    enabled,
  });
  const total = q.data?.total ?? 0;
  useEffect(() => {
    if (q.data && !q.isPlaceholderData && page > 0 && page * size >= total) setPage(Math.max(0, Math.ceil(total / size) - 1));
  }, [q.data, q.isPlaceholderData, page, size, total, setPage]);
  const pager: PagerState = { page, size, total, onPage: setPage, busy: q.isFetching && q.isPlaceholderData };
  return { ...q, rows: q.data?.rows ?? [], total, pager, page, setPage };
}

/** Client-side paging of a list already on the phone (short lists). */
export function useClientPage<T>(rows: T[], { param = 'page', size = defaultPageSize() }: { param?: string; size?: number } = {}) {
  const [page, setPage] = usePageParam(param);
  const total = rows.length;
  const last = Math.max(0, Math.ceil(total / size) - 1);
  const p = Math.min(page, last);
  const pager: PagerState = { page: p, size, total, onPage: setPage };
  return { rows: rows.slice(p * size, p * size + size), pager };
}
