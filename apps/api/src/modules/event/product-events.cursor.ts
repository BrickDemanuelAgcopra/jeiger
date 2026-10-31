/**
 * TASK-132b · the keyset of a product's events (PRD §12 q1293, the owner's
 * ruling of 2026-10-31): (bucket, start, id), written `u|p.<epoch ms>.<id>`
 * (`ProductEventCursorSchema`). The bucket is the row's at the request that
 * read it: upcoming when it had not started, past when it had.
 */

import { ProductEventCursorSchema } from '@jeiger/contracts';

export type ProductEventBucket = 'upcoming' | 'past';

export interface ProductEventCursor {
  readonly bucket: ProductEventBucket;
  readonly startsAt: Date;
  readonly id: string;
}

/** The bucket a start falls in at `now`: past is a start before it. */
export function bucketOf(startsAt: Date, now: Date): ProductEventBucket {
  return startsAt.getTime() < now.getTime() ? 'past' : 'upcoming';
}

export function encodeCursor(cursor: ProductEventCursor): string {
  return `${cursor.bucket === 'upcoming' ? 'u' : 'p'}.${String(cursor.startsAt.getTime())}.${cursor.id}`;
}

/** `null` for anything not a cursor this API wrote. */
export function decodeCursor(value: string): ProductEventCursor | null {
  if (!ProductEventCursorSchema.safeParse(value).success) return null;
  const [bucket, millis, id] = value.split('.') as [string, string, string];
  const startsAt = new Date(Number(millis));
  if (Number.isNaN(startsAt.getTime())) return null;
  return { bucket: bucket === 'u' ? 'upcoming' : 'past', startsAt, id };
}
