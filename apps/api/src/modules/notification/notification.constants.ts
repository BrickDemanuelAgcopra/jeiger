/**
 * Constants the notification engine needs that are *not* product rules.
 *
 * The line is the one `config.constants.ts` draws: everything here is either an
 * operational detail with no product meaning (a Redis key prefix, a cache size)
 * or something that configures the machinery rather than the behaviour. Every
 * rule an operator would want to change — provider order, locale fallback, the
 * deep-link origins, inbox retention — is a `config` row (CLAUDE.md, Backend).
 */

/**
 * Redis key prefixes, versioned.
 *
 * The `v1` is what makes a change to an entry's format safe: bumping it strands
 * the old entries to expire on their own rather than requiring a flush of a
 * Redis instance that also holds sessions and quotas.
 */
export const THROTTLE_KEY_PREFIX = 'notif:throttle:v1';
export const FREQUENCY_CAP_KEY_PREFIX = 'notif:cap:v1';

/**
 * How many compiled Handlebars templates one process keeps.
 *
 * Compilation is the expensive half of rendering and the working set is small —
 * a burst is one template to many recipients — so a bounded LRU keyed by
 * `(key, channel, locale, version)` turns a fan-out into one compile. Bounded
 * rather than unbounded because the key includes the version, so an admin
 * editing a template in a loop would otherwise grow the map forever.
 */
export const TEMPLATE_CACHE_SIZE = 200;

/** Audit `action` verbs this module writes. */
export const TEMPLATE_AUDIT_ACTIONS = {
  set: 'notification.template.set',
  delete: 'notification.template.delete',
} as const;

/** Audit `entity_type` for a template row. */
export const TEMPLATE_AUDIT_ENTITY_TYPE = 'notification_template';

/**
 * Page size for `/me/notifications`.
 *
 * Not a `config` row: it is the API's own pagination contract, and
 * `@jeiger/contracts` already owns the numbers.
 */
export { DEFAULT_PAGE_SIZE as INBOX_PAGE_SIZE } from '@jeiger/contracts';

/**
 * The OpenTelemetry meter this module records under (PDD §17).
 *
 * One name for the whole engine so a dashboard can select every notification
 * metric with a single instrumentation-scope filter.
 */
export const NOTIFICATION_METER_NAME = 'jeiger.notification';

/**
 * How long a delivery attempt may take before the adapter gives up.
 *
 * A provider that hangs must not hold a BullMQ worker slot until the job's own
 * lock expires: with five attempts and exponential backoff, one hung socket
 * would otherwise occupy a concurrency slot for minutes. Ten seconds is longer
 * than any of the three providers' documented p99 and short enough that a
 * genuinely stuck call fails into the retry that is already there.
 */
export const PROVIDER_TIMEOUT_MS = 10_000;

/**
 * DI token for {@link PushTokenDirectory}.
 *
 * A token rather than the class, for the reason `OIDC_CLIENT` is one in
 * `identity`: `PushAdapter` and `DispatchProcessor` depend on the *capability*
 * of finding a recipient's devices, and their unit tests supply two methods
 * instead of a repository. `DeviceTokenService` is bound to it in
 * `notification.module.ts`.
 */
export const PUSH_TOKEN_DIRECTORY = Symbol('PUSH_TOKEN_DIRECTORY');
