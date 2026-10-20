/**
 * `user.registered` — the one event `modules/identity` publishes (`AUTH-1`).
 *
 * ## Why it exists at all
 *
 * P22's acceptance criterion is that the two default collections are created
 * **on registration**. `modules/content` may not read `users`, and this module
 * may not know that collections exist, so an event is the only mechanism
 * CLAUDE.md leaves. `docs/adr/ADR-029` records the alternative that was
 * rejected: creating the rows lazily on first read alone, which would mean an
 * account that never opens the collections tab never has them — and `COL-2`
 * gifts *from* a shared Wishlist, so a person can be sent a gift link before
 * they have ever looked at one.
 *
 * ## Three publishers, and why it is not one
 *
 * An account can be created three ways — email (`RegistrationService`), phone
 * (`PhoneService`) and social (`OAuthService`) — and each publishes after its
 * own transaction commits. Publishing from `UserStore.create` instead would be
 * one call site and would be **wrong**: that method runs *inside* the
 * transaction, and an event announcing a user that then rolled back is worse
 * than a missing one, because nothing ever retracts it.
 * `test/modules/identity/identity-events.test.ts` sweeps the three services for
 * the call, so a fourth path cannot quietly skip it.
 *
 * ## What the payload carries, and what it does not
 *
 * The account's `userType` and country, because a consumer deciding what to
 * create for a new account may reasonably differ by audience or region. No
 * address, no phone number, no display name: those are `PII_ENCRYPTION_KEY`
 * material or they go stale, and a Redis Stream is a place messages sit for
 * days. A consumer that needs them asks the module that owns them.
 *
 * **A failed publish is logged and never thrown.** The account is already
 * committed and the person is already holding a session; failing their
 * registration because a Redis write blinked would be the worst possible trade.
 * `CollectionService.listMine` calls the same idempotent insert on every read,
 * which is what makes a lost event recoverable rather than permanent.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import {
  PROFILE_BOOTSTRAP,
  type ProfileBootstrapPort,
} from '../profile/directory/profile-bootstrap.port.js';
import type { User } from './entities/user.entity.js';

@Injectable()
export class IdentityEvents {
  private readonly logger = new Logger(IdentityEvents.name);

  constructor(
    private readonly events: EventBusPublisher,
    @Inject(PROFILE_BOOTSTRAP) private readonly profiles: ProfileBootstrapPort,
  ) {}

  /**
   * Announce a new account.
   *
   * @param how Which door they came in by. Carried because it is a fact about
   * the registration rather than about the account, so no consumer has to infer
   * it from which columns are null.
   */
  async registered(user: User, how: 'email' | 'phone' | 'social'): Promise<void> {
    // TASK-125 (q678): the profile row, with the name the person registered
    // with, so every surface that names them (`PROFILE_NAMES`) can. After the
    // commit for the reason the event is, and best-effort for the reason the
    // event is: the account exists either way, and the first profile edit (or
    // the backfill) creates a row that is missing.
    try {
      await this.profiles.createFor(user.id, user.displayName);
    } catch (error) {
      this.logger.error(
        `Could not create the profile row for ${user.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    try {
      await this.events.publish({
        name: 'user.registered',
        actor: { type: 'user', id: user.id },
        subject: { type: 'user', id: user.id },
        payload: {
          userId: user.id,
          userType: user.userType,
          country: user.country,
          method: how,
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not publish user.registered for ${user.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
