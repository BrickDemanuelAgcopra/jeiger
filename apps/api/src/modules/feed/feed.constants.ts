/**
 * The numbers in `modules/feed` that are **not** product rules.
 *
 * CLAUDE.md is categorical: product rules live in the `config` table, never in
 * code. Every number `HOME-7` names — the five weights, the featured ratio, the
 * freshness and proximity scales, the seed rotation, the column ladder, the
 * page size and the paging bounds — is a catalogued `feed.*` key resolved
 * through `ConfigStore`. Nothing in this file is one of those.
 *
 * What is here is the shape of the implementation: how wide a random seed is,
 * how a cache key is spelled, and how much slack a TTL carries. Changing any of
 * them changes nothing a user or an operator can observe, which is the test for
 * whether a number belongs in a constant — the same line `THROTTLE_BUCKETS` and
 * the Argon2id parameters sit on.
 */

/**
 * Bytes of entropy in a daily seed — 128 bits, rendered as 32 hex characters.
 *
 * Far more than the shuffle needs (it consumes the seed through a 32-bit hash)
 * and deliberately so: the seed is stored, logged and carried in every cursor,
 * and a short one would invite somebody to enumerate the day's orderings. It is
 * not a secret, but it costs nothing to make it uninteresting.
 */
export const SEED_BYTES = 16;

/**
 * Extra life on a seed beyond its configured rotation.
 *
 * Ten minutes, so a seed does not expire in the middle of the window it names.
 * Without it a reader who opened the feed in the last seconds of a window would
 * get a fresh seed — and a fresh ordering — for their second page.
 */
export const SEED_TTL_SLACK_SECONDS = 600;

/** The Redis namespace one region's arranged ordering is stored under. */
export const FEED_ORDER_KEY_PREFIX = 'masonry_order';

/**
 * The stored ordering's shape version.
 *
 * Bumped when `OrderedCard` changes. An entry written by an earlier build then
 * fails its schema, reads as a miss and is rebuilt — rather than being parsed
 * into a sequence with a field silently missing.
 */
export const FEED_ORDER_VERSION = 1;

/**
 * How many cards a page may ask for, whatever `feed.page_size` says.
 *
 * The platform ceiling, restated here only so the DTO can name it; the *default*
 * is the config row. A masonry page is images, and a client asking for a
 * hundred is asking for a hundred signed URLs.
 */
export { MAX_PAGE_SIZE as FEED_MAX_PAGE_SIZE } from '@jeiger/contracts';
