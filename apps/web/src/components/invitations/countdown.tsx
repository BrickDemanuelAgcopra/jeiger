'use client';

/**
 * The time left to answer or to decide (`CS-6`: "renegotiation loop bounded by
 * … auto-expiry"; P53's "expiry countdown").
 *
 * - **The first paint uses the server's clock** (`now`), so the text the server
 *   rendered is the text the client hydrates — a countdown computed from each
 *   side's own `Date.now()` differs by the round trip and throws a hydration
 *   mismatch. The client's clock takes over after mount.
 * - **Not a live region.** A screen reader announcing a changing number every
 *   second is noise; the absolute deadline is in the `<time>` element's
 *   `dateTime` and its `title`, and the text is read when the person reaches it.
 * - **The server decides expiry.** When this reaches zero it says so; it never
 *   hides a form, because the API refuses a late answer (410) either way.
 */

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { timeLeft, timeLeftUnit } from '@/lib/invitation-form';

export interface CountdownProps {
  readonly expiresAt: string;
  /** Server render time in milliseconds. */
  readonly now: number;
  readonly locale: string;
  readonly testId?: string;
}

export function Countdown({ expiresAt, now, locale, testId }: CountdownProps): React.JSX.Element {
  const t = useTranslations('invitations.countdown');
  const [clock, setClock] = useState(now);

  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const left = timeLeft(expiresAt, clock);
  const unit = timeLeftUnit(left);
  const absolute = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date(expiresAt));

  return (
    <time
      dateTime={expiresAt}
      title={`${absolute} UTC`}
      className="font-mono tabular-nums"
      data-testid={testId}
      data-expired={left.expired ? 'true' : undefined}
    >
      {unit === 'expired'
        ? t('expired')
        : t(unit, {
            days: left.days,
            hours: left.hours,
            minutes: left.minutes,
            seconds: left.seconds,
          })}
    </time>
  );
}
