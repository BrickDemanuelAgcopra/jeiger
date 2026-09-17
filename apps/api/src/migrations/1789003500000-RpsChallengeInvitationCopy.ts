/**
 * `new.rps_challenge` becomes the invitation — P61 · TASK-061 (`RPS-1`, `CS-4`;
 * PRD §7.1 step 4, PRD §12 q347; ADR-069).
 *
 * No schema change. Under the RPS Challenge the invitee now receives
 * `new.rps_challenge` in place of `new.event_invitation`, so its copy gained the
 * event's time, venue, product pictures and the link's expiry, and its push and
 * inbox rows open the in-app form instead of the event page.
 *
 * A database migrated at P60 already holds the older copy, enabled — which
 * `fillTemplatePlaceholders` will not touch, by design. `refreshSeededTemplateCopy`
 * replaces it only in rows no administrator has saved (`version = 0`, no
 * `updated_by`); an edited row stays exactly as its editor left it.
 *
 * `down()` restores nothing, for the reason `RpsNotificationCopy` gives.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { refreshSeededTemplateCopy } from '../modules/notification/seed/notification-template-defaults.js';

export const P61_TEMPLATE_KEYS = ['new.rps_challenge'] as const;

export class RpsChallengeInvitationCopy1789003500000 implements MigrationInterface {
  name = 'RpsChallengeInvitationCopy1789003500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, P61_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
