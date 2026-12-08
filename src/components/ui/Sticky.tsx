import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Keeps a whole-class form's Save / status bar in reach while scrolling a long class (1.9c).
 * On phones it sits just above the floating bottom navigation (64px tall, 0.75rem or the safe area from the edge).
 */
export function StickyActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-testid="sticky-actions"
      className={cn('sticky z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-ink-200 bg-surface/95 px-3 py-2.5 shadow-lg backdrop-blur',
        'bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.75rem)] lg:bottom-4', className)}>
      {children}
    </div>
  );
}

/** Keeps a search / filter row under the 64px app header while a long list scrolls. */
export function StickyToolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div data-testid="sticky-toolbar" className={cn('sticky top-16 z-10 -mx-1 rounded-b-2xl bg-ink-50/90 px-1 py-2 backdrop-blur', className)}>{children}</div>;
}
