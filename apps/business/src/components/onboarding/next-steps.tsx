/**
 * "What happens next" on a listing that is not live yet (TASK-266, `BIZ-2`,
 * PRD §12 q1482).
 *
 * Adding a business creates the listing at once, `pending` and owned by the
 * person who added it, and sends them here. This panel is the guide a merchant
 * had been missing: what is left before people can find it (confirm the public
 * email, JEIGER's review), and what they can set up while they wait. It is
 * drawn from the submission's own state, so each step says whether it is done.
 *
 * The decision is also emailed (`business.approval`, copy since TASK-267,
 * PRD §12 q1487), and shows here either way.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { resendSubmissionLinkAction } from '@/actions/submission.actions';
import { CsrfField } from '@/components/csrf-field';
import { Panel } from '@/components/panel';
import { ONBOARDING_PATH } from '@/lib/routes';
import type { SubmissionView } from '@/lib/server/business';

/** The `add` submission that made this listing, newest first, if any. */
export function addSubmissionOf(
  items: readonly SubmissionView[],
  businessId: string,
): SubmissionView | undefined {
  return items
    .filter((item) => item.kind === 'add' && item.businessId === businessId)
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

export async function NextSteps({
  businessId,
  status,
  submission,
  justAdded,
  resent,
}: {
  readonly businessId: string;
  /** The listing's lifecycle status; only `pending` and `rejected` reach here. */
  readonly status: 'pending' | 'rejected';
  readonly submission: SubmissionView | undefined;
  readonly justAdded: boolean;
  /** `?resent=` after the resend button: `sent`, `failed`, or nothing. */
  readonly resent: 'sent' | 'failed' | null;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('nextSteps');

  if (status === 'rejected') {
    return (
      <div data-testid="next-steps">
        <Panel title={t('rejectedTitle')}>
          <div className="space-y-3 text-sm">
            <p>{t('rejectedBody')}</p>
            {submission?.decisionNote ? (
              <p className="text-foreground-muted">{submission.decisionNote}</p>
            ) : null}
            <Link className="underline" href={ONBOARDING_PATH as Route}>
              {t('mySubmissions')}
            </Link>
          </div>
        </Panel>
      </div>
    );
  }

  const emailConfirmed = (submission?.emailVerifiedAt ?? null) !== null;
  const needsInfo = submission?.status === 'needs_info';
  const base = `/b/${businessId}`;

  return (
    <div data-testid="next-steps">
      <Panel title={t('title')} description={justAdded ? t('added') : t('waiting')}>
        <div className="space-y-5 text-sm">
          <ol className="space-y-3">
            <li>
              <p className="font-medium">
                1. {t('emailStep')} {emailConfirmed ? `— ${t('done')}` : null}
              </p>
              {emailConfirmed ? null : (
                <div className="mt-1 space-y-2 text-foreground-muted">
                  <p>{t('emailHelp')}</p>
                  {resent === null ? null : (
                    <output className="block">
                      {resent === 'sent' ? t('resent') : t('resendFailed')}
                    </output>
                  )}
                  {submission === undefined ? null : (
                    <form action={resendSubmissionLinkAction}>
                      <CsrfField />
                      <input type="hidden" name="submissionId" value={submission.id} />
                      <input type="hidden" name="businessId" value={businessId} />
                      <Button type="submit" size="sm" variant="secondary">
                        {t('resend')}
                      </Button>
                    </form>
                  )}
                </div>
              )}
            </li>
            <li>
              <p className="font-medium">2. {t('reviewStep')}</p>
              <p className="mt-1 text-foreground-muted">
                {needsInfo ? t('needsInfo') : t('reviewHelp')}
              </p>
              {needsInfo && submission?.decisionNote ? (
                <p className="mt-1">{submission.decisionNote}</p>
              ) : null}
            </li>
            <li>
              <p className="font-medium">3. {t('liveStep')}</p>
              <p className="mt-1 text-foreground-muted">{t('liveHelp')}</p>
            </li>
          </ol>

          <div className="space-y-2">
            <p className="font-medium">{t('prepareTitle')}</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="secondary">
                <Link href={`${base}/hours` as Route}>{t('prepare.hours')}</Link>
              </Button>
              <Button asChild size="sm" variant="secondary">
                <Link href={`${base}/media` as Route}>{t('prepare.photos')}</Link>
              </Button>
              <Button asChild size="sm" variant="secondary">
                <Link href={`${base}/products` as Route}>{t('prepare.products')}</Link>
              </Button>
              <Button asChild size="sm" variant="secondary">
                <Link href={`${base}/listing` as Route}>{t('prepare.listing')}</Link>
              </Button>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
