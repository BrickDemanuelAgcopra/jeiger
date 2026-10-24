/**
 * `/settings/verification/organizer` — organizer verification (TASK-094b ·
 * `VER-2`; feature map §30 row 3; PRD §12 q436).
 *
 * Below the person kinds' page because every verification notice lands there
 * and the web has no organizer hub: an account that runs events proves who it
 * is here, and an administrator holding `permission.business.verify` decides
 * it in the existing verification queue.
 *
 * The page reads `GET /me/verification/organizer` (parsed with the contracts
 * wire schema) and draws the standing `organizerVerificationStanding` decides
 * at the server's `now` — a lapsed approval reads as expired before the sweep
 * has rewritten it. The form is drawn only when the API would take a new
 * request (none pending); a rejection's note is the reviewer's own sentence,
 * shown as it was written. `?done=` is a closed list, never rendered as text.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, cardVariants, cn } from '@jeiger/ui';
import { organizerVerificationStanding } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { FormSuccess } from '@/components/forms/form-parts';
import { OrganizerVerificationForm } from '@/components/settings/organizer-verification-panel';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, myOrganizerVerifications } from '@/lib/server/dating';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';
import { ORGANIZER_VERIFICATION_PATH } from '@/lib/organizer-verification-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.organizerVerification');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function OrganizerVerificationPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const [t, format, signedIn, csrf] = await Promise.all([
    getTranslations('settings.organizerVerification'),
    getFormatter(),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(ORGANIZER_VERIFICATION_PATH)}`);

  const [rows, me] = await Promise.all([myOrganizerVerifications(), myProfile()]);
  const submitted = query['done'] === 'pending';
  const date = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  const readable = rows !== null && !isRefused(rows) && me !== null;
  const standing = readable ? organizerVerificationStanding(rows, new Date()) : undefined;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('intro')}</p>
      </div>

      {submitted ? <FormSuccess>{t('submitted')}</FormSuccess> : null}

      {!readable || standing === undefined ? (
        <p role="alert" className="text-sm">
          {t('unreadable')}
        </p>
      ) : (
        <>
          <section
            aria-labelledby="standing-heading"
            className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
          >
            <h2 id="standing-heading" className="type-h3">
              {t('standing.heading')}
            </h2>
            <p className="text-sm" data-testid="organizer-standing" data-state={standing.state}>
              {t(`standing.${standing.state}`)}
            </p>
            {standing.state === 'approved' && standing.latest.expiresAt !== null ? (
              <p className="text-sm text-foreground-muted">
                {t('standing.until', { date: date(standing.latest.expiresAt) })}
              </p>
            ) : null}
          </section>

          {standing.canSubmit ? (
            <section
              aria-labelledby="submit-heading"
              className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
            >
              <h2 id="submit-heading" className="type-h3">
                {standing.state === 'none' ? t('form.heading') : t('form.again')}
              </h2>
              <p className="type-body-sm text-foreground-muted">{t('form.explain')}</p>
              <OrganizerVerificationForm userId={me.userId} csrf={csrf} />
            </section>
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="organizer-pending">
              {t('form.pending')}
            </p>
          )}

          {rows.length === 0 ? null : (
            <section aria-labelledby="history-heading" className="flex flex-col gap-3">
              <h2 id="history-heading" className="type-h3">
                {t('history.heading')}
              </h2>
              <ul className="flex flex-col gap-3">
                {rows.map((row) => (
                  <li
                    key={row.id}
                    data-testid="organizer-request"
                    className={cn(
                      cardVariants({ variant: 'glass' }),
                      'flex flex-col gap-1 p-3 text-sm',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{t(`status.${row.status}`)}</Badge>
                      <span>{t('history.filed', { date: date(row.createdAt) })}</span>
                    </div>
                    <span className="text-foreground-muted">
                      {t('history.documents', { count: row.documentMediaIds.length })}
                      {row.reference === null ? null : ` · ${row.reference}`}
                    </span>
                    {row.decidedAt === null ? null : (
                      <span className="text-foreground-muted">
                        {t('history.decided', { date: date(row.decidedAt) })}
                      </span>
                    )}
                    {row.note === null ? null : (
                      <p>
                        <span className="font-medium">{t('history.note')}</span> {row.note}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <Link href="/settings/verification" className="text-sm underline underline-offset-2">
        {t('back')}
      </Link>
    </div>
  );
}
