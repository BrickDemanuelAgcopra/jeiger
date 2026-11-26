/**
 * A doubles partner invited by email, and the tournament notices — TASK-244i
 * (`TRN-4`, `TRN-9`; PDD §8.14, PRD §12 q1366, q1368).
 *
 * ## What changes
 *
 * `tournament_entry_members` already carried `invite_token_hash` (TASK-244b
 * reserved it). It gains the invitee's address, **sealed** through
 * `CONTACT_VAULT` (`tournament_entry_members.email`, AES-256-GCM with the
 * column as AAD) beside its blind index — never in clear. A member invited by
 * email has no `user_id` until somebody signs in and claims the invitation
 * with the emailed token; only the token's SHA-256 is stored, and it is unique
 * while it stands, so a claim finds one row or none.
 *
 * 1. `invite_email_encrypted bytea`, `invite_email_index text` — nullable.
 * 2. `tournament_entry_members_email_invite_check`: an address is held only on
 *    a row with no account (a claim forgets it in the same statement that
 *    binds the account).
 * 3. A partial unique index on `invite_token_hash`.
 * 4. The eight tournament notice templates (`events.tournament_*`) are written
 *    by `insertTemplateDefaults` and given their copy by
 *    `fillTemplatePlaceholders`, which touches a row only while it is still the
 *    seeder's own (the q1012 arrangement).
 *
 * **Backward-compatible.** Nullable columns, a CHECK every existing row passes
 * (none holds an address) and an index; the release before reads none of them
 * and sends none of the templates. `down` drops the columns and the index; the
 * template rows stay (copy is never reversed).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';
import { TOURNAMENT_COPY } from '../modules/notification/seed/tournament-copy.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class TournamentPartnerEmailInvites1789014300000 implements MigrationInterface {
  name = 'TournamentPartnerEmailInvites1789014300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tournament_entry_members
         ADD COLUMN invite_email_encrypted bytea,
         ADD COLUMN invite_email_index text,
         ADD CONSTRAINT tournament_entry_members_email_invite_check
           CHECK (invite_email_encrypted IS NULL OR user_id IS NULL),
         ADD CONSTRAINT tournament_entry_members_email_index_check
           CHECK ((invite_email_encrypted IS NULL) = (invite_email_index IS NULL))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX tournament_entry_members_invite_token_key
         ON tournament_entry_members (invite_token_hash) WHERE invite_token_hash IS NOT NULL`,
    );
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, Object.keys(TOURNAMENT_COPY));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS tournament_entry_members_invite_token_key`);
    await queryRunner.query(
      `ALTER TABLE tournament_entry_members
         DROP CONSTRAINT IF EXISTS tournament_entry_members_email_index_check,
         DROP CONSTRAINT IF EXISTS tournament_entry_members_email_invite_check,
         DROP COLUMN IF EXISTS invite_email_index,
         DROP COLUMN IF EXISTS invite_email_encrypted`,
    );
  }
}
