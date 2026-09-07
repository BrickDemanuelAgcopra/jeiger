/**
 * `user_audit_trail` — the per-account activity history (`AUTH-8`).
 *
 * PDD §5.1 assigns `user_audit_trail` to Cassandra by name, and PRD `AUTH-8`
 * says what it is for: "Activity/audit trail per user; login/device/location
 * history where lawful". It is a high-write time series — every sign-in, every
 * refresh, every security change on every account — read almost exclusively as
 * "what happened to *this* account, most recent first".
 *
 * **Partitioned by user, clustered by time descending**, so `/me/activity` is a
 * single-partition slice with no sort and no secondary index. `event_id` is a
 * `timeuuid` and breaks ties, so two events in one millisecond cannot collide
 * and the ordering inside a millisecond is still stable.
 *
 * **The location columns are the point of the design.** `AUTH-8` is location
 * history *where lawful*, and PDD §15 makes that a per-country flag, so:
 *
 *  - `lawful_basis` is written on **every** row. `false` means "we deliberately
 *    did not record where this happened", which is a fact, not a gap — a null
 *    country with no flag beside it is indistinguishable from a geolocation
 *    lookup that failed, and the two call for opposite responses.
 *  - `country`, `region` and `city` are written **only** when it is `true`.
 *    The gate is the region-scoped `privacy.location_history_lawful_basis`
 *    config row and it fails closed: no row, no basis, no location.
 *
 * **No IP address, in any form — not even hashed.** `user_sessions` already
 * holds a keyed `ip_hash` for the one question support needs ("did the reset
 * and the sign-in come from the same place?"), and duplicating it onto a table
 * with a row per action would turn a lookup aid into the location history the
 * lawful-basis flag exists to govern. Cassandra has no column encryption, which
 * makes the argument stronger here than anywhere else in the schema.
 *
 * `device_label` is the trimmed, human-recognisable user-agent
 * (`normaliseUserAgent`), not a fingerprint: the point is that a person reading
 * their own history recognises "Chrome on Windows" and does not recognise the
 * sign-in from a phone they do not own.
 *
 * **No TTL.** `default_time_to_live` is 0 for the same reason
 * `notification_log` leaves it so: no design document states a retention period
 * for an audit trail, and silently expiring the evidence a user would use to
 * prove an account takeover is not a default worth guessing. Recorded as PRD
 * §12 question 16; the erasure job deletes the whole partition when an account
 * is erased, which is the retention rule that *is* documented (PDD §15).
 *
 * A `COMMENT ON` carries no semicolon, deliberately: `splitCqlStatements`
 * treats a semicolon outside a line comment as a terminator.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const userAuditTrailMigration: CqlMigrationSource = {
  id: '0002-user-audit-trail',
  cql: `
    CREATE TABLE IF NOT EXISTS user_audit_trail (
      user_id       uuid,
      at            timestamp,
      event_id      timeuuid,
      action        text,
      outcome       text,
      session_id    uuid,
      platform      text,
      device_label  text,
      lawful_basis  boolean,
      country       text,
      region        text,
      city          text,
      detail        text,
      correlation_id text,
      PRIMARY KEY ((user_id), at, event_id)
    ) WITH CLUSTERING ORDER BY (at DESC, event_id ASC)
      AND comment = 'PRD AUTH-8 activity trail. country/region/city are written only where privacy.location_history_lawful_basis is true for the country, and lawful_basis records that decision on every row. No IP address in any form.';
  `,
};
