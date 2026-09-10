/**
 * The names and numbers `modules/social` writes into Redis and into
 * `admin_audit`.
 *
 * In one file for the reason `product.constants.ts` gives: a key prefix typed
 * as a literal at three call sites is a string that gets misspelt once, and a
 * misspelt rate-limit key is a rate limit that silently does not apply.
 */

/**
 * How long a rate-limit counter lives beyond its own window.
 *
 * The window is set from config on the first increment; this is the ceiling the
 * key is given if that `EXPIRE` is ever lost — a counter with no TTL would
 * become a permanent ban rather than a rate limit, which is the failure that
 * matters here. A day is comfortably longer than any configured window.
 */
export const SPAM_COUNTER_MAX_TTL_SECONDS = 86_400;

/** `social:rate:conv:<userId>` — new conversations opened, per window. */
export function newConversationKey(userId: string): string {
  return `social:rate:conv:${userId}`;
}

/** `social:rate:msg:<userId>` — messages sent, per window, across all threads. */
export function messageRateKey(userId: string): string {
  return `social:rate:msg:${userId}`;
}

/**
 * `social:dm:<userId>:<YYYY-MM-DD>` — the free daily DM allowance.
 *
 * The date is in the key rather than the window being a rolling one, because
 * feature map §29 sells a *daily* allowance and a rolling 24 hours would mean
 * an account that spent its allowance at 23:00 is still refused at 09:00. UTC,
 * as every other daily key in this codebase is; the timezone a person's day
 * runs in is `quota.reset_timezone`, and reconciling the two is P14's quota
 * scheduler rather than an anti-spam counter's business.
 */
export function dailyDmKey(userId: string, day: string): string {
  return `social:dm:${userId}:${day}`;
}

/**
 * `social:rate:biz:<userId>:<YYYY-MM-DD>` — business threads opened today.
 *
 * The day is in the key, like `dailyDmKey`, because §24's heuristic is stated
 * per day (`threads_per_day`). A rolling window would mean somebody who opened
 * five threads at 23:00 is still suspected at 09:00 the next morning, which for
 * a heuristic that files real enquiries as spam is the wrong direction to err.
 */
export function businessThreadKey(userId: string, day: string): string {
  return `social:rate:biz:${userId}:${day}`;
}

/** The UTC day a daily counter is keyed by. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * The Cassandra partition bucket a message belongs to — `YYYY-MM`.
 *
 * A month, for the reason the `messages` migration header gives: a day-bucketed
 * quiet conversation would need a query per day to fill one page of ten
 * messages, and an unbucketed busy one would grow a partition without bound.
 * UTC, so two replicas in different regions agree on which partition a message
 * is in — a bucket computed from local time would split a conversation across
 * two partitions at midnight in one datacentre and not the other.
 */
export function messageBucket(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/**
 * The buckets covering a range, newest first.
 *
 * Paging a thread walks backwards through these until the page is full or the
 * conversation's creation month is reached, so a quiet thread costs one query
 * per month it has existed rather than one per day.
 */
export function messageBucketsBetween(from: Date, to: Date): string[] {
  const buckets: string[] = [];
  const cursor = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
  const floor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));

  while (cursor.getTime() >= floor.getTime()) {
    buckets.push(messageBucket(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return buckets;
}

/**
 * How many months back a thread read will walk before giving up.
 *
 * A page request that found nothing keeps stepping back a month at a time; a
 * conversation opened three years ago and never used again would otherwise cost
 * thirty-six queries to prove empty. Beyond this the API answers with what it
 * has and a cursor, which is the honest answer — and in practice the sweep is
 * bounded by the conversation's own age, because the reader stops at the month
 * it was created in.
 */
export const MAX_MESSAGE_BUCKET_SCAN = 24;
