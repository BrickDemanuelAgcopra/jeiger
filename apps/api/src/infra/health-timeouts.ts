/**
 * How long a readiness probe waits on one store before calling it down.
 *
 * Deliberately short. `/health/ready` is polled by the kubelet every few
 * seconds; a probe that waits ten seconds on a wedged Cassandra node holds a
 * request thread for ten seconds and still reports the same thing a fast
 * failure would. The number is a constant rather than a config-table key
 * because it is an operational property of the probe, not a product rule
 * (CLAUDE.md draws that line at PDD §21).
 */
export const STORE_HEALTH_TIMEOUT_MS = 2_000;

/**
 * How long a `up` result stays reusable.
 *
 * Terminus caches per indicator key, so several probes arriving inside the same
 * window share one round-trip to each store. Short enough that a store going
 * down is noticed on the next probe.
 */
export const STORE_HEALTH_CACHE_MS = 1_000;
