/**
 * A query-string value narrowed to a media status.
 *
 * `MEDIA_STATUSES` is the contract's own list and `@jeiger/contracts` exports
 * no type guard for it, so this is the one place the narrowing is written —
 * two screens read the same `?status=` parameter (Content ▸ Photos/Videos and
 * Profiles ▸ Media), and two copies of a cast is how one of them ends up
 * accepting `?status=deleted` and rendering an empty queue that looks like a
 * quiet day.
 *
 * No `server-only`: it is a pure predicate over a constant, and the filter
 * control is a Client Component.
 */

import { MEDIA_STATUSES, type MediaStatus } from '@jeiger/contracts';

export function isMediaStatus(value: string): value is MediaStatus {
  return (MEDIA_STATUSES as readonly string[]).includes(value);
}
