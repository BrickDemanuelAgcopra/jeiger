/**
 * Social sign-in, and the account-linking rules (`AUTH-1`, feature map §1).
 *
 * The protocol is `OpenIdClientAdapter`'s. What is here is the decision the
 * documents do not make and that has to be right, because it is an
 * account-takeover boundary: **when does a provider's assertion get to become,
 * or join, a JEIGER account?**
 *
 * | Situation | Result |
 * |---|---|
 * | `(provider, subject)` already linked | sign in as that account |
 * | no link, address **verified**, matches an account | link and sign in |
 * | no link, address verified, no account | create the account |
 * | no link, address **unverified** but matches an account | refuse — `link_requires_password` |
 * | no link, provider returned **no** address | refuse — `email_required` |
 * | unlink that would leave no way in | refuse — `last_credential` |
 *
 * Three of those rows are worth their reasoning.
 *
 * **Auto-linking on an unverified address is a takeover primitive.** A provider
 * that lets a user claim an address without proving it — and some do, for some
 * account types — would otherwise hand over any JEIGER account whose address
 * an attacker knows. The refusal tells the user to sign in with their password
 * first and connect the provider from settings, which is the same act with the
 * proof attached.
 *
 * **A provider that returns no address is refused rather than given an
 * account with neither identifier.** `users_identifier_check` requires an
 * address or a number, and a social-only account with neither would be one
 * nobody could ever recover, reset or contact. Facebook is the case that hits
 * this: the `email` permission can be declined. Recorded as PRD §12 question 20.
 *
 * **The `sub` is the identity, not the address.** Apple issues a private-relay
 * address the user can switch off; Google's address can change. Matching on
 * the address alone would silently unlink an account the day its owner edited
 * it, which is why `user_identities` exists at all.
 *
 * A social sign-in never creates a password credential. `PasswordService.reset`
 * upserts one, which is how such an account acquires one — that is the comment
 * that file already carries.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  OAUTH_APP_STATE_PREFIX,
  type AuthSessionResponse,
  type LinkedIdentity,
  type OauthProvider,
  type OauthStartResponse,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuthResponseFactory } from '../auth-response.factory.js';
import type { User } from '../entities/user.entity.js';
import { IdentityEvents } from '../identity.events.js';
import { OauthRejectedError, type RequestContext } from '../identity.types.js';
import { SessionService } from '../session/session.service.js';
import { UserStore } from '../user-store.service.js';
import { IdentityLinkStore } from './identity-link.store.js';
import { OauthProviderRegistry } from './oauth-provider.registry.js';
import { OauthStateStore } from './oauth-state.store.js';
import { OIDC_CLIENT, type OidcClient, type OidcIdentity } from './oidc.types.js';

/** Apple's first-login profile, as the callback received it. */
export interface AppleFirstLoginHint {
  readonly firstName?: string | undefined;
  readonly lastName?: string | undefined;
  readonly email?: string | undefined;
}

export interface OauthCallbackInput {
  readonly provider: OauthProvider;
  readonly code: string;
  readonly state: string;
  /** The redirect's `iss` (RFC 9207), when the provider sent one. */
  readonly issuer?: string | undefined;
  /** The phone app's secret, for a flow it started (`appChallenge`). */
  readonly appVerifier?: string | undefined;
  readonly appleUser?: AppleFirstLoginHint | undefined;
}

@Injectable()
export class OauthService {
  private readonly logger = new Logger(OauthService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly providers: OauthProviderRegistry,
    @Inject(OIDC_CLIENT) private readonly client: OidcClient,
    private readonly states: OauthStateStore,
    private readonly links: IdentityLinkStore,
    private readonly users: UserStore,
    private readonly sessions: SessionService,
    private readonly responses: AuthResponseFactory,
    private readonly events: IdentityEvents,
  ) {}

  /** Which providers a client should offer. Off is the shipped default. */
  async available(): Promise<OauthProvider[]> {
    return this.providers.enabled();
  }

  /**
   * Begin an authorization request.
   *
   * `linkToUserId` is recorded **now**, not read from the callback: the
   * callback arrives from a browser redirect that may carry no session, and
   * trusting a claim in it would let anyone attach their provider account to
   * somebody else's JEIGER account.
   *
   * `appChallenge` marks a flow the phone app started. Its `state` says so to
   * the website, which hands the answer on, and only the app that holds the
   * secret behind the hash can finish it.
   */
  async start(
    provider: OauthProvider,
    linkToUserId?: string,
    appChallenge?: string,
  ): Promise<OauthStartResponse> {
    const settings = await this.providers.resolve(provider);
    if (settings === undefined) {
      throw new OauthRejectedError('provider_disabled', 'That sign-in method is not available.');
    }

    const request = await this.client.authorize({
      provider,
      redirectUri: settings.redirectUri,
      ...(appChallenge === undefined ? {} : { statePrefix: OAUTH_APP_STATE_PREFIX }),
    });

    const expiresAt = await this.states.save(request.state, {
      provider,
      codeVerifier: request.codeVerifier,
      nonce: request.nonce,
      redirectUri: settings.redirectUri,
      ...(linkToUserId === undefined ? {} : { linkToUserId }),
      ...(appChallenge === undefined ? {} : { appChallenge }),
      startedAt: Date.now(),
    });

    return {
      authorizationUrl: request.authorizationUrl,
      state: request.state,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Complete a sign-in.
   *
   * Only reached when the flow was *not* started for linking; the controller
   * routes a linking callback to `completeLink` instead, so the two outcomes —
   * a new session versus a row on an existing account — cannot be confused by
   * an input.
   */
  async completeSignIn(
    input: OauthCallbackInput,
    context: RequestContext,
  ): Promise<AuthSessionResponse> {
    const { identity, flow } = await this.exchange(input);
    if (flow.linkToUserId !== undefined) {
      // The state says this was a link, so it must not mint a session.
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    const user = await this.resolveAccount(identity, input.appleUser, context.brand ?? null);
    const session = await this.sessions.open(user.id, context);

    this.logger.log(`user ${user.id} signed in with ${identity.provider}`);
    return this.responses.build(user, session);
  }

  /** Complete a "connect this provider to my account" flow. */
  async completeLink(input: OauthCallbackInput): Promise<LinkedIdentity[]> {
    const { identity, flow } = await this.exchange(input);
    const userId = flow.linkToUserId;
    if (userId === undefined) {
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    const existing = await this.links.findBySubject(identity.provider, identity.subject);
    if (existing !== null && existing.userId !== userId) {
      throw new OauthRejectedError(
        'already_linked',
        'That account is already connected to a different JEIGER account.',
      );
    }
    if (existing === null) {
      await this.links.link(userId, identity.provider, identity.subject, identity.email);
    }

    return this.list(userId);
  }

  /** The connected-accounts screen. */
  async list(userId: string): Promise<LinkedIdentity[]> {
    const [rows, user] = await Promise.all([
      this.links.listFor(userId),
      this.users.findById(userId),
    ]);
    const email = user === null ? null : this.users.emailOf(user);
    return rows.map((row) => this.links.toLinkedIdentity(row, email));
  }

  /**
   * Disconnect a provider.
   *
   * Refused when it would leave the account with no way in — no password, no
   * other link. An account that can only be reached through a provider the user
   * has just disconnected is an account nobody can recover, and "recover it by
   * reconnecting" is not available to someone who lost access to the provider.
   */
  async unlink(userId: string, provider: OauthProvider): Promise<LinkedIdentity[]> {
    const [rows, hasPassword] = await Promise.all([
      this.links.listFor(userId),
      this.hasPasswordCredential(userId),
    ]);

    const remaining = rows.filter((row) => row.provider !== provider).length;
    if (!hasPassword && remaining === 0) {
      throw new OauthRejectedError(
        'last_credential',
        'Set a password before disconnecting your last sign-in method.',
      );
    }

    await this.links.unlink(userId, provider);
    return this.list(userId);
  }

  /** Redeem the code against the flow record, or refuse. */
  private async exchange(input: OauthCallbackInput) {
    const flow = await this.states.consume(input.state);
    // An unknown, expired or replayed `state`. All three answer identically:
    // the record is single-use, so "it was valid once" is not a fact worth
    // confirming.
    if (flow === null || flow.provider !== input.provider) {
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    if (flow.appChallenge !== undefined && !provesApp(flow.appChallenge, input.appVerifier)) {
      // The answer reached something other than the app that asked.
      this.logger.warn(`a ${input.provider} sign-in came back without the app's secret`);
      throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
    }

    const identity = await this.client.exchange({
      provider: input.provider,
      code: input.code,
      state: input.state,
      ...(input.issuer === undefined ? {} : { issuer: input.issuer }),
      codeVerifier: flow.codeVerifier,
      nonce: flow.nonce,
      redirectUri: flow.redirectUri,
    });

    return { identity, flow };
  }

  /**
   * The linking rules, in the order of the table in the file header.
   *
   * The whole of it is one transaction only where it writes two rows —
   * creating an account and its link — because an account with no link would
   * sign the same person up again on their next attempt.
   */
  private async resolveAccount(
    identity: OidcIdentity,
    appleUser: AppleFirstLoginHint | undefined,
    homeBrandId: string | null,
  ): Promise<User> {
    const linked = await this.links.findBySubject(identity.provider, identity.subject);
    if (linked !== null) {
      const user = await this.users.findById(linked.userId);
      if (user === null) {
        // The link outlived its account — a deletion between the two. Treated
        // as an unusable sign-in rather than a 500: nothing is broken, the
        // account it named is simply gone.
        throw new OauthRejectedError('exchange_failed', 'That sign-in could not be completed.');
      }
      await this.links.touch(linked.id);
      await this.captureAppleProfile(user, identity, appleUser);
      return user;
    }

    // Apple sends the address in the form post on the *first* authorization
    // when the user chose to hide it; the ID token carries the relay address
    // either way, so this only fills a gap.
    const email = identity.email ?? appleUser?.email ?? null;
    if (email === null) {
      throw new OauthRejectedError(
        'email_required',
        'That account did not share an email address, which JEIGER needs to create an account.',
      );
    }

    const existing = await this.users.findByEmail(email);
    if (existing !== null) {
      if (!identity.emailVerified) {
        throw new OauthRejectedError(
          'link_requires_password',
          'Sign in with your password first, then connect this account from your settings.',
        );
      }
      await this.links.link(existing.id, identity.provider, identity.subject, email);
      await this.captureAppleProfile(existing, identity, appleUser);
      this.logger.log(`linked ${identity.provider} to existing user ${existing.id}`);
      return existing;
    }

    if (!identity.emailVerified) {
      throw new OauthRejectedError(
        'link_requires_password',
        'That account’s email address is not verified with the provider.',
      );
    }

    return this.createFrom(identity, email, appleUser, homeBrandId);
  }

  /** A brand-new account from a verified provider assertion, plus its link. */
  private async createFrom(
    identity: OidcIdentity,
    email: string,
    appleUser: AppleFirstLoginHint | undefined,
    /** TASK-107b · the storefront the account signs up on (ADR-170 §1). */
    homeBrandId: string | null,
  ): Promise<User> {
    const displayName = identity.displayName ?? appleNameOf(appleUser);

    const user = await this.dataSource.transaction(async (manager) => {
      const created = await this.users.create(
        {
          email,
          // The provider verified it, and the linking rules only reach here
          // when it did. Sending our own verification link would ask the user
          // to prove something a trusted party has already proved.
          emailVerified: true,
          displayName,
          country: null,
          locale: null,
          // Every social registration is a consumer, for the reason the email
          // path gives: accepting an audience from the request would let anyone
          // self-declare as a business.
          userType: 'consumer',
          homeBrandId,
        },
        manager,
      );

      await this.links.link(created.id, identity.provider, identity.subject, email, manager);
      return created;
    });

    // No password credential, deliberately: `PasswordService.reset` upserts one,
    // which is how such an account acquires a password if it ever wants one.
    // After the transaction commits — see `identity.events.ts`.
    await this.events.registered(user, 'social');
    this.logger.log(`created user ${user.id} from a ${identity.provider} sign-in`);
    return user;
  }

  /**
   * Fill in a display name Apple sent once, if the account has none.
   *
   * `setDisplayNameIfEmpty` is a conditional update, so a name a person typed
   * is never overwritten by a hint — including one typed between the read and
   * the write.
   */
  private async captureAppleProfile(
    user: User,
    identity: OidcIdentity,
    appleUser: AppleFirstLoginHint | undefined,
  ): Promise<void> {
    if (user.displayName !== null) return;

    const name = identity.displayName ?? appleNameOf(appleUser);
    if (name !== null) await this.users.setDisplayNameIfEmpty(user.id, name);
  }

  /**
   * Does this account have a password?
   *
   * Read through the `users` repository's data source rather than through a
   * credential store, because `PasswordService` owns that table and this is a
   * yes/no question about the same module's own data. It is the one query in
   * this file that is not a store call, and it exists so `unlink` cannot strand
   * an account.
   */
  private async hasPasswordCredential(userId: string): Promise<boolean> {
    const rows: unknown[] = await this.dataSource.query(
      'SELECT 1 FROM user_credentials WHERE user_id = $1 LIMIT 1',
      [userId],
    );
    return rows.length > 0;
  }
}

/** `firstName lastName`, or whichever half Apple sent, or null. */
function appleNameOf(hint: AppleFirstLoginHint | undefined): string | null {
  const parts = [hint?.firstName, hint?.lastName].filter(
    (part): part is string => part !== undefined && part.length > 0,
  );
  return parts.length === 0 ? null : parts.join(' ');
}

function provesApp(challenge: string, verifier: string | undefined): boolean {
  return (
    verifier !== undefined && createHash('sha256').update(verifier).digest('hex') === challenge
  );
}
