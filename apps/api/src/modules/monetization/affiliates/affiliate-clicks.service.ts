/**
 * Following an affiliate link, and binding the click to whoever follows it
 * (TASK-106c · `MON-4`; feature map §39 "tracking codes, cookie windows",
 * "fraud checks").
 *
 * ## A click, then a claim
 *
 * Following a link is public: the visitor need not be signed in. The click is
 * recorded with **its cookie window fixed then** (`clicked_at` + the active
 * contract's `cookie_window_days`), and its id goes back to the client, which
 * keeps it (an `HttpOnly` cookie on the web, the secure store on the phone)
 * until the visitor is signed in and **claims** it. Only a claimed click can
 * credit a purchase, because a purchase is made by an account. The first claim
 * wins; a click whose window has closed cannot be claimed.
 *
 * ## Fraud checks that answer like a good click (q1112)
 *
 * - **Velocity.** More clicks on one link from one network in a clock hour
 *   than `affiliates.click_velocity_per_hour` are recorded `velocity` — and the
 *   counter failing is the same answer (it fails closed: a click that cannot be
 *   counted is not one that can earn). The network is
 *   `SHA-256(day salt ‖ address)`, the salt minted per UTC day and kept only in
 *   Redis, so no address is written anywhere (the P79 rule).
 * - **Self-referral.** A claim by the partner's own account, or by anybody
 *   holding a role at the business it is, marks the click `self_referral`.
 *
 * Both are answered exactly as a good click is. A link that cannot be followed
 * at all — no such code, disabled, partner or contract not active — is one
 * reason, `unknown_code`, so a code cannot be probed for which.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  affiliateClickExpiresAt,
  normalizeAffiliateCode,
  partnerContractInForce,
  type AffiliateClick,
  type AffiliateClickInput,
} from '@jeiger/contracts';

import { consumeFixedWindow } from '../../../infra/redis/fixed-window.js';
import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisCounter, RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AFFILIATE_SALT_TTL_SECONDS, affiliateKeys } from './affiliates.constants.js';
import { AffiliatesStore, type PartnerRow } from './affiliates.store.js';
import { AffiliateRejectedError } from './affiliates.types.js';

export type AffiliatesRedis = RedisCounter & Pick<RedisKeyValue, 'get' | 'set'>;

const HOUR_SECONDS = 3_600;

@Injectable()
export class AffiliateClicksService {
  constructor(
    private readonly store: AffiliatesStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly rbac: RbacService,
    @InjectRedis('cache') private readonly redis: AffiliatesRedis,
  ) {}

  async click(
    input: AffiliateClickInput,
    client: { readonly ip: string | undefined },
    now = new Date(),
  ): Promise<AffiliateClick> {
    const code = normalizeAffiliateCode(input.code);
    const link = code === null ? null : await this.store.linkByCode(code);
    if (link === null || link.disabledAt !== null) throw unknownCode();
    const partner = await this.store.partner(link.partnerId);
    if (partner?.state !== 'active') throw unknownCode();
    const [contract] = await this.store.activeContractsOf([partner.id]);
    if (contract === undefined || !partnerContractInForce(contract, now)) throw unknownCode();
    if (!(await this.flags.isOn('affiliates', { country: partner.country }))) {
      throw new AffiliateRejectedError('switched_off', 'The affiliate program is not open here.');
    }

    const limit = await this.config.get('affiliates.click_velocity_per_hour');
    const network = await this.networkKey(client.ip, now);
    // An unreachable salt is an uncountable click: it fails closed like the counter.
    const allowed =
      network !== null &&
      (
        await consumeFixedWindow(this.redis, {
          prefix: affiliateKeys.velocity,
          subject: `${link.id}:${network}`,
          limit,
          windowSeconds: HOUR_SECONDS,
          now: now.getTime(),
        })
      ).allowed;

    const click = await this.store.insertClick({
      linkId: link.id,
      partnerId: partner.id,
      surface: input.surface,
      clickedAt: now,
      expiresAt: affiliateClickExpiresAt(now, contract.cookieWindowDays),
      invalidReason: allowed ? null : 'velocity',
    });
    return {
      clickId: click.id,
      targetKind: link.targetKind,
      targetId: link.targetId,
      expiresAt: click.expiresAt.toISOString(),
    };
  }

  /**
   * Bind a click to the signed-in account. Answers nothing either way: a
   * click that does not exist, was claimed first by somebody else or whose
   * window closed is simply not bound, and the caller cannot tell (q1112).
   */
  async claim(clickId: string, userId: string, now = new Date()): Promise<void> {
    const click = await this.store.click(clickId);
    if (click === null || click.userId !== null) return;
    const partner = await this.store.partner(click.partnerId);
    const self = partner !== null && (await this.isPartnerPeople(partner, userId));
    await this.store.claimClick({
      id: clickId,
      userId,
      at: now,
      invalidReason: self ? 'self_referral' : null,
    });
  }

  /** The business scopes an account holds a role at — who "the partner's people" are. */
  async businessScopesOf(userId: string): Promise<string[]> {
    const grants = await this.rbac.grantsOf(userId);
    return grants.flatMap((grant) => (grant.scopeId === null ? [] : [grant.scopeId]));
  }

  private async isPartnerPeople(partner: PartnerRow, userId: string): Promise<boolean> {
    if (partner.userId !== null && partner.userId === userId) return true;
    if (partner.businessId === null) return false;
    return (await this.businessScopesOf(userId)).includes(partner.businessId);
  }

  /**
   * `SHA-256(day salt ‖ address)`, `none` for a request with no address, and
   * `null` when the salt cannot be read.
   */
  private async networkKey(ip: string | undefined, now: Date): Promise<string | null> {
    if (ip === undefined || ip === '') return 'none';
    try {
      const salt = await this.saltFor(now);
      return createHash('sha256').update(`${salt}\u0000${ip}`).digest('base64url').slice(0, 32);
    } catch {
      return null;
    }
  }

  private async saltFor(now: Date): Promise<string> {
    const key = affiliateKeys.salt(now.toISOString().slice(0, 10));
    const existing = await this.redis.get(key);
    if (existing !== null) return existing;
    const minted = randomBytes(16).toString('base64url');
    const won = await this.redis.set(key, minted, 'EX', AFFILIATE_SALT_TTL_SECONDS, 'NX');
    // Another replica minted first: use theirs, so every replica agrees.
    return won === 'OK' ? minted : ((await this.redis.get(key)) ?? minted);
  }
}

function unknownCode(): AffiliateRejectedError {
  return new AffiliateRejectedError('unknown_code', 'No such affiliate link.');
}
