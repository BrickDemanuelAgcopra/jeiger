/**
 * Registration by email (`AUTH-1`, the email half; P11 adds phone and OIDC).
 *
 * Two things happen here and they are worth keeping apart.
 *
 * **The availability gate.** Feature map §1 gives the Super Admin
 * "Enable/disable registration by country & platform", which is three config
 * rows (`auth.registration_enabled`, `auth.registration_countries`,
 * `auth.registration_platforms`) and no code that branches on a country name —
 * the CLAUDE.md rule.
 *
 * A rule that is not restricting anything asks nothing of the caller: with
 * `countries.mode = 'all'` and every platform listed — the shipped defaults — a
 * request that states neither registers normally. The moment an administrator
 * *does* restrict either dimension, a caller who will not say which country or
 * platform they are is refused, for the same reason `FlagsService` treats an
 * unanswerable targeting dimension as a non-match: a restriction anyone can
 * escape by omitting a field is not a restriction. The refusal names which of
 * the three rules applied and never its contents — the list is the platform's
 * rollout plan, not the caller's business.
 *
 * **The account itself.** User row, credential row and the first session, in
 * one transaction — an account whose password did not save is an account nobody
 * can ever log into, and a `users` row with no credential is indistinguishable
 * from P11's legitimate social-only account. The session is opened *after* the
 * transaction commits, because a session for a user that rolled back would be a
 * live credential pointing at nothing.
 *
 * The verification email is sent last and cannot fail the registration; see
 * `identity-notifications.service.ts`.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  FLAG_PLATFORMS as CLIENT_PLATFORMS,
  type AuthSessionResponse,
  type ConfigContext,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { ConfigStore } from '../config/config-store.service.js';
import { AuthResponseFactory } from './auth-response.factory.js';
import { PasswordHasher } from './crypto/password-hasher.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { EmailVerificationService } from './email-verification.service.js';
import { RegistrationClosedError, type RequestContext } from './identity.types.js';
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
    private readonly config: ConfigStore,
    private readonly users: UserStore,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly responses: AuthResponseFactory,
    private readonly verification: EmailVerificationService,
  ) {}

  async register(input: RegistrationInput, context: RequestContext): Promise<AuthSessionResponse> {
    const country = input.country ?? context.country;
    await this.assertOpen(country, context);

    // Checked before the transaction so that a policy failure costs no writes,
    // and hashed before it so the ~50 ms of Argon2 is not holding a row lock.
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
        },
        manager,
      );

      await manager.save(manager.create(UserCredential, { userId: created.id, passwordHash }));

      return created;
    });

    const session = await this.sessions.open(user.id, context);
    await this.verification.send(user);

    this.logger.log(`registered user ${user.id}`);
    return this.responses.build(user, session);
  }

  /**
   * The three rules of feature map §1, in the order that produces the most
   * useful refusal: the master switch, then country, then platform.
   */
  private async assertOpen(country: string | undefined, context: RequestContext): Promise<void> {
    // `region` is `ConfigContext`'s name for the country a rule is resolved
    // at — the same value, and the reason a country-scoped override of any of
    // these three keys works without this file knowing a country name.
    const scope: ConfigContext = country === undefined ? {} : { region: country };

    if (!(await this.config.get('auth.registration_enabled', scope))) {
      throw new RegistrationClosedError('disabled');
    }

    const rule = await this.config.get('auth.registration_countries', scope);
    if (rule.mode !== 'all') {
      const listed = country !== undefined && rule.countries.includes(country);
      // An allow-list with an unknown country is a miss; a deny-list with an
      // unknown country is *also* a refusal, because otherwise omitting the
      // field is how you register from a blocked country.
      if (rule.mode === 'allow' ? !listed : country === undefined || listed) {
        throw new RegistrationClosedError('country');
      }
    }

    const platforms = await this.config.get('auth.registration_platforms', scope);
    const restricted = platforms.length < CLIENT_PLATFORMS.length;
    if (restricted && (context.platform === undefined || !platforms.includes(context.platform))) {
      throw new RegistrationClosedError('platform');
    }
  }
}
