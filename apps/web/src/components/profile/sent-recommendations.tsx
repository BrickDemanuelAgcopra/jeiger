'use client';

/**
 * The links this account has sent, and the one control on each (`PROF-6`;
 * P87e).
 *
 * Revoke is drawn from the **owner's own predicate**
 * (`recommendationRevocable` restates `accepted_at IS NULL AND revoked_at IS
 * NULL`), never a hand-written list of states — so a row offers the button
 * exactly where `ProfileRecommendationStore.revoke` would match. An
 * **expired** link is still revocable, because the API accepts it and because
 * withdrawing is about the sender's intent rather than about whether the link
 * would still work.
 *
 * Nothing here shows a link. The row keeps a SHA-256; the URL was answered
 * once, at the mint.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button } from '@jeiger/ui';
import type { ProfileRecommendation } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { revokeRecommendation } from '@/actions/recommendation.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { recommendationRevocable, recommendationStateOf } from '@/lib/recommendation-view';

export function SentRecommendations({
  csrf,
  links,
  now,
  expiryLabels,
}: {
  readonly csrf: string;
  readonly links: readonly ProfileRecommendation[];
  /** The **server's** clock, so both renders decide "expired" the same way. */
  readonly now: number;
  /** Each link's expiry, already formatted for this locale and zone. */
  readonly expiryLabels: readonly { readonly id: string; readonly label: string }[];
}): React.JSX.Element {
  const t = useTranslations('profile.sentRecommendations');
  const [revoked, action, revoking] = useActionState<ActionResult<null> | undefined, FormData>(
    revokeRecommendation,
    IDLE,
  );
  const at = new Date(now);
  const labels = new Map(expiryLabels.map((entry) => [entry.id, entry.label]));

  if (links.length === 0) {
    return (
      <p className="type-body-sm text-foreground-muted" data-testid="recommendations-none">
        {t('none')}
      </p>
    );
  }

  return (
    <section className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}>
      <ul className="flex flex-col gap-2" aria-label={t('title')}>
        {links.map((link) => {
          const state = recommendationStateOf(link, at);
          return (
            <li
              key={link.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
              data-testid="recommendation-row"
            >
              <span className="flex flex-col">
                <span className="font-medium">{link.subjectDisplayName ?? t('someone')}</span>
                <span className="type-caption text-foreground-muted">
                  {t('expires', { when: labels.get(link.id) ?? '' })}
                </span>
              </span>
              <span className="flex items-center gap-3">
                <Badge size="sm" data-testid={`recommendation-state-${link.id}`}>
                  {t(`states.${state}`)}
                </Badge>
                {recommendationRevocable(link) ? (
                  <form action={action}>
                    <CsrfField token={csrf} />
                    <input type="hidden" name="id" value={link.id} />
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      loading={revoking}
                      data-testid={`recommendation-revoke-${link.id}`}
                    >
                      {t('revoke')}
                    </Button>
                  </form>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      <FormError result={revoked} />
    </section>
  );
}
