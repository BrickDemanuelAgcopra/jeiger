'use client';

/**
 * The calendar page's two connections (P52 · `EVT-9`, feature map §11
 * ".ics / Google Calendar"): a private subscription URL (`/me/calendar/feed`,
 * P49) and the Google Calendar sync (`/me/integrations`, P49).
 *
 * The subscription URL is a bearer credential, so it is shown once, right
 * after it is issued, and never again — issuing another revokes it.
 */

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import {
  issueCalendarFeed,
  revokeCalendarFeed,
  startGoogleCalendar,
} from '@/actions/event.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export function CalendarFeedControls({
  csrf,
  active,
}: {
  readonly csrf: string;
  readonly active: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.calendar.feed');
  const router = useRouter();
  const [issued, issueAction, issuing] = useActionState(issueCalendarFeed, undefined);
  const [revoked, revokeAction, revoking] = useActionState(revokeCalendarFeed, undefined);

  useEffect(() => {
    if (revoked?.ok === true) router.refresh();
  }, [revoked, router]);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-foreground-muted">{active ? t('active') : t('inactive')}</p>
      {issued?.ok === true ? (
        <Input label={t('url')} value={issued.data.url} readOnly hint={t('urlHint')} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <form action={issueAction}>
          <CsrfField token={csrf} />
          <Button type="submit" size="sm" variant="secondary" loading={issuing}>
            {active ? t('rotate') : t('issue')}
          </Button>
        </form>
        {active ? (
          <form action={revokeAction}>
            <CsrfField token={csrf} />
            <Button type="submit" size="sm" variant="ghost" loading={revoking}>
              {t('revoke')}
            </Button>
          </form>
        ) : null}
      </div>
      <FormError result={issued} />
      <FormError result={revoked} />
    </div>
  );
}

export function GoogleCalendarConnect({ csrf }: { readonly csrf: string }): React.JSX.Element {
  const t = useTranslations('events.calendar.google');
  const [result, formAction, pending] = useActionState(startGoogleCalendar, undefined);

  useEffect(() => {
    if (result?.ok === true) window.location.assign(result.data.authorizationUrl);
  }, [result]);

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <CsrfField token={csrf} />
      <Button type="submit" size="sm" variant="secondary" loading={pending} className="self-start">
        {t('connect')}
      </Button>
      <FormError result={result} />
    </form>
  );
}
