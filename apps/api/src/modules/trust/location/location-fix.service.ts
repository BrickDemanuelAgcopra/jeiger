/**
 * A device's GPS fix, checked for spoofing — `GEO-3`, `TS-3` (P70 ·
 * TASK-070; feature map §4 "spoof detection"; ADR-078).
 *
 * The phone reports where it is (`POST /me/location/fixes`); this compares the
 * fix with the connection's IP location and with the device's previous fix
 * (`assessLocationFix`, every number `trust.location_spoof_rules`) and, when
 * the signals reach `flagAt`, files a Trust & Safety case through
 * `TRUST_DETECTIONS` — "→ T&S flag" in the prompt's words. It never acts on
 * the account and never tells the caller what it found: the answer is the same
 * receipt either way, so the check cannot be probed.
 *
 * ## What is kept, and where
 *
 * - **The last fix**, in Redis, for the next velocity check — one point per
 *   account, overwritten by the next, expiring after `fixRetentionHours`, and
 *   **only where `privacy.location_history_lawful_basis` is true** for the
 *   fix's country. That row fails closed (unset or unreadable: nothing is
 *   kept), so in a country nobody has cleared the velocity signal simply never
 *   fires. The IP signals need nothing stored.
 * - **A finding**, in PostgreSQL, one per account per UTC day, inserted before
 *   the case is filed — so a device that reports every minute opens one case a
 *   day, and a filing that failed is a row with no case rather than nothing.
 *   The finding holds signals and two numbers, never a coordinate.
 *
 * No IP address is read or written here in any form: the IP half is what
 * `LocationResolver` already derives from the edge's headers.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { assessLocationFix, type GpsFix, type LocationFixAssessment } from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { LocationResolver } from '../../geo/resolve/location-resolver.service.js';
import type { RequestHeaders } from '../../geo/ip/ip-geolocation.types.js';
import { TRUST_DETECTIONS, type TrustDetectionsPort } from '../detections/trust-detections.port.js';
import { PersonVerificationStore } from '../verification/person-verification.store.js';

export const LAST_FIX_PREFIX = 'trust:last_fix';

const StoredFixSchema = z
  .object({ latitude: z.number(), longitude: z.number(), at: z.string() })
  .strict();

@Injectable()
export class LocationFixService {
  private readonly logger = new Logger(LocationFixService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly resolver: LocationResolver,
    private readonly store: PersonVerificationStore,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    @Inject(TRUST_DETECTIONS) private readonly detections: TrustDetectionsPort,
  ) {}

  /** Check one fix. Resolves with the assessment for tests; the route answers a receipt. */
  async report(
    userId: string,
    fix: GpsFix,
    headers: RequestHeaders,
    now: Date = new Date(),
  ): Promise<LocationFixAssessment> {
    const point = { latitude: fix.latitude, longitude: fix.longitude };
    const [rules, gps, ip, previous] = await Promise.all([
      this.config.get('trust.location_spoof_rules'),
      this.resolver.resolve({ source: 'gps', coordinates: point }),
      this.resolver.resolve({ source: 'ip' }, { headers }),
      this.previousFix(userId),
    ]);

    const assessment = assessLocationFix(
      {
        gps: { ...point, country: gps.country },
        ip: {
          country: ip.country,
          // `resolve({source:'ip'})` answers coordinates only when the edge sent them.
          coordinates: ip.coordinates,
        },
        previous,
        now,
      },
      rules,
    );

    await this.keep(userId, point, gps.country ?? ip.country, rules.fixRetentionHours, now);
    if (assessment.flagged) await this.file(userId, assessment, now);
    return assessment;
  }

  private async previousFix(
    userId: string,
  ): Promise<{ latitude: number; longitude: number; at: Date } | null> {
    try {
      const raw = await this.cache.get(`${LAST_FIX_PREFIX}:${userId}`);
      if (raw === null) return null;
      const parsed = StoredFixSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      const at = new Date(parsed.data.at);
      return Number.isNaN(at.getTime())
        ? null
        : { latitude: parsed.data.latitude, longitude: parsed.data.longitude, at };
    } catch (error) {
      // Without the previous fix the velocity signal cannot fire; the IP ones still can.
      this.logger.debug(`last fix unreadable for ${userId}: ${messageOf(error)}`);
      return null;
    }
  }

  /** Keep this fix for the next check — only where the country's lawful basis allows. */
  private async keep(
    userId: string,
    point: { latitude: number; longitude: number },
    country: string | null,
    retentionHours: number,
    now: Date,
  ): Promise<void> {
    if (country === null) return;
    let lawful = false;
    try {
      lawful = await this.config.get('privacy.location_history_lawful_basis', { region: country });
    } catch (error) {
      this.logger.warn(
        `lawful basis unreadable for ${country}; keeping nothing: ${messageOf(error)}`,
      );
      return;
    }
    if (!lawful) return;
    try {
      await this.cache.set(
        `${LAST_FIX_PREFIX}:${userId}`,
        JSON.stringify({ ...point, at: now.toISOString() }),
        'EX',
        retentionHours * 3_600,
      );
    } catch (error) {
      this.logger.debug(`could not keep the last fix for ${userId}: ${messageOf(error)}`);
    }
  }

  /** Record today's finding first; file a case only for a row this call inserted. */
  private async file(userId: string, assessment: LocationFixAssessment, now: Date): Promise<void> {
    const findingId = await this.store.insertFinding({
      userId,
      findingDay: now.toISOString().slice(0, 10),
      signals: assessment.signals,
      score: assessment.score,
      speedKmh: assessment.speedKmh,
      ipDistanceKm: assessment.ipDistanceKm,
    });
    if (findingId === null) return;

    try {
      const filed = await this.detections.open({
        entityType: 'user',
        entityId: userId,
        reason: 'location_spoofing',
        detector: 'geo.spoof_check',
        note:
          `Reported location looks spoofed: ${assessment.signals.join(', ')} (score ${assessment.score})` +
          (assessment.speedKmh === null || !Number.isFinite(assessment.speedKmh)
            ? ''
            : `; ${Math.round(assessment.speedKmh)} km/h since the previous fix`) +
          (assessment.ipDistanceKm === null
            ? ''
            : `; ${Math.round(assessment.ipDistanceKm)} km from the connection's location`) +
          '.',
      });
      await this.store.attachFindingCase(findingId, filed.caseId);
    } catch (error) {
      this.logger.error(
        `location spoof finding ${findingId} recorded but not filed: ${messageOf(error)}`,
      );
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
