/**
 * How long is left to answer an invitation (`CS-4`: `event.invite_expiry_hours`).
 *
 * ## It starts from the server's clock, not the phone's
 *
 * `now` is passed in, taken from the instant the screen read the invitation,
 * rather than read from `Date.now()` at mount. A phone's clock can be minutes
 * or days out — it is the one number on this screen the device has no authority
 * over — and a countdown that disagrees with the window the server is actually
 * enforcing tells somebody they have two hours when the link has already
 * lapsed. The ticks after the first are local, which is fine: drift over one
 * viewing of one screen is not what goes wrong here.
 *
 * ## It redraws at the pace of the unit it reads in
 *
 * `countdownIntervalMs` in `@jeiger/contracts` decides that: a window measured
 * in days redraws once a minute, and only the last hour ticks every second. A
 * component that re-rendered every second for a two-day window would keep the
 * JS thread and the screen awake for a number that changes once an hour.
 *
 * It is **not** an accessibility live region. A screen reader announcing a new
 * value every second would make the rest of the screen unreadable; the remaining
 * time is part of the page, and the deadline is stated in full beside it.
 */

import { useEffect, useMemo, useState } from 'react';
import { Text } from 'react-native';
import { countdownIntervalMs, timeLeft, timeLeftUnit } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

export interface CountdownProps {
  readonly expiresAt: string;
  /** The server's instant, from the read that produced this screen. */
  readonly now: number;
  readonly testID?: string;
}

export function Countdown({ expiresAt, now, testID }: CountdownProps) {
  const theme = useTheme();
  const [elapsed, setElapsed] = useState(0);

  const at = now + elapsed;
  const left = useMemo(() => timeLeft(expiresAt, at), [expiresAt, at]);
  const unit = timeLeftUnit(left);
  const interval = countdownIntervalMs(unit);

  useEffect(() => {
    if (interval === null) return;
    const timer = setInterval(() => setElapsed((value) => value + interval), interval);
    return () => clearInterval(timer);
  }, [interval]);

  const text =
    unit === 'expired'
      ? 'This invitation has expired'
      : unit === 'days'
        ? `${String(left.days)}d ${String(left.hours)}h left to answer`
        : unit === 'hours'
          ? `${String(left.hours)}h ${String(left.minutes)}m left to answer`
          : `${String(left.minutes)}m ${String(left.seconds)}s left to answer`;

  return (
    <Text
      testID={testID ?? 'invitation-countdown'}
      style={{
        ...theme.type.caption,
        color: unit === 'expired' ? theme.colors.stateExpired : theme.colors.foregroundMuted,
      }}
    >
      {text}
    </Text>
  );
}
