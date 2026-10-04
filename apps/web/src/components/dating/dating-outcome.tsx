'use client';

/**
 * The one line that says what just happened on a dating page (P72).
 *
 * ## Why it lives in the layout
 *
 * A like removes the card it was made on: the action revalidates, the page
 * re-renders without that person, and anything the card itself was holding is
 * unmounted with it. "It's a match" is exactly the thing that must survive that
 * re-render, so the card *publishes* the outcome here and the dating layout —
 * which revalidation does not remount — draws it.
 *
 * An `<output>` (implicit `role="status"`): polite. A match is good news, not an interruption.
 */

import { createContext, useContext, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

export type DatingOutcome =
  | { readonly kind: 'match'; readonly name: string }
  | { readonly kind: 'liked'; readonly name: string }
  | { readonly kind: 'passed'; readonly name: string }
  | { readonly kind: 'beeAccepted'; readonly name: string }
  | { readonly kind: 'beeDeclined'; readonly name: string }
  | { readonly kind: 'backtracked' }
  | { readonly kind: 'quota'; readonly message: string; readonly resetsAt: string | undefined }
  | { readonly kind: 'error'; readonly message: string };

const Context = createContext<(outcome: DatingOutcome) => void>(() => undefined);

export function useDatingOutcome(): (outcome: DatingOutcome) => void {
  return useContext(Context);
}

export function DatingOutcomeProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [outcome, setOutcome] = useState<DatingOutcome | null>(null);

  return (
    <Context value={setOutcome}>
      <OutcomeLine outcome={outcome} />
      {children}
    </Context>
  );
}

function OutcomeLine({ outcome }: { readonly outcome: DatingOutcome | null }): React.JSX.Element {
  const t = useTranslations('dating.outcome');
  return (
    <output className="block" data-testid="dating-outcome">
      {outcome === null ? null : (
        <span className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {outcome.kind === 'match' ? (
            <>
              {t('match', { name: outcome.name })}{' '}
              <Link href="/dating/matches" className="underline underline-offset-2">
                {t('toMatches')}
              </Link>
            </>
          ) : outcome.kind === 'liked' ? (
            t('liked', { name: outcome.name })
          ) : outcome.kind === 'passed' ? (
            t('passed', { name: outcome.name })
          ) : outcome.kind === 'beeAccepted' ? (
            t('beeAccepted', { name: outcome.name })
          ) : outcome.kind === 'beeDeclined' ? (
            t('beeDeclined', { name: outcome.name })
          ) : outcome.kind === 'backtracked' ? (
            t('backtracked')
          ) : outcome.kind === 'quota' && outcome.resetsAt !== undefined ? (
            t('quota', { message: outcome.message, at: new Date(outcome.resetsAt) })
          ) : (
            outcome.message
          )}
        </span>
      )}
    </output>
  );
}
