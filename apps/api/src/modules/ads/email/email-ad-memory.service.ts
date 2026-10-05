/**
 * What the email fill remembers, in Redis only (P106e · ADR-166 §4).
 *
 * - **A recipient key**, never an account id: HMAC-SHA256 of the id under one
 *   random salt kept in Redis. A snapshot names nobody; erasure recomputes
 *   the key and deletes what it holds.
 * - **The frequency window** — a sorted set per recipient key, one member per
 *   unit received (`<sendKey>|<position>`, so a retried page adds nothing),
 *   scored by the instant, trimmed on every write and expiring with the
 *   window. Only its lower bound is read: another replica's clock may run
 *   ahead (the retargeting rule).
 * - **A page's decision** — a hash per send key, recipient key → the units
 *   given (or none), so a retried page answers the same groups and its
 *   triggers keep their keys. Kept a week, longer than any BullMQ retry.
 * - **A click already counted** today for one token and one viewer.
 *
 * Losing Redis loses the window and the memory: the cap restarts, which is
 * the platform's loss of a little restraint, never a duplicate email (a lost
 * memory with every trigger already enqueued sends nothing twice).
 */

import { createHmac, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { EmailAdPosition } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';

const DAY_SECONDS = 86_400;
/** How long a page's decision is kept: longer than every retry of the page. */
const FILL_MEMORY_SECONDS = 7 * DAY_SECONDS;

const P = 'ads:email';
export const emailAdKeys = {
  salt: () => `${P}:salt`,
  frequency: (recipientKey: string) => `${P}:freq:${recipientKey}`,
  fill: (sendKey: string) => `${P}:fill:${sendKey}`,
  /** A page that decided "nobody" as a whole — one key instead of a field per recipient. */
  none: (sendKey: string) => `${P}:none:${sendKey}`,
  clicked: (token: string, viewerKey: string) => `${P}:clk:${token}:${viewerKey}`,
} as const;

/** The slice of ioredis the memory uses — a test supplies a small fake. */
export interface EmailAdRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, nx: 'NX'): Promise<'OK' | null>;
  set(
    key: string,
    value: string,
    secondsToken: 'EX',
    seconds: number,
    nx: 'NX',
  ): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  zadd(key: string, score: number, member: string): Promise<number | string>;
  zcount(key: string, min: number | string, max: number | string): Promise<number>;
  zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number>;
  hmget(key: string, ...fields: string[]): Promise<(string | null)[]>;
  hset(key: string, values: Record<string, string>): Promise<number>;
}

/** The units one recipient was given; `{}` is "none". */
export type RememberedUnits = Readonly<Partial<Record<EmailAdPosition, string>>>;

@Injectable()
export class EmailAdMemory {
  constructor(@InjectRedis('cache') private readonly redis: EmailAdRedis) {}

  /** Account id → recipient key. */
  async recipientKeys(userIds: readonly string[]): Promise<Map<string, string>> {
    const salt = await this.salt();
    return new Map(userIds.map((userId) => [userId, keyOf(salt, userId)]));
  }

  /** Units each key received since `windowDays` ago. */
  async recent(
    keys: readonly string[],
    windowDays: number,
    now: Date,
  ): Promise<Map<string, number>> {
    const since = now.getTime() - windowDays * DAY_SECONDS * 1000;
    const counts = await Promise.all(
      keys.map((key) => this.redis.zcount(emailAdKeys.frequency(key), since, '+inf')),
    );
    return new Map(keys.map((key, index) => [key, Number(counts[index] ?? 0)]));
  }

  /** Count the units a recipient was given in one page. */
  async noteReceived(
    key: string,
    sendKey: string,
    positions: readonly EmailAdPosition[],
    windowDays: number,
    now: Date,
  ): Promise<void> {
    const set = emailAdKeys.frequency(key);
    for (const position of positions) {
      // oxlint-disable-next-line no-await-in-loop -- at most two members.
      await this.redis.zadd(set, now.getTime(), `${sendKey}|${position}`);
    }
    await this.redis.zremrangebyscore(
      set,
      '-inf',
      `(${String(now.getTime() - windowDays * DAY_SECONDS * 1000)}`,
    );
    await this.redis.expire(set, (windowDays + 1) * DAY_SECONDS);
  }

  /** What a page already decided, by recipient key. A key it never saw is absent. */
  async remembered(
    sendKey: string,
    keys: readonly string[],
  ): Promise<Map<string, RememberedUnits>> {
    if (keys.length === 0) return new Map();
    const values = await this.redis.hmget(emailAdKeys.fill(sendKey), ...keys);
    const out = new Map<string, RememberedUnits>();
    keys.forEach((key, index) => {
      const value = values[index];
      if (value === null || value === undefined) return;
      out.set(key, parseUnits(value));
    });
    return out;
  }

  async remember(sendKey: string, decisions: ReadonlyMap<string, RememberedUnits>): Promise<void> {
    if (decisions.size === 0) return;
    const key = emailAdKeys.fill(sendKey);
    await this.redis.hset(
      key,
      Object.fromEntries(
        [...decisions].map(([recipient, units]) => [recipient, JSON.stringify(units)]),
      ),
    );
    await this.redis.expire(key, FILL_MEMORY_SECONDS);
  }

  /** The page decided nobody gets a unit, so its retries must decide the same. */
  async markNone(sendKey: string): Promise<void> {
    await this.redis.set(emailAdKeys.none(sendKey), '1', 'EX', FILL_MEMORY_SECONDS, 'NX');
  }

  async isNone(sendKey: string): Promise<boolean> {
    return (await this.redis.get(emailAdKeys.none(sendKey))) !== null;
  }

  /** `true` the first time this viewer clicks this token today. */
  async firstClick(token: string, viewerKey: string): Promise<boolean> {
    return (
      (await this.redis.set(
        emailAdKeys.clicked(token, viewerKey),
        '1',
        'EX',
        DAY_SECONDS,
        'NX',
      )) === 'OK'
    );
  }

  /** `AUTH-6`: the account's frequency window. Page memories expire within the week. */
  async forget(userId: string): Promise<number> {
    const salt = await this.redis.get(emailAdKeys.salt());
    if (salt === null) return 0;
    return this.redis.del(emailAdKeys.frequency(keyOf(salt, userId)));
  }

  private async salt(): Promise<string> {
    const existing = await this.redis.get(emailAdKeys.salt());
    if (existing !== null) return existing;
    await this.redis.set(emailAdKeys.salt(), randomBytes(32).toString('hex'), 'NX');
    // Whoever won the race, everybody uses the stored one.
    const stored = await this.redis.get(emailAdKeys.salt());
    if (stored === null) throw new Error('the email ad salt could not be kept');
    return stored;
  }
}

function keyOf(salt: string, userId: string): string {
  return createHmac('sha256', salt).update(userId).digest('hex').slice(0, 32);
}

function parseUnits(value: string): RememberedUnits {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: Partial<Record<EmailAdPosition, string>> = {};
    for (const position of ['top', 'bottom'] as const) {
      const id = (parsed as Record<string, unknown>)[position];
      if (typeof id === 'string') out[position] = id;
    }
    return out;
  } catch {
    return {};
  }
}
