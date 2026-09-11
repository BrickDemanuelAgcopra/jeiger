/**
 * The loading placeholder, as a component rather than a route-level
 * `loading.tsx`.
 *
 * ## Why there is no `app/loading.tsx`
 *
 * There was, and it had to go. Next 16.3.4 emits the loading boundary's own
 * chunk as a `<script src>` **without the nonce** — every other script in the
 * document gets one, that one does not — so every page reported a
 * `script-src-elem` violation and the app failed P28's "CSP report-only clean
 * on all pages". Verified by removing the file and watching the violation
 * disappear; ADR-035 records it and PRD §12 carries the question of restoring
 * it once Next nonces those tags.
 *
 * The cost is small here and would not be in another app: this app declares
 * `instant = false` (see `app/layout.tsx`), so every route blocks until its
 * content is ready rather than streaming a shell — which is what a nonce CSP
 * forces anyway. A route-level loading boundary had little to show.
 *
 * So the capability lives here instead: a page that wants a placeholder wraps
 * its slow part in `<Suspense fallback={<PageSkeleton />}>`, which is
 * nonce-clean because the fallback is ordinary markup in the page's own chunk.
 *
 * `role="status"` with an accessible name, because a spinner that announces
 * nothing is invisible to a screen reader (WCAG 4.1.3). `Skeleton` comes from
 * `@jeiger/ui` and already respects `prefers-reduced-motion`.
 */

import { getTranslations } from 'next-intl/server';
import { Skeleton } from '@jeiger/ui';

export interface PageSkeletonProps {
  /** How many lines to suggest. Defaults to a heading plus two lines. */
  readonly lines?: number;
}

export async function PageSkeleton({ lines = 2 }: PageSkeletonProps): Promise<React.JSX.Element> {
  const t = await getTranslations('app');

  return (
    <output aria-label={t('loading')} className="flex flex-col gap-4 p-8">
      <Skeleton className="h-8 w-2/3" />
      {Array.from({ length: lines }, (_value, index) => (
        <Skeleton key={index} className={index % 2 === 0 ? 'h-4 w-full' : 'h-4 w-5/6'} />
      ))}
    </output>
  );
}
