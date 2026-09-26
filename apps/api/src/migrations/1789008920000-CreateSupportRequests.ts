/**
 * TASK-092g · `PLAN-2` — feature map §39 "Premium value drivers … support-tier
 * routing (priority queue SLA)", §38's support console (ADR-126).
 *
 * `support.priority` was a catalogued perk nothing read. **`support_requests`**
 * is the queue it routes: a member files words, the tier is decided by
 * `can(support.priority)` **when they file** and frozen (a request does not
 * change queues because a plan lapsed while it waited), and `due_at` is the
 * tier's `support.response_sla_hours` from then — `NULL` while no hours are
 * configured. The queue is read in `compareSupportQueue` order.
 *
 * No foreign key to `users`: the module rule, and `AUTH-6` erases the rows
 * through `DataRightsRegistry`. Statuses and tiers are the watched
 * `${list(X)}` form.
 */

import { SUPPORT_REQUEST_STATUSES, SUPPORT_TIERS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateSupportRequests1789008920000 implements MigrationInterface {
  name = 'CreateSupportRequests1789008920000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE support_requests (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id     uuid NOT NULL,
        subject     text NOT NULL,
        body        text NOT NULL,
        tier        text NOT NULL,
        status      text NOT NULL DEFAULT 'open',
        due_at      timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        closed_at   timestamptz,
        closed_by   uuid,
        CONSTRAINT support_requests_tier_check CHECK (tier IN (${list(SUPPORT_TIERS)})),
        CONSTRAINT support_requests_status_check
          CHECK (status IN (${list(SUPPORT_REQUEST_STATUSES)})),
        CONSTRAINT support_requests_subject_check CHECK (char_length(subject) BETWEEN 3 AND 200),
        CONSTRAINT support_requests_body_check CHECK (char_length(body) BETWEEN 10 AND 5000),
        CONSTRAINT support_requests_closed_check
          CHECK ((status = 'closed') = (closed_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX support_requests_queue ON support_requests (tier, due_at, created_at)
         WHERE status <> 'closed'`,
    );
    await queryRunner.query(
      `CREATE INDEX support_requests_user ON support_requests (user_id, created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS support_requests`);
  }
}
