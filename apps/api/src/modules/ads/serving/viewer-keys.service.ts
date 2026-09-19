/**
 * Who is looking, as far as frequency caps and invalid-click filtering need to
 * know — and no further (P79; PDD §13 "device/IP heuristics"; PRD §12 q509).
 *
 * - A signed-in viewer is their account id.
 * - Anybody else is `SHA-256(salt ‖ ip ‖ user-agent)`, and the network rule
 *   uses `SHA-256(salt ‖ ip)`, where the salt is **128 random bits minted per
 *   UTC day and kept only in Redis** for two days. Without the salt a hash of
 *   an IPv4 address is reversible by enumeration; with a salt that is thrown
 *   away, yesterday's keys cannot be tied back to an address by anybody —
 *   including JEIGER. No address is written anywhere, in any form, beyond the
 *   salt's life (the P70 rule for location history, applied here).
 */

import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { SALT_TTL_SECONDS, adKeys } from '../ads.constants.js';
import { AdCountersService } from './ad-counters.service.js';

@Injectable()
export class ViewerKeysService {
  constructor(private readonly counters: AdCountersService) {}

  async viewerKey(
    userId: string | undefined,
    ip: string | undefined,
    userAgent: string | undefined,
    now: Date,
  ): Promise<string> {
    if (userId !== undefined) return `u:${userId}`;
    const salt = await this.saltFor(now);
    return `a:${digest(salt, ip ?? '', userAgent ?? '')}`;
  }

  /** The network's key for the velocity rule, or `null` when the request carries no address. */
  async networkKey(ip: string | undefined, now: Date): Promise<string | null> {
    if (ip === undefined || ip === '') return null;
    return digest(await this.saltFor(now), ip);
  }

  private async saltFor(now: Date): Promise<string> {
    const key = adKeys.salt(now.toISOString().slice(0, 10));
    const redis = this.counters.client;
    const existing = await redis.get(key);
    if (existing !== null) return existing;
    const minted = randomBytes(16).toString('base64url');
    const won = await redis.set(key, minted, 'EX', SALT_TTL_SECONDS, 'NX');
    // Another replica minted first: use theirs, so every replica agrees.
    return won === 'OK' ? minted : ((await redis.get(key)) ?? minted);
  }
}

function digest(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('base64url').slice(0, 32);
}
