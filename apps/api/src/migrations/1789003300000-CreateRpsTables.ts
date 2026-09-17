/**
 * `rps_games` and `rps_cycles` — P58 · TASK-058 (`RPS-3`, `RPS-5`, `RPS-6`;
 * PDD §5.2, §9.1, §9.2; ADR-066).
 *
 * PDD §5.2 gives both tables a column list, and both are followed to the letter:
 *
 * ```
 * rps_games(id, event_id, challenger_id, challengee_id, best_of, cycle_minutes,
 *           state, current_cycle, score_json, winner_id, forfeited_by, room_id,
 *           created_at)
 * rps_cycles(game_id, cycle_no, opens_at, closes_at, p1_commit, p2_commit,
 *            p1_reveal, p2_reveal, result)
 * ```
 *
 * ## p1 is the challenger; p2 is the challengee
 *
 * The one place that mapping is written down. §5.2 names the columns
 * positionally and the domain names the seats by role (`RpsSeat`), because one
 * of the three `rps.double_no_pick` policies is called `challengee_wins` — a
 * rule reading "p2 wins" would need this comment beside it every time.
 *
 * ## What is added to the abridged list, and why
 *
 * §5.2 is explicitly "(abridged)", and P43 and P49 both extended it where
 * behaviour required a column. Four here, each earning its place:
 *
 * - **`fallback_reason`, `fallback_at`** — `Fallback` is one of the five states
 *   (`RPS_GAME_STATES`) and PDD §9.2 gives it exactly one cause today. A state
 *   that cannot say *why* it was entered is not auditable, and this one moves
 *   money: the event confirms on `FIFTY_FIFTY` instead of on a result.
 * - **`p1_reveal_nonce`, `p2_reveal_nonce`** — §5.2's `p1_reveal` is the pick;
 *   verifying it against the commit needs the nonce that was hashed with it
 *   (PDD §9.2). Storing the pick without the nonce would make the stored commit
 *   unverifiable after the fact, which is most of what an immutable log is for.
 * - **`result_json`** rather than §5.2's bare `result`: `RpsCycleResolution`
 *   carries an outcome *and* a reason (`played` / `forfeit` / `double_no_pick`),
 *   and the screen says different things for each ("Ravi didn't show" is not
 *   "scissors cut paper"). `resolved_at` beside it, so "decided" and "decided
 *   when" are one row.
 *
 * ## What is deliberately NOT a column
 *
 * **A replay counter.** `rps.double_no_pick = 'replay'` means "replay once,
 * then cancel" (PDD §9.1), and how many replays have been used is already
 * written down: it is the number of this game's cycles whose result reason is
 * `double_no_pick`. A counter beside them would be a second copy of the same
 * fact, and the two could disagree.
 *
 * ## `log_seq` is a column, for the opposite reason
 *
 * `rps_game_log` lives in Cassandra, where an INSERT at an existing primary key
 * is an **upsert**: two writers that pick the same `(game_id, seq)` do not
 * collide, one silently replaces the other's entry — in the table that exists to
 * prove a match was fair (`RPS-6`).
 *
 * Nothing derivable answers "what is the next number" safely. Counting cycles
 * means guessing how many entries a cycle can hold, and a cycle holds an
 * unbounded number — every refused reveal is an entry, and refusing reveals is
 * what an attacker makes the server do. So the allocator is this column,
 * incremented with `UPDATE … RETURNING` inside the transaction that already
 * holds the game row's lock, which is the one thing `api-core` (commits and
 * reveals) and `api-worker` (the deadline job) provably share. Seq 0 is reserved
 * for `game_created`, so it starts at 0 and hands out 1 first.
 *
 * ## Six properties the database holds
 *
 * 1. **A state is a catalogue value**, written from `RPS_GAME_STATES`.
 * 2. **A game is between two different people** — a self-challenge is not a game.
 * 3. **`best_of` is odd and positive**, the same rule `rps.best_of`'s config
 *    schema states ("so a match cannot draw"), held here so a direct write
 *    cannot create a match that can end level.
 * 4. **One cycle number per game** — the primary key, so a replayed window is a
 *    new cycle rather than a second row for the same one.
 * 5. **A cycle window runs forwards**: `closes_at > opens_at`.
 * 6. **A resolved cycle has a result and an instant, and an unresolved one has
 *    neither** — the `published ⇔ text` shape P50 used for tombstones.
 *
 * ## What the database does *not* hold
 *
 * No foreign key reaches `events`, `users` or `event_participants`: module
 * boundaries (CLAUDE.md). The link to the cost share is the `RPS_BINDING` port,
 * and the link to the event is `event_id` read by this module alone.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { RPS_CYCLE_REASONS, RPS_FALLBACK_REASONS, RPS_GAME_STATES } from '@jeiger/contracts';

import { fillTemplatePlaceholders } from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateRpsTables1789003300000 implements MigrationInterface {
  name = 'CreateRpsTables1789003300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE rps_games (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id        uuid        NOT NULL,
        challenger_id   uuid        NOT NULL,
        challengee_id   uuid        NOT NULL,
        best_of         int         NOT NULL,
        cycle_minutes   int         NOT NULL,
        state           text        NOT NULL DEFAULT 'Created',
        current_cycle   int         NOT NULL DEFAULT 0,
        -- The game log's sequence allocator. See the note below.
        log_seq         int         NOT NULL DEFAULT 0,
        score_json      jsonb       NOT NULL DEFAULT '{"challenger": 0, "challengee": 0}'::jsonb,
        winner_id       uuid        NULL,
        forfeited_by    uuid        NULL,
        room_id         text        NULL,
        fallback_reason text        NULL,
        fallback_at     timestamptz NULL,
        started_at      timestamptz NULL,
        decided_at      timestamptz NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT rps_games_state_check CHECK (state IN (${list(RPS_GAME_STATES)})),
        -- Property 2.
        CONSTRAINT rps_games_two_players_check CHECK (challenger_id <> challengee_id),
        -- Property 3.
        CONSTRAINT rps_games_best_of_check CHECK (best_of > 0 AND best_of % 2 = 1),
        CONSTRAINT rps_games_cycle_minutes_check CHECK (cycle_minutes > 0),
        CONSTRAINT rps_games_current_cycle_check CHECK (current_cycle >= 0),
        CONSTRAINT rps_games_fallback_reason_check
          CHECK (fallback_reason IS NULL OR fallback_reason IN (${list(RPS_FALLBACK_REASONS)})),
        -- A fallback says why and when, or is not a fallback.
        CONSTRAINT rps_games_fallback_shape_check CHECK (
          (state = 'Fallback') = (fallback_reason IS NOT NULL AND fallback_at IS NOT NULL)
        ),
        -- A winner is one of the two seats, whoever the row says they are.
        CONSTRAINT rps_games_winner_check CHECK (
          winner_id IS NULL OR winner_id IN (challenger_id, challengee_id)
        ),
        CONSTRAINT rps_games_forfeited_by_check CHECK (
          forfeited_by IS NULL OR forfeited_by IN (challenger_id, challengee_id)
        )
      )
    `);

    /*
     * One game per event.
     *
     * PDD §9.2: "matchmaking is by event ID only". A second game on one event
     * would be a second answer to "who pays", and `RPS-5` binds the result to
     * the event's cost share — so the uniqueness is the thing that makes the
     * binding well defined rather than a convenience.
     */
    await queryRunner.query(`CREATE UNIQUE INDEX rps_games_event_unique ON rps_games (event_id)`);
    // Both players' game lists (`RPS-7`, P64) and the erasure sweep.
    await queryRunner.query(`CREATE INDEX rps_games_challenger_idx ON rps_games (challenger_id)`);
    await queryRunner.query(`CREATE INDEX rps_games_challengee_idx ON rps_games (challengee_id)`);
    /*
     * The outage sweep's question: which games are still running?
     *
     * Partial, because the answer is a handful of rows out of every game ever
     * played, and the sweep runs on a schedule forever.
     */
    await queryRunner.query(
      `CREATE INDEX rps_games_live_idx ON rps_games (state) WHERE state IN ('Created', 'InProgress')`,
    );

    await queryRunner.query(`
      CREATE TABLE rps_cycles (
        game_id          uuid        NOT NULL REFERENCES rps_games(id) ON DELETE CASCADE,
        cycle_no         int         NOT NULL,
        opens_at         timestamptz NOT NULL,
        closes_at        timestamptz NOT NULL,
        p1_commit        text        NULL,
        p2_commit        text        NULL,
        p1_reveal        text        NULL,
        p2_reveal        text        NULL,
        p1_reveal_nonce  text        NULL,
        p2_reveal_nonce  text        NULL,
        result_json      jsonb       NULL,
        resolved_at      timestamptz NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        -- Property 4.
        PRIMARY KEY (game_id, cycle_no),
        CONSTRAINT rps_cycles_cycle_no_check CHECK (cycle_no > 0),
        -- Property 5.
        CONSTRAINT rps_cycles_window_check CHECK (closes_at > opens_at),
        -- Property 6.
        CONSTRAINT rps_cycles_resolved_shape_check
          CHECK ((result_json IS NULL) = (resolved_at IS NULL)),
        CONSTRAINT rps_cycles_result_reason_check CHECK (
          result_json IS NULL
          OR result_json->>'reason' IN (${list(RPS_CYCLE_REASONS)})
        ),
        -- A revealed pick carries the nonce it was hashed with, or it cannot be
        -- checked against the commit ever again (PDD §9.2).
        CONSTRAINT rps_cycles_p1_reveal_shape_check
          CHECK ((p1_reveal IS NULL) = (p1_reveal_nonce IS NULL)),
        CONSTRAINT rps_cycles_p2_reveal_shape_check
          CHECK ((p2_reveal IS NULL) = (p2_reveal_nonce IS NULL)),
        -- A reveal without a commit is a pick nobody sealed.
        CONSTRAINT rps_cycles_p1_commit_first_check
          CHECK (p1_reveal IS NULL OR p1_commit IS NOT NULL),
        CONSTRAINT rps_cycles_p2_commit_first_check
          CHECK (p2_reveal IS NULL OR p2_commit IS NOT NULL)
      )
    `);

    /*
     * The forfeit job's question: which windows have closed and not resolved?
     *
     * The delayed job names its own cycle, so this index is for the sweep that
     * catches windows whose job was lost — a Redis flush, a queue drained by
     * hand — which is the case PDD §9.2's "even if no client is connected"
     * ultimately protects against.
     */
    await queryRunner.query(
      `CREATE INDEX rps_cycles_open_idx ON rps_cycles (closes_at) WHERE resolved_at IS NULL`,
    );

    /*
     * `new.rps_fallback` is catalogued as a placeholder on every database
     * migrated before P58 wrote its copy; this fills those rows, and only the
     * ones no administrator has touched (P46's `fillTemplatePlaceholders`).
     */
    await fillTemplatePlaceholders(queryRunner, ['new.rps_fallback']);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS rps_cycles`);
    await queryRunner.query(`DROP TABLE IF EXISTS rps_games`);
  }
}
