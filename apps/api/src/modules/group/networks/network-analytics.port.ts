/**
 * `NETWORK_ANALYTICS` — the one thing another module's analytics source must
 * ask about Pro Networks (P100c · `NET-1`, `ANA-1`).
 *
 * §27's "member analytics" counts a network's events and RSVPs, and those are
 * `event`'s and `rsvp`'s rows, carrying a `group_id` and nothing about a
 * network. `network_groups` is this module's table, which neither may read, so
 * the nightly pass asks here which network each group was in that day and
 * tags its own rows with the answer — the same way a group's figures are its
 * rows' `group_id`.
 *
 * "That day", not "now": `network_groups` keeps `joined_at`/`ended_at`, so a
 * recomputed day is attributed to the network the group was in then, and a
 * group that left last month does not take its history to its next network.
 */

export interface NetworkAnalyticsPort {
  /**
   * The network each group was active in at some point in `[from, until)`.
   * A group is active in one network at a time (q906); one that moved during
   * the day answers the network it moved to. A group in none is absent.
   */
  networksOfGroupsDuring(from: Date, until: Date): Promise<ReadonlyMap<string, string>>;
}

export const NETWORK_ANALYTICS = Symbol.for('jeiger:group:network-analytics');
