/**
 * P100b · `NET-1`, `EVT-1` — network events (feature map §27 row 2; ADR-136).
 *
 * ## `events.network_id`, `events.network_group_ids`
 *
 * A network event names its network and the groups it runs in. The list is a
 * column, not a child table: it is written once at create (and copied onto a
 * series' occurrences), read whole by every visibility question, and asked
 * "does it contain this group?" by one listing — which a GIN index answers.
 * The first element is the **home** group and is also `group_id`, so every
 * surface that asks only "which group is this event in?" stays at least as
 * private as that group.
 *
 * - `(network_id IS NULL) = (network_group_ids IS NULL)` — both or neither;
 * - `network_id IS NULL OR type = 'network'` — only the network kind names a
 *   network. `'network'` is written literally (check-catalogues watches only the
 *   plain `IN` form), and `NETWORK_EVENT_TYPE` is pinned by a test;
 * - `network_group_ids IS NULL OR COALESCE(group_id = network_group_ids[1], false)`
 *   — the home group is the first one listed, and is the row's group (a list
 *   without a network is the pair check's to refuse, one fact per CHECK). The
 *   `COALESCE` is the rule: a null `group_id` or an empty list makes the
 *   comparison NULL, and a CHECK that evaluates to NULL **passes** (found by
 *   the integration suite, which built both).
 *
 * The number of groups (at least two) is the service's rule, not the
 * database's: a constant interpolated into a CHECK gives a fresh database one
 * rule and every older one another (P75). A `network` row created before this
 * migration keeps both columns null, and is what it always was — an event of
 * its group, or a standalone one.
 *
 * No foreign key outward, as for `group_id`: `networks` belongs to the group
 * module and is never deleted (ADR-135).
 *
 * `events` alone, so a suite that hand-lists the event migrations can apply it
 * without the broadcast tables; the broadcast CHECK is
 * `1789009510000-NetworkBroadcastSubject` (the P86c rule). Sponsors need
 * nothing: `sponsors_scope_check` has held `network` since P82 catalogued it.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class NetworkEvents1789009500000 implements MigrationInterface {
  name = 'NetworkEvents1789009500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE events
        ADD COLUMN network_id uuid,
        ADD COLUMN network_group_ids uuid[],
        ADD CONSTRAINT events_network_pair_check
          CHECK ((network_id IS NULL) = (network_group_ids IS NULL)),
        ADD CONSTRAINT events_network_kind_check
          CHECK (network_id IS NULL OR type = 'network'),
        ADD CONSTRAINT events_network_home_check
          CHECK (
            network_group_ids IS NULL OR COALESCE(group_id = network_group_ids[1], false)
          )
    `);
    await queryRunner.query(
      `COMMENT ON COLUMN events.network_group_ids IS ` +
        `'NET-1 / ADR-136. The groups a network event runs in; the first is group_id.'`,
    );
    // "This group's events" includes the network events it takes part in.
    await queryRunner.query(
      `CREATE INDEX events_network_group_ids_idx ON events USING gin (network_group_ids) ` +
        `WHERE network_group_ids IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX events_network_idx ON events (network_id) WHERE network_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS events_network_idx');
    await queryRunner.query('DROP INDEX IF EXISTS events_network_group_ids_idx');
    await queryRunner.query(`
      ALTER TABLE events
        DROP CONSTRAINT IF EXISTS events_network_home_check,
        DROP CONSTRAINT IF EXISTS events_network_kind_check,
        DROP CONSTRAINT IF EXISTS events_network_pair_check,
        DROP COLUMN IF EXISTS network_group_ids,
        DROP COLUMN IF EXISTS network_id
    `);
  }
}
