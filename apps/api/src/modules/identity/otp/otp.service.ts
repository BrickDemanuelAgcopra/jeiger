/**
 * One-time codes: issue, resend, verify (`AUTH-1` phone path, `AUTH-2`).
 *
 * Feature map §1 gives the Super Admin "OTP length/expiry/retries/resend
 * limits, voice-call fallback", and every one of those five is a config row
 * read here — there is no number in this file that a person tuned.
 *
 * **Five limits, and they are not the same limit.** They are easy to conflate
 * and each stops something different:
 *
 * | Limit | Bounds | Reset by |
 * |---|---|---|
 * | `auth.otp_max_attempts` | wrong guesses at one code | asking for a new challenge |
 * | `auth.otp_resend_limit` | copies of one challenge | asking for a new challenge |
 * | `auth.otp_resend_cooldown_seconds` | how fast copies may follow | waiting |
 * | `auth.otp_max_per_phone_per_hour` | messages to one number, across challenges | the hour |
 * | `auth.otp_max_per_ip_per_hour` | messages from one origin, across challenges | the hour |
 *
 * The last two exist precisely because the first three all reset when a caller
 * starts over. Without them, "three resends" means "three per challenge, and
 * challenges are free" — which is an unbounded SMS bill, and SMS pumping is a
 * fraud whose revenue *is* that bill.
 *
 * **Starting a challenge never says whether the number is known.** `start()`
 * answers the same shape for a number with an account and one without, for the
 * reason `/auth/password/forgot` answers 202 for every address. The purpose
 * decides what the code will be *accepted* for, and that check happens at
 * verification, where the caller has already proved they can receive the code.
 *
 * **The SMS goes through the notification engine; the voice call does not.**
 * `NotificationsService.trigger({channels:['sms']})` enqueues, which is right
 * for a message the user is about to receive. The voice fallback is a user
 * pressing "call me instead" and waiting for an answer, so it is one
 * synchronous call through `VoiceOtpService`. See that file for why voice is
 * not a fifth channel.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { OtpChallengeResponse, OtpChannel, OtpPurpose } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { VoiceOtpService } from '../../notification/providers/voice-otp.service.js';
import { BlindIndex, normalisePhone } from '../crypto/blind-index.js';
import { OtpRejectedError } from '../identity.types.js';
import { OtpStore, type OtpChallengeRecord } from './otp-store.js';
import { OtpThrottle } from './otp-throttle.js';

/** What `start()` needs to know. The caller has already validated the number. */
export interface OtpStartInput {
  readonly phone: string;
  readonly purpose: OtpPurpose;
  /** Set for `verify_phone`; the account the number will be attached to. */
  readonly userId?: string | undefined;
  readonly locale?: string | undefined;
  readonly country?: string | undefined;
  readonly displayName?: string | undefined;
  /** Hashed by the caller (`RequestFingerprint`); null when unknown. */
  readonly ipHash: string | null;
}

/** A verified challenge, handed back so the caller can act on it. */
export interface VerifiedOtp {
  readonly challengeId: string;
  readonly purpose: OtpPurpose;
  /** E.164, normalised — the value that goes into `users`. */
  readonly phone: string;
  readonly userId?: string | undefined;
  readonly locale?: string | undefined;
  readonly country?: string | undefined;
}

/** Every configurable number, read once per request rather than five times. */
interface OtpPolicy {
  readonly length: number;
  readonly ttlSeconds: number;
  readonly maxAttempts: number;
  readonly resendLimit: number;
  readonly cooldownSeconds: number;
  readonly perPhonePerHour: number;
  readonly perIpPerHour: number;
  readonly voiceEnabled: boolean;
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly store: OtpStore,
    private readonly throttle: OtpThrottle,
    private readonly blindIndex: BlindIndex,
    private readonly notifications: NotificationsService,
    private readonly voice: VoiceOtpService,
  ) {}

  /** Issue a new challenge and send the code by SMS. */
  async start(input: OtpStartInput): Promise<OtpChallengeResponse> {
    const policy = await this.policy(input.country);
    const phone = normalisePhone(input.phone);
    const phoneIndex = this.blindIndex.forPhone(phone);

    await this.assertWithinThrottles(phoneIndex, input.ipHash, policy);

    const minted = await this.store.create(
      {
        purpose: input.purpose,
        phoneIndex,
        phone,
        channel: 'sms',
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        ...(input.locale === undefined ? {} : { locale: input.locale }),
        ...(input.country === undefined ? {} : { country: input.country }),
      },
      policy.length,
      policy.ttlSeconds,
    );

    // The cooldown is claimed at issue, not at the first resend: otherwise the
    // very first "resend" is free and arrives on top of the original message.
    await this.store.claimCooldown(minted.challengeId, policy.cooldownSeconds);
    await this.sendSms(minted.record, minted.code, policy, input.displayName);

    this.logger.log(`issued an OTP challenge (${input.purpose}) ${minted.challengeId}`);
    return this.describe(minted.challengeId, minted.record, policy, 'sms', {
      attempts: 0,
      resends: 0,
    });
  }

  /**
   * Send another copy of an existing challenge, by SMS or by voice.
   *
   * A resend is checked against **all five** limits: the per-challenge cap and
   * cooldown, and both hourly ceilings — because a message is a message however
   * it was asked for.
   */
  async resend(
    challengeId: string,
    channel: OtpChannel,
    ipHash: string | null,
  ): Promise<OtpChallengeResponse> {
    const record = await this.requireChallenge(challengeId);
    const policy = await this.policy(record.country);

    if (channel === 'voice' && !policy.voiceEnabled) {
      throw new OtpRejectedError('unavailable', 'Voice delivery is not available.');
    }
    if (channel === 'voice' && !this.voice.available()) {
      throw new OtpRejectedError('unavailable', 'Voice delivery is not available.');
    }

    const cooldownRemaining = await this.store.claimCooldown(challengeId, policy.cooldownSeconds);
    if (cooldownRemaining > 0) {
      throw new OtpRejectedError(
        'cooldown',
        'Another code was sent moments ago.',
        cooldownRemaining,
      );
    }

    const resends = await this.store.countResend(challengeId, policy.ttlSeconds);
    if (resends > policy.resendLimit) {
      throw new OtpRejectedError('resend_limit', 'Too many codes were sent for this attempt.');
    }

    // Both ceilings, not just the per-phone one: a resend is a message, and
    // an origin that starts a challenge and then resends it three times has
    // sent four. Passing `null` here would have made the per-IP ceiling
    // bypassable by anyone willing to press "resend" instead of "start".
    await this.assertWithinThrottles(record.phoneIndex, ipHash, policy);

    const code = await this.store.replaceCode(challengeId, record, policy.length, channel);
    if (code === null) throw new OtpRejectedError('expired', 'That code has expired.');

    const updated: OtpChallengeRecord = { ...record, channel };
    const delivered = await this.deliver(updated, code, policy, channel);

    const counters = await this.store.counters(challengeId);
    return this.describe(challengeId, updated, policy, delivered, counters);
  }

  /**
   * Check a code and spend the challenge.
   *
   * The attempt counter is incremented **before** the comparison, so a request
   * that is abandoned mid-flight still costs an attempt — otherwise a client
   * that disconnects after sending gets a free guess.
   */
  async verify(challengeId: string, code: string): Promise<VerifiedOtp> {
    const record = await this.requireChallenge(challengeId);
    const policy = await this.policy(record.country);

    if (record.expiresAt <= Date.now()) {
      await this.store.consume(challengeId);
      throw new OtpRejectedError('expired', 'That code has expired.');
    }

    const attempts = await this.store.countAttempt(challengeId, policy.ttlSeconds);
    if (attempts > policy.maxAttempts) {
      await this.store.consume(challengeId);
      throw new OtpRejectedError('attempts_exhausted', 'Too many incorrect codes.');
    }

    if (!this.store.matches(record.codeHash, this.store.hash(challengeId, code))) {
      // The last allowed attempt being wrong destroys the challenge here rather
      // than on the next request, so a code that is out of attempts cannot be
      // guessed at again by a caller who simply stops asking.
      if (attempts >= policy.maxAttempts) {
        await this.store.consume(challengeId);
        throw new OtpRejectedError('attempts_exhausted', 'Too many incorrect codes.');
      }
      throw new OtpRejectedError('invalid', 'That code is not correct.');
    }

    await this.store.consume(challengeId);
    this.logger.log(`verified OTP challenge ${challengeId} (${record.purpose})`);

    return {
      challengeId,
      purpose: record.purpose,
      phone: record.phone,
      ...(record.userId === undefined ? {} : { userId: record.userId }),
      ...(record.locale === undefined ? {} : { locale: record.locale }),
      ...(record.country === undefined ? {} : { country: record.country }),
    };
  }

  /** Read a challenge without spending an attempt — the controllers' guard rail. */
  private async requireChallenge(challengeId: string): Promise<OtpChallengeRecord> {
    const record = await this.store.find(challengeId);
    // An unknown id and an expired one answer identically. Unlike the code
    // itself, the challenge id is not something a caller can usefully brute
    // force — it is a uuid — so the merge costs nothing and avoids publishing
    // whether an id was ever real.
    if (record === null) throw new OtpRejectedError('expired', 'That code has expired.');
    return record;
  }

  private async assertWithinThrottles(
    phoneIndex: string,
    ipHash: string | null,
    policy: OtpPolicy,
  ): Promise<void> {
    const phone = await this.throttle.consumeForPhone(phoneIndex, policy.perPhonePerHour);
    if (!phone.allowed) {
      throw new OtpRejectedError(
        'throttled',
        'Too many codes have been requested for that number.',
        phone.retryAfterSeconds,
      );
    }

    const origin = await this.throttle.consumeForIp(ipHash, policy.perIpPerHour);
    if (!origin.allowed) {
      throw new OtpRejectedError(
        'throttled',
        'Too many codes have been requested.',
        origin.retryAfterSeconds,
      );
    }
  }

  /** Send by the requested channel, falling back to SMS if the call fails. */
  private async deliver(
    record: OtpChallengeRecord,
    code: string,
    policy: OtpPolicy,
    channel: OtpChannel,
  ): Promise<OtpChannel> {
    if (channel === 'sms') {
      await this.sendSms(record, code, policy);
      return 'sms';
    }

    const result = await this.voice.call({
      to: record.phone,
      code,
      expiresInMinutes: Math.max(1, Math.round(policy.ttlSeconds / 60)),
      ...(record.locale === undefined ? {} : { locale: record.locale }),
      ...(record.userId === undefined ? {} : { userId: record.userId }),
    });
    if (result.placed) return 'voice';

    // The call could not be placed — no caller id, no template row, a provider
    // error. The user asked for a code and a code is what they get, by the
    // route that does work; the refusal is already a `notification_log` row.
    this.logger.warn(`voice OTP unavailable (${result.reason}); sent an SMS instead`);
    await this.sendSms(record, code, policy);
    return 'sms';
  }

  private async sendSms(
    record: OtpChallengeRecord,
    code: string,
    policy: OtpPolicy,
    displayName?: string | undefined,
  ): Promise<void> {
    await this.notifications.trigger({
      templateKey: 'account.otp',
      // SMS and nothing else. `account.otp` also has an email row, and firing
      // it would send a login code to an address that may not belong to the
      // person holding the phone. This is the caller `NotificationTrigger.channels`
      // was written for.
      channels: ['sms'],
      recipients: [
        {
          phone: record.phone,
          ...(record.userId === undefined ? {} : { userId: record.userId }),
          ...(record.locale === undefined ? {} : { locale: record.locale }),
          ...(record.country === undefined ? {} : { country: record.country }),
          ...(displayName === undefined ? {} : { displayName }),
        },
      ],
      variables: {
        code,
        expiresInMinutes: Math.max(1, Math.round(policy.ttlSeconds / 60)),
      },
    });
  }

  private describe(
    challengeId: string,
    record: OtpChallengeRecord,
    policy: OtpPolicy,
    channel: OtpChannel,
    counters: { readonly attempts: number; readonly resends: number },
  ): OtpChallengeResponse {
    return {
      challengeId,
      expiresAt: new Date(record.expiresAt).toISOString(),
      attemptsRemaining: Math.max(0, policy.maxAttempts - counters.attempts),
      resendsRemaining: Math.max(0, policy.resendLimit - counters.resends),
      resendAvailableInSeconds: policy.cooldownSeconds,
      channel,
      voiceAvailable: policy.voiceEnabled && this.voice.available(),
    };
  }

  private async policy(country: string | undefined): Promise<OtpPolicy> {
    // `region` is `ConfigContext`'s name for the country a rule resolves at —
    // the same argument `RegistrationService.assertOpen` makes. A market that
    // needs a longer code or a tighter ceiling is a config row, not a branch.
    const scope = country === undefined ? {} : { region: country };

    const [
      length,
      expiryMinutes,
      maxAttempts,
      resendLimit,
      cooldownSeconds,
      perPhonePerHour,
      perIpPerHour,
      voiceEnabled,
    ] = await Promise.all([
      this.config.get('auth.otp_length', scope),
      this.config.get('auth.otp_expiry_minutes', scope),
      this.config.get('auth.otp_max_attempts', scope),
      this.config.get('auth.otp_resend_limit', scope),
      this.config.get('auth.otp_resend_cooldown_seconds', scope),
      this.config.get('auth.otp_max_per_phone_per_hour', scope),
      this.config.get('auth.otp_max_per_ip_per_hour', scope),
      this.config.get('auth.otp_voice_fallback_enabled', scope),
    ]);

    return {
      length,
      ttlSeconds: expiryMinutes * 60,
      maxAttempts,
      resendLimit,
      cooldownSeconds,
      perPhonePerHour,
      perIpPerHour,
      voiceEnabled,
    };
  }
}
