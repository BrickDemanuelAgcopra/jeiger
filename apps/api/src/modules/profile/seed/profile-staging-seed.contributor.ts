/**
 * The profile module's staging seed: Date Mode for the two staging daters
 * (P75 · PDD §19 step 3; `DATE-1`, `VER-1`).
 *
 * PDD §19 step 3 is "Date Events and RPS for verified users in pilot cities",
 * and its evidence is `can()` resolved for a real person — which on staging
 * means an account with Date Mode on, because `event.create.date` and
 * `rps.challenge` are both Date-Mode keys at PDD §6 step 3. No staging account
 * could reach it: the toggle needs a verified phone, and a staging deployment
 * has neither Telnyx keys nor the console sink (which refuses `NODE_ENV=production`).
 *
 * So this writes `profiles.dating_enabled` for `STAGING_DATER_KEYS`, with the
 * home city the rest of the fixture uses — the operator's-decision shape every
 * other contributor has. Two things it deliberately does **not** write:
 *
 * - **the `photo_verified` badge.** A release that manufactured a verification
 *   would make "verified" mean "seeded". `pilot-date-events.sh` grants it to
 *   the primary through `POST /admin/users/:id/badges` — audited, with a
 *   reason — and leaves the secondary unverified, which is the probe that
 *   shows the pilot refusing somebody;
 * - **`user.mode_changed`.** The event feeds the people index; the probes ask
 *   `can()`, which reads the column. A dater who should appear in a deck is a
 *   `search:reindex people` away, and that is reported as deferred.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { STAGING_DATER_KEYS, stagingAccount } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { StagingSeedRegistry } from '../../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../../infra/staging-seed/staging-seed.types.js';
import { SEED_LOCATION_KIND, SEED_PRIMARY_CITY } from '../../geo/staging-seed.contributor.js';
import { SEED_ACCOUNT_KIND } from '../../identity/staging-seed.contributor.js';

@Injectable()
export class ProfileStagingSeedContributor implements StagingSeedContributor, OnModuleInit {
  private readonly logger = new Logger(ProfileStagingSeedContributor.name);

  readonly name = 'profile';
  /** After the accounts (50); before entitlements (60) is immaterial. */
  readonly order = 55;
  readonly needs = [SEED_ACCOUNT_KIND];

  constructor(
    private readonly registry: StagingSeedRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    // The fixture city when the geo contributor wrote one; none when the
    // GeoNames import supplied the hierarchy (it then publishes the country only).
    let homeLocationId: string | null = null;
    try {
      homeLocationId = ledger.get(SEED_LOCATION_KIND, SEED_PRIMARY_CITY);
    } catch {
      homeLocationId = null;
    }

    let written = 0;
    for (const key of STAGING_DATER_KEYS) {
      const account = stagingAccount(key);
      if (account === undefined) continue;
      const userId = ledger.get(SEED_ACCOUNT_KIND, key);
      // Declarative on every run: a release puts the daters back in Date Mode
      // even if somebody turned it off on staging last week (the P41a rule for
      // flags — staging is long-lived and people toggle things in it).
      // oxlint-disable-next-line no-await-in-loop -- two rows; one statement at a time is the point.
      await this.dataSource.query(
        `INSERT INTO profiles (user_id, display_name, dating_enabled, dating_changed_at, home_location_id)
         VALUES ($1, $2, true, now(), $3)
         ON CONFLICT (user_id) DO UPDATE
            SET dating_enabled = true,
                home_location_id = COALESCE(profiles.home_location_id, EXCLUDED.home_location_id),
                display_name = COALESCE(profiles.display_name, EXCLUDED.display_name)`,
        [userId, account.displayName, homeLocationId],
      );
      written += 1;
    }

    this.logger.log(`staging seed: Date Mode on for ${String(written)} dater(s)`);
    return {
      written: { profiles: written },
      deferred: {
        photo_verified:
          'never seeded: pilot-date-events.sh grants it to dater-primary through the audited ' +
          'admin badge route, and dater-secondary stays unverified on purpose',
        people_index:
          'rows written here emit no user.mode_changed; run `search:reindex people` for the ' +
          'daters to appear in a deck',
      },
    };
  }
}
