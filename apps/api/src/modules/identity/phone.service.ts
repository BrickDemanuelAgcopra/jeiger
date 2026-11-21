/**
 * The phone half of `AUTH-1`, and all of `AUTH-2`'s account side.
 *
 * Three flows, one file, because they share a shape and differ only in what a
 * verified code entitles the holder to:
 *
 * ```
 * start(register)      ─▶ code ─▶ registerWithPhone()  ─▶ new account + session
 * start(verify_phone)  ─▶ code ─▶ confirmPhone()       ─▶ number attached to an
 *                                                          existing account
 * ```
 *
 * **The number is checked twice, and the second check is the real one.**
 * `start()` refuses obvious dead ends — registering a number that already has an
 * account, or attaching one to a second account — so a person is not made to
 * wait for an SMS to be told no. But the challenge lives for minutes, and an
 * account can be created in that window, so the same question is asked again
 * after the code is confirmed, where the answer is a UNIQUE index rather than a
 * `SELECT`. `PhoneAlreadyRegisteredError` from the second check is the one that
 * cannot be raced.
 *
 * **Registration availability is checked at `start()`, not at the end.** The
 * SMS costs money and cannot be recalled, so a caller from a country that may
 * not register is refused *before* a message is sent, and again on the way in
 * to the transaction because the config row can change between the two.
 *
 * **Changing a phone number verifies the new one before dropping the old.**
 * `confirmPhone` writes the new number and its verification in one statement;
 * until that succeeds the account keeps whatever it had. A "remove my number"
 * path is not here — `AUTH-5` makes a verified number the precondition for Date
 * Mode, so removing one has effects that belong with the module that owns that
 * toggle, and nothing in the documents asks for it. Recorded as PRD §12
 * question 23.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AuthSessionResponse, OtpChallengeResponse } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuthResponseFactory } from './auth-response.factory.js';
import { IdentityEvents } from './identity.events.js';
import { PasswordHasher, assertDisplayNameHidesPassword } from './crypto/password-hasher.js';
import { normalisePhone } from './crypto/blind-index.js';
import { UserCredential } from './entities/user-credential.entity.js';
import {
  OtpRejectedError,
  PhoneAlreadyRegisteredError,
  type RequestContext,
} from './identity.types.js';
import { OtpService } from './otp/otp.service.js';
import { RegistrationAvailability } from './registration-availability.service.js';
import { SessionService } from './session/session.service.js';
import { UserStore } from './user-store.service.js';

export interface StartPhoneRegistrationInput {
  readonly phone: string;
  readonly country?: string | undefined;
  readonly locale?: string | undefined;
  readonly ipHash: string | null;
}

export interface RegisterWithPhoneInput {
  readonly challengeId: string;
  readonly code: string;
  readonly password: string;
  readonly displayName?: string | undefined;
  readonly country?: string | undefined;
  readonly locale?: string | undefined;
}

@Injectable()
export class PhoneService {
  private readonly logger = new Logger(PhoneService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly availability: RegistrationAvailability,
    private readonly users: UserStore,
    private readonly otp: OtpService,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly responses: AuthResponseFactory,
    private readonly events: IdentityEvents,
  ) {}

  /**
   * Begin registering by phone: check availability, then send a code.
   *
   * A number that already has an account is refused here rather than at the
   * end. That is a disclosure — it says the number is registered — and it is
   * accepted knowingly: the alternative is sending a code that cannot be used
   * for anything, which teaches the user nothing and pays the SMS vendor for it. The
   * `@OtpThrottle()` bucket and the per-phone hourly ceiling are what stop it
   * being an enumeration tool at scale, and the same trade is documented for
   * the registration 409 in `auth-error.mapper.ts`.
   */
  async startRegistration(
    input: StartPhoneRegistrationInput,
    context: RequestContext,
  ): Promise<OtpChallengeResponse> {
    const country = input.country ?? context.country;
    await this.availability.assertOpen(country, context);

    const phone = normalisePhone(input.phone);
    if ((await this.users.findByPhone(phone)) !== null) {
      throw new PhoneAlreadyRegisteredError();
    }

    const locale = input.locale ?? context.locale;
    return this.otp.start({
      phone,
      purpose: 'register',
      ipHash: input.ipHash,
      ...(country === undefined ? {} : { country }),
      ...(locale === undefined ? {} : { locale }),
    });
  }

  /**
   * Begin attaching a number to an existing account.
   *
   * No availability check: the account already exists, and a country that
   * stopped accepting registrations should not stop its existing users adding a
   * phone number — that would silently strip them of Date Mode.
   */
  async startVerification(
    userId: string,
    phone: string,
    context: RequestContext,
    ipHash: string | null,
  ): Promise<OtpChallengeResponse> {
    const normalised = normalisePhone(phone);

    const existing = await this.users.findByPhone(normalised);
    // Someone else's number is refused; the caller's own is allowed through, so
    // that re-verifying a number you already hold works rather than 409-ing.
    if (existing !== null && existing.id !== userId) throw new PhoneAlreadyRegisteredError();

    return this.otp.start({
      phone: normalised,
      purpose: 'verify_phone',
      userId,
      ipHash,
      ...(context.country === undefined ? {} : { country: context.country }),
      ...(context.locale === undefined ? {} : { locale: context.locale }),
    });
  }

  /** Finish registering by phone: confirm the code, create the account, sign in. */
  async registerWithPhone(
    input: RegisterWithPhoneInput,
    context: RequestContext,
  ): Promise<AuthSessionResponse> {
    const verified = await this.otp.verify(input.challengeId, input.code);
    if (verified.purpose !== 'register') {
      // A code issued to attach a number to an existing account must not create
      // one. The purpose is checked here as well as inside the store because
      // this is the boundary where it *grants* something.
      throw new OtpRejectedError('invalid', 'That code is not correct.');
    }

    const country = input.country ?? verified.country ?? context.country;
    await this.availability.assertOpen(country, context);

    assertDisplayNameHidesPassword(input.displayName, input.password);
    await this.passwords.assertPolicy(input.password);
    const passwordHash = await this.passwords.hash(input.password);

    const user = await this.dataSource.transaction(async (manager) => {
      const created = await this.users.create(
        {
          phone: verified.phone,
          // The OTP is the proof. Unlike the email path, which sends a link and
          // waits, this account arrives with its identifier already confirmed.
          phoneVerified: true,
          displayName: input.displayName ?? null,
          country: country ?? null,
          locale: input.locale ?? verified.locale ?? context.locale ?? null,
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
    // After the transaction commits — see `identity.events.ts`.
    await this.events.registered(user, 'phone');
    this.logger.log(`registered user ${user.id} by phone`);
    return this.responses.build(user, session);
  }

  /**
   * Finish attaching a number: confirm the code, write the column pair.
   *
   * Returns the account as the caller now sees it, so a settings screen updates
   * without a second request — and so `phoneVerified` flips in the same
   * response that made it true.
   */
  async confirmPhone(
    userId: string,
    challengeId: string,
    code: string,
  ): Promise<AuthSessionResponse['user']> {
    const verified = await this.otp.verify(challengeId, code);
    if (verified.purpose !== 'verify_phone' || verified.userId !== userId) {
      // The challenge belongs to a different account, or to the registration
      // flow. Either way the holder of this session did not earn it.
      throw new OtpRejectedError('invalid', 'That code is not correct.');
    }

    await this.users.setVerifiedPhone(userId, verified.phone);

    const user = await this.users.findById(userId);
    if (user === null) throw new OtpRejectedError('expired', 'That code has expired.');

    this.logger.log(`verified a phone number for user ${userId}`);
    return this.users.toAuthenticatedUser(user);
  }
}
