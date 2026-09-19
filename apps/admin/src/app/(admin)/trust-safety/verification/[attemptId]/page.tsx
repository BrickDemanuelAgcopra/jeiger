/**
 * One verification attempt — the **compare view** (P74 · `VER-1`; feature map
 * §30 "auto compare + human review", "under-age detection").
 *
 * The selfie beside the profile's own photos, each behind a short-lived signed
 * URL the API chose (`media.signed_url_ttl_seconds`); the score and signals
 * the compare produced; the under-age flag with its Trust & Safety case; the
 * decision (`permission.verification.review`); and the account's whole
 * history with the risk-triggered re-verification.
 *
 * `<img>`, not `next/image`, for the reason `components/content/media-card.tsx`
 * gives: a bearer URL on a per-deployment storage origin cannot be an
 * optimiser `remotePattern`, and proxying somebody's face through the
 * console's own origin is the worse option. The Report-Only CSP's `img-src`
 * does not list that origin yet, as for the media queue (PRD §12 q447).
 *
 * An ID attempt carries no images: the document stays at the provider.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';
import { PERSON_VERIFICATION_STATUSES, VERIFICATION_REJECTION_MESSAGES } from '@jeiger/contracts';
import { z } from 'zod';

import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { ReverifyForm, VerificationDecisionForm } from '@/components/verification/decision-form';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { getAttempt, userVerifications } from '@/lib/server/verification';

export const metadata: Metadata = { title: 'Verification attempt' };

const QUEUE = '/trust-safety/verification';

export default async function VerificationAttemptPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly attemptId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { attemptId } = await params;
  const decidedParam = (await searchParams)['decided'];
  // Where the decision action lands (the P52 rule); a closed list, never echoed raw.
  const decided = PERSON_VERIFICATION_STATUSES.find((status) => status === decidedParam);
  if (!z.uuid().safeParse(attemptId).success) notFound();

  const [session, detail] = await Promise.all([currentSession(), getAttempt(attemptId)]);
  if (!detail.ok && detail.reason === 'not_found') notFound();
  if (!detail.ok) {
    return (
      <>
        <PageHeader title="Verification attempt" />
        <Panel title="Attempt">
          <ReadNotice reason={detail.reason} />
        </Panel>
      </>
    );
  }

  const { attempt, selfie, profilePhotos } = detail.data;
  const history = await userVerifications(attempt.userId);
  const canReview = can(session, 'permission.verification.review');

  return (
    <>
      <PageHeader
        title="Verification attempt"
        description={
          <>
            A {attempt.kind === 'photo' ? 'selfie' : 'government ID'} attempt by account{' '}
            <Link
              className="font-mono text-link underline underline-offset-2"
              href={`/users/${attempt.userId}` as Route}
            >
              {attempt.userId}
            </Link>
            .{' '}
            <Link className="text-link underline underline-offset-2" href={QUEUE as Route}>
              Back to the queue
            </Link>
            .
          </>
        }
      />

      {attempt.underageSuspected ? (
        <p role="alert" className="rounded-md border border-danger p-3 text-sm text-danger">
          An under-age signal fired on this attempt.{' '}
          {attempt.caseId === null ? (
            'Its Trust & Safety case has not been filed yet.'
          ) : (
            <>
              It is a Trust &amp; Safety case:{' '}
              <Link
                className="underline underline-offset-2"
                href={`/trust-safety/moderation-queue/${attempt.caseId}` as Route}
              >
                open the case
              </Link>
              . The case decides what happens to the account; this screen decides the badge.
            </>
          )}
        </p>
      ) : null}

      <Panel
        title="Compare"
        description="The selfie beside the photos on the profile. The links expire; reload for fresh ones."
      >
        {attempt.kind === 'id' ? (
          <EmptyNotice>
            An ID attempt carries no images here: the document and its selfie stay at the provider (
            <Key>{attempt.provider}</Key>).
          </EmptyNotice>
        ) : (
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <figure className="space-y-1" data-testid="verification-selfie">
              {selfie === null ? (
                <EmptyNotice>
                  The selfie could not be signed — its media row is missing.
                </EmptyNotice>
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element -- see the header. */
                <img
                  src={selfie.url}
                  alt="The selfie taken for this attempt"
                  className="aspect-[4/5] w-full rounded-md bg-surface-muted object-contain"
                />
              )}
              <figcaption className="text-xs text-foreground-muted">Selfie</figcaption>
            </figure>
            <div className="space-y-1" data-testid="verification-profile-photos">
              {profilePhotos.length === 0 ? (
                <EmptyNotice>The profile has no photos to compare against.</EmptyNotice>
              ) : (
                <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {profilePhotos.map((photo, index) => (
                    <li key={photo.mediaId}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- see the header. */}
                      <img
                        src={photo.url}
                        alt={`On the profile, ${index + 1} of ${profilePhotos.length}`}
                        className="aspect-[4/5] w-full rounded-md bg-surface-muted object-contain"
                      />
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-foreground-muted">Profile photos</p>
            </div>
          </div>
        )}
      </Panel>

      <Panel title="What the checks found">
        <Facts
          items={[
            ['Status', attempt.status],
            ['Provider', attempt.provider],
            [
              'Compare score',
              attempt.compareScore === null ? '—' : attempt.compareScore.toFixed(2),
            ],
            ['Under-age signal', attempt.underageSuspected ? 'yes' : 'no'],
            ['Signals', attempt.signals.length === 0 ? '—' : attempt.signals.join(', ')],
            [
              'Document',
              attempt.documentType === null
                ? '—'
                : `${attempt.documentType}${attempt.documentCountry === null ? '' : ` (${attempt.documentCountry})`}`,
            ],
            [
              'Rejection',
              attempt.rejectionCode === null
                ? '—'
                : `${attempt.rejectionCode} — “${VERIFICATION_REJECTION_MESSAGES[attempt.rejectionCode]}”`,
            ],
            [
              'Decided',
              attempt.decidedAt === null
                ? '—'
                : `${attempt.decidedAt} by ${attempt.decidedBy ?? 'the rules'}`,
            ],
            ['Created', attempt.createdAt],
          ]}
        />
      </Panel>

      <Panel title="Decision">
        {decided !== undefined && decided === attempt.status ? (
          <output className="mb-2 block text-sm text-success">
            Decided: {decided}. The person has been told, and the reason is in the audit log.
          </output>
        ) : null}
        {attempt.status !== 'review' ? (
          <EmptyNotice>
            This attempt is <Key>{attempt.status}</Key>, not waiting for a person, so there is
            nothing to decide.
          </EmptyNotice>
        ) : canReview ? (
          <VerificationDecisionForm
            attemptId={attempt.id}
            underageSuspected={attempt.underageSuspected}
            csrfField={<CsrfField />}
          />
        ) : (
          <EmptyNotice>
            Deciding needs <Key>permission.verification.review</Key>, which you do not hold.
          </EmptyNotice>
        )}
      </Panel>

      <Panel title="This account's verifications" description="Newest first.">
        {history.ok ? (
          <DataTable
            caption="Every verification attempt of this account, newest first"
            columns={[
              { key: 'attempt', header: 'Attempt', mono: true },
              { key: 'kind', header: 'Kind' },
              { key: 'status', header: 'Status' },
              { key: 'created', header: 'Created', mono: true },
            ]}
            rows={history.data.items.map((row) => ({
              key: row.id,
              cells: {
                attempt:
                  row.id === attempt.id ? (
                    `${row.id.slice(0, 8)} (this one)`
                  ) : (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={`${QUEUE}/${row.id}` as Route}
                    >
                      {row.id.slice(0, 8)}
                    </Link>
                  ),
                kind: row.kind,
                status: (
                  <Badge mono size="sm">
                    {row.status}
                  </Badge>
                ),
                created: row.createdAt,
              },
            }))}
            empty="No attempts."
          />
        ) : (
          <ReadNotice reason={history.reason} />
        )}
        <div className="mt-4 border-t border-border pt-4">
          {canReview ? (
            <ReverifyForm userId={attempt.userId} csrfField={<CsrfField />} />
          ) : (
            <EmptyNotice>
              Asking this account to verify again needs <Key>permission.verification.review</Key>.
            </EmptyNotice>
          )}
        </div>
      </Panel>
    </>
  );
}
