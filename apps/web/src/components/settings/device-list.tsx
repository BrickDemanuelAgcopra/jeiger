'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { SessionSummary } from '@jeiger/contracts';

import { revokeAllSessions, revokeSession } from '@/actions/security.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface DeviceListProps {
  readonly sessions: readonly SessionSummary[];
  readonly csrf: string;
}

/**
 * Signed-in devices — `AUTH-3`, feature map §1 ("log out all devices").
 *
 * ## No IP address appears, in any form
 *
 * The API's own list says so: PDD §15 makes location history conditional on a
 * lawful basis, and a device list is not where that decision gets made. What is
 * shown is the device and when it was last used, which is what somebody needs
 * to recognise their own phone.
 *
 * ## "This device" is marked, and cannot be revoked from here
 *
 * Revoking your own session from a list of devices signs you out mid-task with
 * no explanation. The sign-out button does that deliberately and says so; this
 * list is for the *other* ones.
 */
export function DeviceList({ sessions, csrf }: DeviceListProps): React.JSX.Element {
  const t = useTranslations('settings.devices');
  const [one, revokeOneAction] = useActionState(revokeSession, undefined);
  const [all, revokeAllAction, revokingAll] = useActionState(revokeAllSessions, undefined);

  if (sessions.length === 0) {
    return <p className="type-body-sm text-foreground-muted">{t('none')}</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-2">
        {sessions.map((session) => (
          <li
            key={session.id}
            className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2"
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="type-body-sm text-foreground">
                {describe(session, t('unknownDevice'))}
                {session.current ? (
                  <span className="ml-2 text-foreground-subtle">{t('thisDevice')}</span>
                ) : null}
              </span>
              <span className="type-caption text-foreground-subtle">
                {t('lastUsed', { when: formatWhen(session.lastUsedAt) })}
              </span>
            </div>

            {session.current ? null : (
              <form action={revokeOneAction}>
                <CsrfField token={csrf} />
                <input type="hidden" name="sessionId" value={session.id} />
                <Button
                  type="submit"
                  size="sm"
                  variant="secondary"
                  aria-label={t('signOutDevice', {
                    device: describe(session, t('unknownDevice')),
                  })}
                >
                  {t('signOut')}
                </Button>
              </form>
            )}
          </li>
        ))}
      </ul>

      <FormError result={one} />

      <form action={revokeAllAction} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <p className="type-body-sm text-foreground-muted">{t('revokeAllHint')}</p>
        <FormError result={all} />
        {all?.ok === true ? (
          <output aria-live="polite" className="type-body-sm text-success">
            {t('revoked', { count: all.data.revoked })}
          </output>
        ) : null}
        <Button type="submit" variant="secondary" disabled={revokingAll} className="self-start">
          {revokingAll ? t('signingOut') : t('revokeAll')}
        </Button>
      </form>
    </div>
  );
}

function formatWhen(iso: string | null): string {
  if (iso === null) return '—';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * What to call a device.
 *
 * `userAgent` is already "trimmed to something a person can recognise, not a
 * fingerprint" by the API, so it is shown as-is; the platform is the fallback,
 * and the unknown label is the fallback for that. Nothing is assembled from the
 * two — "web · Mozilla/5.0…" is worse than either alone.
 */
function describe(session: SessionSummary, unknown: string): string {
  return session.device?.userAgent ?? session.device?.platform ?? unknown;
}
