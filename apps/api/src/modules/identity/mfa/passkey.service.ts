/**
 * WebAuthn passkeys (`AUTH-4`: "passkeys/biometrics").
 *
 * A passkey is a key pair whose private half never leaves the authenticator, so
 * this file stores only public keys and counters and a database disclosure
 * yields nothing signable. That is the property that makes passkeys worth
 * having: there is no shared secret to phish, and the assertion is bound to the
 * origin, so a convincing copy of the sign-in page cannot relay one.
 *
 * **Three things carry the security of the flow, and none of them is optional.**
 *
 * 1. **The challenge comes from the server and is consumed on presentation.**
 *    `MfaChallengeStore` mints it, and `@simplewebauthn/server` is handed the
 *    stored value as `expectedChallenge`. Letting the caller supply the
 *    challenge — which the library's signature permits — would make every
 *    assertion replayable.
 * 2. **The origin and the RP id are checked against configuration**, not
 *    against the request's own headers. `WebAuthnRelyingParty` explains why.
 * 3. **The signature counter must not go backwards.** An authenticator that
 *    reports a counter increments it on every assertion, so a value at or below
 *    the stored one means a cloned credential. Many passkeys report a constant
 *    zero — Apple's do — so the rule is "a *non-zero* counter must increase",
 *    which is the check the spec actually asks for (WebAuthn L3 §6.1.1 step 21).
 *
 * **Biometric fallback is recorded, not invented.** The authenticator's BE/BS
 * flags come back as `credentialDeviceType` and `credentialBackedUp`, and they
 * are stored because they are the difference between a credential that survives
 * a lost phone and one that does not. `MfaService` is what acts on them.
 *
 * `excludeCredentials` is populated on registration so a user cannot enrol the
 * same authenticator twice and end up with two rows that are one device.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type EntityManager } from 'typeorm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { PasskeySummary } from '@jeiger/contracts';

import { UserPasskey, type PasskeyAttachment } from '../entities/user-passkey.entity.js';
import { WEBAUTHN_TIMEOUT_MS } from '../identity.constants.js';
import { MfaChallengeStore } from './mfa-challenge.store.js';
import { WebAuthnRelyingParty } from './webauthn-relying-party.js';

/** Options plus the handle the client sends back with the answer. */
export interface IssuedRegistrationOptions {
  readonly challengeId: string;
  readonly expiresAt: Date;
  readonly options: PublicKeyCredentialCreationOptionsJSON;
}

export interface IssuedAuthenticationOptions {
  readonly challengeId: string;
  readonly expiresAt: Date;
  readonly options: PublicKeyCredentialRequestOptionsJSON;
}

/** A verified assertion: whose credential it was, and the row it matched. */
export interface VerifiedAssertion {
  readonly userId: string;
  readonly passkey: UserPasskey;
}

/** Why a registration or an assertion did not verify. Coarse by design. */
export type PasskeyFailure = 'challenge' | 'verification' | 'unknown_credential' | 'counter';

export class PasskeyVerificationError extends Error {
  constructor(readonly failure: PasskeyFailure) {
    super('The passkey could not be verified.');
    this.name = 'PasskeyVerificationError';
  }
}

@Injectable()
export class PasskeyService {
  private readonly logger = new Logger(PasskeyService.name);

  constructor(
    @InjectRepository(UserPasskey) private readonly passkeys: Repository<UserPasskey>,
    private readonly challenges: MfaChallengeStore,
    private readonly relyingParty: WebAuthnRelyingParty,
  ) {}

  async listFor(userId: string): Promise<UserPasskey[]> {
    return this.passkeys.find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  async countFor(userId: string): Promise<number> {
    return this.passkeys.count({ where: { userId } });
  }

  /* ----------------------------------------------------------- registration */

  /**
   * @param accountLabel The address or number the user signs in with. It is
   * what the authenticator's own passkey list shows, so it has to be something
   * they recognise among several accounts.
   */
  async registrationOptions(
    userId: string,
    accountLabel: string,
    displayName: string,
    country?: string | null,
  ): Promise<IssuedRegistrationOptions> {
    const rp = await this.relyingParty.resolve(country);
    const existing = await this.listFor(userId);

    const options = await generateRegistrationOptions({
      rpName: rp.rpName,
      rpID: rp.rpId,
      userName: accountLabel,
      userDisplayName: displayName,
      // The account's own uuid as the user handle, so a discoverable credential
      // resolves back to this account without a lookup table. It is a
      // surrogate key and is already public to its owner.
      userID: new TextEncoder().encode(userId),
      timeout: WEBAUTHN_TIMEOUT_MS,
      attestationType: 'none',
      excludeCredentials: existing.map((passkey) => ({
        id: passkey.credentialId,
        transports: passkey.transports,
      })),
      authenticatorSelection: {
        // `preferred`, not `required`: a discoverable credential is what makes
        // passwordless sign-in work, but demanding it excludes older security
        // keys with no room to store one — and a second factor on a hardware
        // key is still a second factor.
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    const opened = await this.challenges.openChallenge(options.challenge, 'register', userId);
    return { ...opened, options };
  }

  /**
   * Verify a registration and store the credential.
   *
   * `requireUserVerification: false` is deliberate and is the "biometric
   * *fallback*" half of `AUTH-4`: a platform authenticator falls back to the
   * device passcode when a fingerprint fails, and some roaming keys have no
   * user-verification capability at all. Refusing those would turn "add a
   * passkey" into "add a passkey if your hardware is new enough". What the
   * authenticator actually did is recorded — `userVerified` on the result — and
   * the *policy* about whether a factor is strong enough belongs to
   * `MfaService`, not to the parser.
   */
  async register(
    userId: string,
    challengeId: string,
    response: RegistrationResponseJSON,
    label: string | undefined,
    country?: string | null,
  ): Promise<UserPasskey> {
    const challenge = await this.challenges.consumeChallenge(challengeId);
    if (challenge === null || challenge.purpose !== 'register' || challenge.userId !== userId) {
      throw new PasskeyVerificationError('challenge');
    }

    const rp = await this.relyingParty.resolve(country);
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: [...rp.origins],
      expectedRPID: rp.rpId,
      requireUserVerification: false,
    }).catch((error: unknown) => {
      this.logger.warn(
        `passkey registration failed for user ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { verified: false } as const;
    });

    if (!verification.verified) throw new PasskeyVerificationError('verification');
    const info = verification.registrationInfo;

    const row = this.passkeys.create({
      userId,
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey),
      signCount: String(info.credential.counter),
      aaguid: info.aaguid,
      deviceType: info.credentialDeviceType === 'multiDevice' ? 'multi_device' : 'single_device',
      backedUp: info.credentialBackedUp,
      attachment: attachmentOf(response),
      transports: info.credential.transports ?? [],
      label: label ?? defaultLabel(response),
    });

    return this.passkeys.save(row);
  }

  /* --------------------------------------------------------- authentication */

  /**
   * @param userId `null` for the passwordless sign-in flow, which names no
   * account: the browser picks the credential and the assertion tells us who it
   * belongs to. Passing a list of `allowCredentials` there would leak which
   * account has which passkeys to anyone who can type an address.
   */
  async authenticationOptions(
    userId: string | null,
    country?: string | null,
  ): Promise<IssuedAuthenticationOptions> {
    const rp = await this.relyingParty.resolve(country);
    const allowed = userId === null ? [] : await this.listFor(userId);

    const options = await generateAuthenticationOptions({
      rpID: rp.rpId,
      timeout: WEBAUTHN_TIMEOUT_MS,
      ...(allowed.length === 0
        ? {}
        : {
            allowCredentials: allowed.map((passkey) => ({
              id: passkey.credentialId,
              transports: passkey.transports,
            })),
          }),
      // `preferred`. See `register()` — the same argument, and here it also
      // keeps a second-factor prompt from demanding a second biometric on a
      // device that has already verified the user.
      userVerification: 'preferred',
    });

    const opened = await this.challenges.openChallenge(options.challenge, 'authenticate', userId);
    return { ...opened, options };
  }

  /**
   * Verify an assertion.
   *
   * @param expectedUserId Set when the flow already knows whose account this
   * is — the second-factor step of a password login. The credential must belong
   * to that account, or somebody with one valid passkey could satisfy anyone's
   * challenge.
   */
  async verifyAssertion(
    challengeId: string,
    response: AuthenticationResponseJSON,
    expectedUserId: string | null,
    country?: string | null,
  ): Promise<VerifiedAssertion> {
    const challenge = await this.challenges.consumeChallenge(challengeId);
    if (challenge === null || challenge.purpose !== 'authenticate') {
      throw new PasskeyVerificationError('challenge');
    }
    if (challenge.userId !== null && challenge.userId !== expectedUserId) {
      throw new PasskeyVerificationError('challenge');
    }

    const passkey = await this.passkeys.findOne({ where: { credentialId: response.id } });
    if (passkey === null) throw new PasskeyVerificationError('unknown_credential');
    if (expectedUserId !== null && passkey.userId !== expectedUserId) {
      throw new PasskeyVerificationError('unknown_credential');
    }

    const rp = await this.relyingParty.resolve(country);
    const storedCount = Number(passkey.signCount);
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: [...rp.origins],
      expectedRPID: rp.rpId,
      credential: {
        id: passkey.credentialId,
        publicKey: new Uint8Array(passkey.publicKey),
        counter: storedCount,
        transports: passkey.transports,
      },
      requireUserVerification: false,
    }).catch((error: unknown) => {
      this.logger.warn(
        `passkey assertion failed for credential ${passkey.credentialId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { verified: false, authenticationInfo: undefined } as const;
    });

    if (!verification.verified || verification.authenticationInfo === undefined) {
      throw new PasskeyVerificationError('verification');
    }

    const newCounter = verification.authenticationInfo.newCounter;
    // See the header: a counter of zero means "this authenticator does not
    // count", which is normal for a synced passkey. A non-zero counter that
    // failed to advance is a clone, and the credential is refused rather than
    // silently accepted with a stale count.
    if (newCounter !== 0 && newCounter <= storedCount) {
      this.logger.error(
        `passkey ${passkey.id} presented a non-increasing signature counter ` +
          `(${String(storedCount)} → ${String(newCounter)}); refusing as a possible clone.`,
      );
      throw new PasskeyVerificationError('counter');
    }

    await this.passkeys.update(
      { id: passkey.id },
      {
        signCount: String(newCounter),
        lastUsedAt: new Date(),
        // The BS flag can change over a credential's life — a single-device
        // passkey becomes backed up when the user turns on keychain sync — and
        // the "last factor" rule reads it, so it is refreshed on every use
        // rather than frozen at registration.
        backedUp: verification.authenticationInfo.credentialBackedUp,
        deviceType:
          verification.authenticationInfo.credentialDeviceType === 'multiDevice'
            ? 'multi_device'
            : 'single_device',
      },
    );

    return { userId: passkey.userId, passkey };
  }

  /* ---------------------------------------------------------- housekeeping */

  /** Remove one passkey the user picked out of the list. Scoped by `user_id`. */
  async remove(userId: string, id: string): Promise<boolean> {
    const result = await this.passkeys.delete({ id, userId });
    return (result.affected ?? 0) > 0;
  }

  async removeAll(userId: string, manager?: EntityManager): Promise<void> {
    const repository = manager?.getRepository(UserPasskey) ?? this.passkeys;
    await repository.delete({ userId });
  }
}

/** The wire shape of one passkey. Never includes the credential id. */
export function toPasskeySummary(passkey: UserPasskey): PasskeySummary {
  return {
    id: passkey.id,
    label: passkey.label,
    deviceType: passkey.deviceType,
    backedUp: passkey.backedUp,
    attachment: passkey.attachment,
    transports: passkey.transports,
    createdAt: passkey.createdAt.toISOString(),
    lastUsedAt: passkey.lastUsedAt?.toISOString() ?? null,
  };
}

function attachmentOf(response: RegistrationResponseJSON): PasskeyAttachment | null {
  return response.authenticatorAttachment === 'platform' ||
    response.authenticatorAttachment === 'cross-platform'
    ? response.authenticatorAttachment
    : null;
}

/**
 * A name for a passkey the user did not name.
 *
 * Two words rather than a parsed user agent: the settings screen lets them
 * rename it, and "Chrome 141 on Windows 11" ages into a lie the moment the
 * browser updates.
 */
function defaultLabel(response: RegistrationResponseJSON): string {
  return response.authenticatorAttachment === 'cross-platform' ? 'Security key' : 'This device';
}
