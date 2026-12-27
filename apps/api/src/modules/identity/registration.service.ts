/**
 * Registration by email (`AUTH-1`, the email half; `phone-registration.service.ts`
 * is the other).
 *
 * The availability gate — "may this country and platform register at all" —
 * moved to `RegistrationAvailability` when P11 added a second way in, because a
 * rule only one path consults is a rule with a bypass. What is left here is the
 * account itself.
 *
 * **The account is one transaction.** User row, credential row — an account
 * whose password did not save is an account nobody can ever log into, and a
 * `users` row with no credential is indistinguishable from a legitimate
 * social-only account. The session is opened *after* the transaction commits,
 * because a session for a user that rolled back would be a live credential
 * pointing at nothing.
 *
 * The verification code is sent last and cannot fail the registration; see
 * `EmailVerificationService.send`.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AuthSessionResponse } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuthResponseFactory } from './auth-response.factory.js';
import { IdentityEvents } from './identity.events.js';
import { PasswordHasher, assertDisplayNameHidesPassword } from './crypto/password-hasher.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { EmailVerificationService } from './email-verification.service.js';
import { type RequestContext } from './identity.types.js';
import { RegistrationAvailability } from './registration-availability.service.js';
import { SessionService } from './session/session.service.js';
import { UserStore } from './user-store.service.js';

export interface RegistrationInput {
  readonly email: string;
  readonly password: string;
  readonly displayName?: string | undefined;
  readonly country?: string | undefined;
  readonly locale?: string | undefined;
}

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly availability: RegistrationAvailability,
    private readonly users: UserStore,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly responses: AuthResponseFactory,
    private readonly verification: EmailVerificationService,
    private readonly events: IdentityEvents,
  ) {}

  async register(input: RegistrationInput, context: RequestContext): Promise<AuthSessionResponse> {
    const country = input.country ?? context.country;
    await this.availability.assertOpen(country, context);

    // Checked before the transaction so that a policy failure costs no writes,
    // and hashed before it so the ~50 ms of Argon2 is not holding a row lock.
    assertDisplayNameHidesPassword(input.displayName, input.password);
    await this.passwords.assertPolicy(input.password);
    const passwordHash = await this.passwords.hash(input.password);

    const user = await this.dataSource.transaction(async (manager) => {
      const created = await this.users.create(
        {
          email: input.email,
          displayName: input.displayName ?? null,
          country: country ?? null,
          locale: input.locale ?? context.locale ?? null,
          // Every registration through this endpoint is a consumer. Business
          // and organizer accounts are made by P19's claim flow and P13's team
          // invitations, which set their own audience — accepting a `userType`
          // from the request body would let anyone self-declare as a business.
          userType: 'consumer',
          // TASK-107b · the storefront it signed up on, for good (ADR-170 §1).
          homeBrandId: context.brand ?? null,
        },
        manager,
      );

      await manager.save(manager.create(UserCredential, { userId: created.id, passwordHash }));

      return created;
    });

    const session = await this.sessions.open(user.id, context);
    await this.verification.send(user, context.ip);
    // After the transaction commits, for the reason `identity.events.ts`
    // records: an event announcing a user that rolled back is worse than a
    // missing one. Fire-and-forget, like the verification email above it.
    await this.events.registered(user, 'email');

    this.logger.log(`registered user ${user.id}`);
    return this.responses.build(user, session);
  }
}
