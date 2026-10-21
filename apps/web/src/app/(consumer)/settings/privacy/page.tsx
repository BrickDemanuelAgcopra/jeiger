/**
 * `/settings/privacy` — data rights and the activity trail (`AUTH-6`, `AUTH-8`).
 *
 * Two of feature map §1's rows: "Data download / export (GDPR/CCPA)" and
 * "Activity / audit trail", and §39's data licensing consent (TASK-106r).
 * Profile privacy is a different question against a different module and
 * lives at `/profile/privacy`.
 *
 * ## The trail carries no IP address, in any form
 *
 * `ActivityEvent` has `platform`, `device` and an optional `location`, and
 * `lawfulBasis` says whether the location was recorded at all —
 * `privacy.location_history_lawful_basis` is region-scoped and **fails closed**,
 * so a row with `lawfulBasis: false` is one where the platform deliberately did
 * not record where it happened. That is shown as a state rather than hidden,
 * because the absence is the interesting part of an audit trail.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { DataLicensingConsentSwitch } from '@/components/settings/data-licensing-consent';
import { ExportRequest } from '@/components/settings/export-request';
import { activity, dataRequests } from '@/lib/server/account';
import { dataLicensingConsent } from '@/lib/server/data-licensing';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.privacy');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function PrivacySettingsPage(): Promise<React.JSX.Element> {
  const [t, tLicensing, signedIn, requests, trail, csrf, consent] = await Promise.all([
    getTranslations('settings.privacy'),
    getTranslations('settings.dataLicensing'),
    hasSessionCookie(),
    dataRequests(),
    activity({ limit: 20 }),
    csrfToken(),
    dataLicensingConsent(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/settings/privacy')}`);
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings">{t('backToSettings')}</Link>
        </Button>
      </div>

      <section
        aria-labelledby="export-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="export-heading" className="type-h3">
          {t('exportHeading')}
        </h2>
        <p className="type-body-sm text-foreground-muted">{t('exportHint')}</p>
        <ExportRequest csrf={csrf} />
      </section>

      {/*
        TASK-106r · `MON-3` (PRD §12 q1117): whether this person's activity may
        be counted in licensed, anonymised datasets. Here, beside the data
        export, because it is a choice about the account's own data; never
        gated by a plan or a flag.
      */}
      <section
        aria-labelledby="data-licensing-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="data-licensing-heading" className="type-h3">
          {tLicensing('title')}
        </h2>
        <p className="type-body-sm text-foreground-muted">{tLicensing('description')}</p>
        {consent === undefined ? (
          <p className="type-body-sm text-foreground-muted" data-testid="data-licensing-unread">
            {tLicensing('unread')}
          </p>
        ) : (
          <DataLicensingConsentSwitch csrf={csrf} initial={consent} />
        )}
      </section>

      <section
        aria-labelledby="requests-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="requests-heading" className="type-h3">
          {t('requestsHeading')}
        </h2>

        {requests.length === 0 ? (
          <p className="type-body-sm text-foreground-muted">{t('noRequests')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {requests.map((request) => (
              <li
                key={request.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
              >
                <span className="type-body-sm text-foreground">{request.kind}</span>
                <span className="type-caption text-foreground-muted">
                  {t(`statuses.${request.status}`)}
                </span>
                <time
                  dateTime={request.requestedAt}
                  className="type-caption text-foreground-subtle"
                >
                  {formatWhen(request.requestedAt)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="activity-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="activity-heading" className="type-h3">
          {t('activityHeading')}
        </h2>

        {trail.items.length === 0 ? (
          <p className="type-body-sm text-foreground-muted">{t('noActivity')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {trail.items.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border border-border px-3 py-2"
              >
                <span className="type-body-sm text-foreground">{entry.action}</span>
                <span className="type-caption text-foreground-muted">{entry.outcome}</span>
                {entry.device === null ? null : (
                  <span className="type-caption text-foreground-subtle">{entry.device}</span>
                )}
                {/*
                  Only where a lawful basis was established. A row with none
                  recorded nothing, which is the policy working rather than a
                  gap in the data.
                */}
                {entry.lawfulBasis && entry.location?.country !== null ? (
                  <span className="type-caption text-foreground-subtle">
                    {entry.location?.country}
                  </span>
                ) : null}
                <time dateTime={entry.at} className="ml-auto type-caption text-foreground-subtle">
                  {formatWhen(entry.at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
