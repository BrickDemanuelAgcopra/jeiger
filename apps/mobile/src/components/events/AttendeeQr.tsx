/**
 * The attendee's **check-in** code, drawn (`RSVP-3`; P86c · TASK-086c;
 * ADR-103 §6).
 *
 * The drawing moved to {@link CodeQr} at P87f, when Instant Match gave the
 * same event a second QR carrying a different credential. What is left here is
 * the part that is this code's own: the sentence a screen reader is told.
 *
 * This code admits you at a door. The one on `/events/:id/dating-code`
 * introduces you to another attendee. They must never be confused, which is
 * why each has its own component, its own screen and its own words.
 */

import { CodeQr } from '../CodeQr';

export function AttendeeQr({
  value,
  size = 240,
  testID,
}: {
  readonly value: string;
  readonly size?: number;
  readonly testID?: string;
}): React.JSX.Element {
  return (
    <CodeQr
      value={value}
      label="Your check-in code as a QR code"
      size={size}
      {...(testID === undefined ? {} : { testID })}
    />
  );
}
