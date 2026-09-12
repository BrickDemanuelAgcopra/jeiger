/**
 * The account's second factor and its devices (`AUTH-4`).
 *
 * ## Why this lives outside `/b/:businessId`
 *
 * It is about the *account*, not a listing: the same person signs in to four
 * businesses with one password and one authenticator. Putting it under a
 * listing would imply per-listing 2FA, which is not a thing.
 *
 * ## The policy is read, never decided here
 *
 * `auth.business_2fa` is a config row — `optional` by default and tunable per
 * brand and region — and the API resolves it. `setupRequired` is the resolved
 * answer for *this* account, and this screen renders it. Nothing here branches
 * on an account type or a country, which is the rule CLAUDE.md states.
 *
 * ## Enrolment is not here, and the screen says so
 *
 * Walking somebody through a QR code or a `navigator.credentials` registration
 * is `apps/web`'s to build — PRD §12 records that `AUTH-4`'s enrolment screens
 * have no owner yet. Pretending otherwise with a button that goes nowhere would
 * be worse than a sentence that points at the app.
 */

import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { mfaStatus, sessions } from '@/lib/server/security';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('security');
  return { title: t('title') };
}

export default async function SecurityPage(): Promise<React.JSX.Element> {
  const [status, devices, t, format] = await Promise.all([
    mfaStatus(),
    sessions(),
    getTranslations('security'),
    getFormatter(),
  ]);

  return (
    <main id="main" className="mx-auto w-full max-w-3xl space-y-6 px-4 py-10">
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('policy')}>
        {status.ok ? (
          <div className="space-y-3 text-sm">
            <p>{status.data.policy === 'required' ? t('policyRequired') : t('policyOptional')}</p>
            <p className="flex flex-wrap items-center gap-2">
              {t('totp')}:{' '}
              <Badge size="sm" tone={status.data.totpEnabled ? 'success' : 'neutral'}>
                {status.data.totpEnabled ? t('totpOn') : t('totpOff')}
              </Badge>
            </p>
            <p>{t('passkeyCount', { count: status.data.passkeys.length })}</p>
            {status.data.setupRequired ? (
              <p className="text-foreground-muted">{t('setupElsewhere')}</p>
            ) : null}
          </div>
        ) : (
          <ReadNotice reason={status.reason} />
        )}
      </Panel>

      <Panel title={t('devices')}>
        {!devices.ok ? (
          <ReadNotice reason={devices.reason} />
        ) : devices.data.sessions.length === 0 ? (
          <EmptyNotice>{t('devices')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {devices.data.sessions.map((session) => (
              <li key={session.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 truncate">
                  {session.device?.userAgent ?? session.device?.platform ?? session.id.slice(0, 8)}
                  <span className="ml-2 text-xs text-foreground-subtle">
                    {format.dateTime(new Date(session.lastUsedAt), 'stamp')}
                  </span>
                </span>
                {session.current ? <Badge size="sm">{t('title')}</Badge> : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </main>
  );
}
