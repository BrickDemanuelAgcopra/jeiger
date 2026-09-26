/**
 * The "remove ads" prompt: minted by a serve, claimed by a checkout
 * (TASK-092g · `MON-2`; feature map §39 "Upgrade prompt on ad slots …
 * conversion analytics (ad impression → upgrade)").
 *
 * A prompt is minted only when all of these hold:
 *
 * 1. the `ads_free_upsell` flag is on for the viewer (asked here, P82b — it
 *    gates no feature key);
 * 2. the viewer is signed in — a checkout is an account's, and a prompt
 *    nobody can claim would be a Redis write for nothing;
 * 3. the serve drew at least one unit — an empty rail is not an ad slot.
 *
 * The id is 128 random bits, base64url, stored for
 * `ads.upgrade_prompt_hours` with the account, placement and instant. Like an
 * impression id it is the record's only name; unlike one it is **bound to the
 * account** it was minted for, so a prompt id copied into somebody else's
 * checkout attributes nothing. It is not consumed by a claim: a declined card
 * and a retry are the same upgrade.
 */

import { randomBytes } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AD_PLACEMENTS,
  AdUpgradePromptIdSchema,
  type AdPlacement,
  type AdUpgradePrompt,
  type FlagContext,
} from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { adKeys } from '../ads.constants.js';
import { AdCountersService } from './ad-counters.service.js';
import type { AdUpgradePromptsPort, ClaimedAdPrompt } from './upgrade-prompts.port.js';

interface PromptRecord {
  readonly userId: string;
  readonly placement: AdPlacement;
  readonly servedAt: string;
}

const PLACEMENTS: ReadonlySet<string> = new Set(AD_PLACEMENTS);

@Injectable()
export class AdUpgradePromptService implements AdUpgradePromptsPort {
  private readonly logger = new Logger(AdUpgradePromptService.name);

  constructor(
    private readonly counters: AdCountersService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** A prompt for this serve, or `null` when any of the three conditions fails. Never throws. */
  async mint(args: {
    readonly userId: string | undefined;
    readonly flags: FlagContext;
    readonly placement: AdPlacement;
    readonly unitsServed: number;
    readonly now: Date;
  }): Promise<AdUpgradePrompt | null> {
    if (args.userId === undefined || args.unitsServed === 0) return null;
    try {
      if (!(await this.flags.isOn('ads_free_upsell', args.flags))) return null;
      const hours = await this.config.get('ads.upgrade_prompt_hours');
      const promptId = randomBytes(16).toString('base64url');
      const record: PromptRecord = {
        userId: args.userId,
        placement: args.placement,
        servedAt: args.now.toISOString(),
      };
      await this.counters.client.set(
        adKeys.upgradePrompt(promptId),
        JSON.stringify(record),
        'EX',
        hours * 3_600,
      );
      return {
        promptId,
        expiresAt: new Date(args.now.getTime() + hours * 3_600_000).toISOString(),
      };
    } catch (error) {
      this.logger.warn(`no upgrade prompt for ${args.placement}: ${messageOf(error)}`);
      return null;
    }
  }

  async claim(promptId: string, userId: string): Promise<ClaimedAdPrompt | null> {
    if (!AdUpgradePromptIdSchema.safeParse(promptId).success) return null;
    try {
      const raw = await this.counters.client.get(adKeys.upgradePrompt(promptId));
      if (raw === null) return null;
      const record = JSON.parse(raw) as Partial<PromptRecord>;
      if (
        record.userId !== userId ||
        typeof record.placement !== 'string' ||
        !PLACEMENTS.has(record.placement) ||
        typeof record.servedAt !== 'string'
      ) {
        return null;
      }
      const servedAt = new Date(record.servedAt);
      if (Number.isNaN(servedAt.getTime())) return null;
      return { promptId, placement: record.placement, servedAt };
    } catch (error) {
      this.logger.warn(`an upgrade prompt could not be read; not attributed: ${messageOf(error)}`);
      return null;
    }
  }

  async impressionsByPlacement(
    fromDay: string,
    toDay: string,
  ): Promise<ReadonlyMap<AdPlacement, number>> {
    const rows = await this.dataSource.query<{ placement: string; impressions: string }[]>(
      `SELECT placement, SUM(impressions)::text AS impressions
         FROM ad_daily_stats
        WHERE day BETWEEN $1::date AND $2::date
        GROUP BY placement`,
      [fromDay, toDay],
    );
    const byPlacement = new Map<AdPlacement, number>();
    for (const row of rows) {
      if (PLACEMENTS.has(row.placement)) {
        byPlacement.set(row.placement as AdPlacement, Number(row.impressions));
      }
    }
    return byPlacement;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
