/**
 * Retargeting — viewers who saw or clicked an organization's units (P101g ·
 * `ADS-3`; feature map §26 row 4 "retargeting"; ADR-145 §2; PRD §12 q992).
 *
 * **Redis only, salted, and forgotten.** An organization's two lists
 * (`seen`, `clicked`) are sorted sets of
 * `SHA-256(organization salt ‖ viewer key)` scored by the instant the viewer
 * last saw or clicked one of its units:
 *
 * - the **viewer key** is the one frequency caps already use: a signed-in
 *   viewer's account, or a visitor's per-day salted hash of their address and
 *   browser — so a visitor is remembered for that UTC day and no longer;
 * - the **organization's salt** is 128 random bits kept only in Redis, so a
 *   list cannot be joined across organizations or to an account without it,
 *   and it expires with the lists: nothing written to an organization's lists
 *   for `ads.audiences.retargetingDays`, and both are gone;
 * - every write trims members older than the window, and the lists' TTL is
 *   the window, so "a retargeting list expires" is two rules, not a sweep.
 *
 * Nothing about **where** anybody was is read or kept: what is remembered is
 * that a unit was served (or clicked), never the page, the place or the
 * search. Only an organization's own units are remembered, and only while the
 * `ads_audiences` flag is on at the serve (the impression record carries that
 * decision to the click).
 */

import { createHash, randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { AdAudienceRule, AdRetargetingEvent } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { adKeys } from '../ads.constants.js';
import {
  AudienceRuleRegistry,
  type AudienceRuleResolver,
  type AudienceScope,
  type AudienceViewer,
} from './audience-rule.registry.js';

const DAY_MS = 86_400_000;

/** The slice of ioredis retargeting uses — a test supplies a small fake. */
export interface RetargetingRedis {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    secondsToken: 'EX',
    seconds: number,
    nx: 'NX',
  ): Promise<'OK' | null>;
  expire(key: string, seconds: number): Promise<number>;
  zadd(key: string, score: number, member: string): Promise<number | string>;
  zscore(key: string, member: string): Promise<string | null>;
  zrem(key: string, ...members: string[]): Promise<number>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number>;
  scan(
    cursor: string | number,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[cursor: string, elements: string[]]>;
}

@Injectable()
export class RetargetingService implements AudienceRuleResolver {
  readonly kinds = ['retargeting'] as const;
  private readonly logger = new Logger(RetargetingService.name);

  constructor(
    @InjectRedis('cache') private readonly redis: RetargetingRedis,
    private readonly config: ConfigStore,
    registry: AudienceRuleRegistry,
  ) {
    // Registered here rather than in `onModuleInit`: the registry is this module's own provider.
    registry.register(this);
  }

  /**
   * Remember that this viewer saw (or clicked) one of the organization's
   * units. Never throws: a list that could not be written is a viewer an
   * audience will not find, never a unit that is not served.
   */
  async remember(
    organizationId: string,
    viewerKey: string,
    events: readonly AdRetargetingEvent[],
    now: Date,
  ): Promise<void> {
    try {
      const { retargetingDays } = await this.config.get('ads.audiences');
      const ttl = retargetingDays * 86_400;
      const salt = await this.saltFor(organizationId, ttl);
      const member = digest(salt, viewerKey);
      const oldest = now.getTime() - retargetingDays * DAY_MS;
      for (const event of events) {
        const key = adKeys.retargeting(organizationId, event);
        // oxlint-disable-next-line no-await-in-loop -- one or two lists, in order.
        await this.redis.zadd(key, now.getTime(), member);
        // oxlint-disable-next-line no-await-in-loop -- trimmed on every write, so the list never outlives its window.
        await this.redis.zremrangebyscore(key, '-inf', `(${String(oldest)}`);
        // oxlint-disable-next-line no-await-in-loop -- the list and its salt expire together.
        await this.redis.expire(key, ttl);
      }
      await this.redis.expire(adKeys.retargetingSalt(organizationId), ttl);
    } catch (error) {
      this.logger.warn(
        `could not remember a viewer for ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Did this viewer see (or click) one of the organization's units in the rule's window? */
  async matches(
    rule: AdAudienceRule,
    viewer: AudienceViewer,
    scope: AudienceScope,
    now: Date,
  ): Promise<boolean> {
    if (rule.kind !== 'retargeting') {
      throw new Error(`The ads module does not answer "${rule.kind}".`);
    }
    const salt = await this.redis.get(adKeys.retargetingSalt(scope.organizationId));
    if (salt === null) return false;
    const score = await this.redis.zscore(
      adKeys.retargeting(scope.organizationId, rule.event),
      digest(salt, viewer.viewerKey),
    );
    if (score === null) return false;
    // Only the window's start matters: another replica's clock may run a little ahead of this one.
    return Number(score) >= now.getTime() - rule.withinDays * DAY_MS;
  }

  /**
   * `AUTH-6` · an erased account leaves every organization's lists. A
   * visitor's daily key needs no erasure: its salt is gone within two days.
   */
  async forget(userId: string): Promise<number> {
    let removed = 0;
    let cursor = '0';
    do {
      // oxlint-disable-next-line no-await-in-loop -- SCAN is a cursor; each page depends on the last.
      const [next, keys] = await this.redis.scan(
        cursor,
        'MATCH',
        adKeys.retargetingSaltPattern(),
        'COUNT',
        200,
      );
      cursor = next;
      for (const saltKey of keys) {
        const organizationId = saltKey.slice(adKeys.retargetingSalt('').length);
        // oxlint-disable-next-line no-await-in-loop -- one salt per organization that has a list.
        const salt = await this.redis.get(saltKey);
        if (salt === null) continue;
        const member = digest(salt, `u:${userId}`);
        for (const event of ['seen', 'clicked'] as const) {
          // oxlint-disable-next-line no-await-in-loop -- two lists per organization.
          removed += await this.redis.zrem(adKeys.retargeting(organizationId, event), member);
        }
      }
    } while (cursor !== '0');
    return removed;
  }

  private async saltFor(organizationId: string, ttlSeconds: number): Promise<string> {
    const key = adKeys.retargetingSalt(organizationId);
    const existing = await this.redis.get(key);
    if (existing !== null) return existing;
    const minted = randomBytes(16).toString('base64url');
    const won = await this.redis.set(key, minted, 'EX', ttlSeconds, 'NX');
    // Another replica minted first: use theirs, so every replica writes one list.
    return won === 'OK' ? minted : ((await this.redis.get(key)) ?? minted);
  }
}

function digest(salt: string, viewerKey: string): string {
  return createHash('sha256').update(`${salt}\u0000${viewerKey}`).digest('base64url').slice(0, 32);
}
