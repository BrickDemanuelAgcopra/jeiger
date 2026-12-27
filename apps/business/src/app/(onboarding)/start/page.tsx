/**
 * "My submissions" — where an add or a claim got to (`BIZ-2`, feature map §8).
 *
 * The four statuses are the queue's own, and `needs_info` is the one worth
 * noticing: it is a decision rather than a limbo — an administrator has looked
 * and wants something, and the submitter can see that they do. Without it the
 * only way to ask a question would be to reject.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ONBOARDING_PATH } from '@/lib/routes';
import { mySubmissions } from '@/lib/server/business';
import { CsrfField } from '@/components/csrf-field';
import { resendSubmissionLinkAction, withdrawSubmissionAction } from '@/actions/submission.actions';
import { submissionNameOf } from '@/lib/submission-row';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('picker');
  return { title: t('submissions') };
}

export default async function SubmissionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [page, t, tApp, tRow, format, params] = await Promise.all([
    mySubmissions(),
    getTranslations('picker'),
    getTranslations('app'),
    getTranslations('submissionRow'),
    getFormatter(),
    searchParams,
  ]);
  // A closed list: anything else in the address bar says nothing.
  const resent = params['resent'] === '1' ? 'sent' : params['resent'] === '0' ? 'failed' : null;
  const withdrawn =
    params['withdrawn'] === '1' ? 'done' : params['withdrawn'] === '0' ? 'failed' : null;

  return (
    <>
      <PageHeader
        title={t('submissions')}
        description={t('emptyBody')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href={`${ONBOARDING_PATH}/add` as Route}>{t('add')}</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href={`${ONBOARDING_PATH}/claim` as Route}>{t('claim')}</Link>
            </Button>
          </div>
        }
      />

      <Panel title={t('submissions')}>
        {resent === null ? null : (
          <output className="mb-3 block text-sm">
            {resent === 'sent' ? tRow('resent') : tRow('resendFailed')}
          </output>
        )}
        {withdrawn === null ? null : (
          <output className="mb-3 block text-sm">
            {withdrawn === 'done' ? tRow('withdrawn') : tRow('withdrawFailed')}
          </output>
        )}
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>{tApp('none')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {page.data.items.map((submission) => (
              <li
                key={submission.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <span>
                  <span className="font-medium">
                    {submissionNameOf(submission.payload) ?? tRow('unnamed')}
                  </span>{' '}
                  <span className="text-foreground-muted">
                    {tRow(`kind.${submission.kind}`)} ·{' '}
                    {format.dateTime(new Date(submission.createdAt), 'short')}
                  </span>
                  {submission.status === 'pending' &&
                  (submission.emailVerifiedAt ?? null) === null ? (
                    <span className="block text-foreground-muted">
                      {tRow(
                        (submission.approvalHeldAt ?? null) === null
                          ? 'awaitingEmail'
                          : 'approvedAwaitingEmail',
                      )}
                    </span>
                  ) : null}
                  {submission.decisionNote === null ||
                  submission.decisionNote === undefined ? null : (
                    <span className="block text-foreground-muted">{submission.decisionNote}</span>
                  )}
                </span>
                <span className="flex items-center gap-2">
                  {submission.status === 'pending' &&
                  (submission.emailVerifiedAt ?? null) === null ? (
                    <form action={resendSubmissionLinkAction}>
                      <CsrfField />
                      <input type="hidden" name="submissionId" value={submission.id} />
                      <Button type="submit" size="sm" variant="secondary">
                        {tRow('resend')}
                      </Button>
                    </form>
                  ) : null}
                  {submission.status === 'pending' || submission.status === 'needs_info' ? (
                    <form action={withdrawSubmissionAction}>
                      <CsrfField />
                      <input type="hidden" name="submissionId" value={submission.id} />
                      <Button type="submit" size="sm" variant="ghost">
                        {tRow('withdraw')}
                      </Button>
                    </form>
                  ) : null}
                  <Badge size="sm">{tRow(`status.${submission.status}`)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
