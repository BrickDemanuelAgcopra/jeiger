/**
 * The two configuration rows whose shipped defaults are wrong for staging
 * (`CFG-1`).
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * ## This is deliberately two rows, not a page of preferences
 *
 * Almost every catalogued default is right in staging — that is what makes it a
 * default. A seeder that restated thirty of them would be noise nobody reads,
 * and would make the two that matter invisible. So each row here names the
 * concrete failure it prevents, and a row that cannot name one does not belong.
 *
 * ### 1. `security.mfa_required_for_internal_roles` → `false`
 *
 * It ships **on** (ADR-014: "the admin surface reaches every user record"), and
 * with it on `POST /auth/login` answers the seeded Super Admin with an
 * `MfaChallengeResponse` and no tokens. PRD §12 question 204 wrote down what
 * that costs: the deploy gate "cannot tell it from a broken login", so every
 * release would fail on a login that is working exactly as designed. The
 * Playwright admin suite has the same problem and no way to solve a TOTP
 * prompt.
 *
 * The better answer exists and is not this one: enrol a TOTP secret derived from
 * `STAGING_SEED_SECRET` and let the gate compute the code. That needs a TOTP
 * implementation in `smoke.sh` (bash, so `oathtool`) and in the Playwright
 * fixtures, which is P41b's at the earliest. Recorded as an open question rather
 * than left as a surprise.
 *
 * ### 2. `notification.web_base_url` → the staging consumer origin
 *
 * It ships `https://jeiger.app`, which is **production**. Every verification
 * link, reset link, unsubscribe link and universal link a staging environment
 * sends therefore points at production — where the token does not exist, so the
 * reader sees an error page and the staging flow cannot be completed at all.
 * That is a broken environment whose cause is one row nobody looked at.
 *
 * The origin arrives as `STAGING_SEED_WEB_BASE_URL`, which the chart derives
 * from the same `jeiger.host` helper the consumer Ingress uses — so it cannot
 * name a host the environment does not serve. When it is absent (a developer
 * running the seed by hand) the row is left alone and reported as deferred,
 * because guessing `localhost:3000` would be a wrong value written confidently.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { ConfigStore, GLOBAL_SCOPE } from './config-store.service.js';

@Injectable()
export class ConfigStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(ConfigStagingSeedContributor.name);

  readonly name = 'config';
  /** Before the accounts, so the login they are created for already works. */
  readonly order = 30;

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly config: ConfigStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(): Promise<StagingSeedOutcome> {
    let written = 0;
    const deferred: Record<string, string> = {};

    // `actorId: null` — the seeder is not a person, and `admin_audit` records it
    // as such rather than attributing the change to whoever happened to deploy.
    await this.config.set('security.mfa_required_for_internal_roles', GLOBAL_SCOPE, false, null);
    written += 1;

    const webBaseUrl = process.env['STAGING_SEED_WEB_BASE_URL']?.trim() ?? '';
    if (webBaseUrl.length > 0) {
      await this.config.set('notification.web_base_url', GLOBAL_SCOPE, webBaseUrl, null);
      written += 1;
    } else {
      deferred['notification.web_base_url'] =
        'STAGING_SEED_WEB_BASE_URL is not set, so the shipped https://jeiger.app is left in ' +
        'place — every link this environment sends will point at production until it is set';
    }

    this.logger.log(`staging seed: ${String(written)} config row(s) written`);
    return {
      written: { config: written },
      ...(Object.keys(deferred).length > 0 ? { deferred } : {}),
    };
  }
}
