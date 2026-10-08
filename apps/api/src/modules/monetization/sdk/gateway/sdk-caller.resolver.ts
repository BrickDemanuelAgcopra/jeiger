/**
 * Who is calling an engine, and may they? (TASK-107c · ADR-172 §6.)
 *
 * One `jsk_` key per request (`x-jeiger-api-key`, or `Authorization: Bearer`),
 * read with its licence in one query, then held to the rules in the order a
 * licensee can act on them:
 *
 * 1. SDK licensing is switched on (403 `flag`);
 * 2. the key exists and is live (401 `invalid_credential`) — an API key (`jk_`)
 *    is refused here before any lookup, as a `jsk_` key is at the public API;
 * 3. its licence is in force: `active`, and today inside its term (403
 *    `licence_not_in_force`), and not `past_due` (402 `past_due`, TASK-107d —
 *    a bill failed and is unpaid; ADR-173 §4);
 * 4. the licensee partner is active (403 `licensee_not_active`) — asked per
 *    call, cached for a minute, because a partner can be suspended while a key
 *    sits in somebody's server;
 * 5. the licence covers the route's engine (403 `engine_not_licensed`);
 * 6. the key's address allow-list admits the caller (403 `address_not_allowed`).
 *
 * The key and licence rows are read on every call, so revoking a key or
 * suspending a licence takes effect on the next one.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SDK_KEY_PREFIX,
  looksLikeApiSecret,
  sdkLicenceInForce,
  type SdkEngine,
} from '@jeiger/contracts';

import { hashBearerToken } from '../../../../common/bearer-token.js';
import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import { FlagsService } from '../../../flags/flags.service.js';
import { SDK_LICENSEES, type SdkLicenseesPort } from '../../affiliates/sdk-licensees.port.js';
import { addressAllowed } from '../../public-api/gateway/api-caller.resolver.js';
import { mayHoldLicence } from '../sdk-licences.service.js';
import {
  SDK_KEY_TOUCH_INTERVAL_MS,
  SDK_LICENSEE_CACHE_SECONDS,
  sdkRedisKeys,
} from '../sdk.constants.js';
import { SdkStore } from '../sdk.store.js';
import { SdkGatewayError, type SdkCaller, type SdkRedis } from '../sdk.types.js';

@Injectable()
export class SdkCallerResolver {
  private readonly logger = new Logger(SdkCallerResolver.name);

  constructor(
    private readonly store: SdkStore,
    private readonly flags: FlagsService,
    @InjectRedis('cache') private readonly redis: SdkRedis,
    @Inject(SDK_LICENSEES) private readonly licensees: SdkLicenseesPort,
  ) {}

  async resolve(
    credential: string | undefined,
    address: string | undefined,
    engine: SdkEngine,
    now = new Date(),
  ): Promise<SdkCaller> {
    if (!(await this.flags.isOn('sdk_licensing'))) {
      throw new SdkGatewayError('switched_off', 'SDK licensing is switched off.');
    }
    if (credential === undefined || !looksLikeApiSecret(credential, SDK_KEY_PREFIX)) {
      throw invalidCredential();
    }
    const caller = await this.store.callerByHash(hashBearerToken(credential));
    if (caller?.key.status !== 'active') throw invalidCredential();

    if (!sdkLicenceInForce(caller.licence, now)) {
      throw new SdkGatewayError('licence_not_in_force', 'This licence is not in force.', {
        state: caller.licence.state,
        startsOn: caller.licence.startsOn,
        endsOn: caller.licence.endsOn,
      });
    }
    if (caller.licence.billingStatus === 'past_due') {
      throw new SdkGatewayError(
        'past_due',
        'A bill of this licence is unpaid. Its keys work again once it is paid.',
      );
    }
    if (!(await this.licenseeActive(caller.licence.partnerId))) {
      throw new SdkGatewayError('licensee_not_active', 'This licensee is not active.');
    }
    if (!caller.licence.engines.includes(engine)) {
      throw new SdkGatewayError('engine_not_licensed', `This licence does not cover ${engine}.`, {
        engines: caller.licence.engines,
      });
    }
    if (!addressAllowed(address, caller.key.allowedCidrs)) {
      throw new SdkGatewayError(
        'address_not_allowed',
        'This key may not be used from this address.',
      );
    }

    this.touch(caller.key, now);
    return caller;
  }

  /** The partner's standing, cached a minute; a cache failure asks the registry. */
  private async licenseeActive(partnerId: string): Promise<boolean> {
    const key = sdkRedisKeys.licensee(partnerId);
    try {
      const cached = await this.redis.get(key);
      if (cached === 'active') return true;
      if (cached === 'inactive') return false;
    } catch {
      // Fall through to the registry: the cache is a convenience, the port the truth.
    }
    const partner = await this.licensees.partner(partnerId);
    const active = mayHoldLicence(partner) && partner.state === 'active';
    try {
      await this.redis.set(key, active ? 'active' : 'inactive', 'EX', SDK_LICENSEE_CACHE_SECONDS);
    } catch {
      // Not cached; the next call asks again.
    }
    return active;
  }

  /** `last_used_at`, at most once per interval — never awaited, never failing the call. */
  private touch(key: { id: string; lastUsedAt: Date | null }, now: Date): void {
    const before = new Date(now.getTime() - SDK_KEY_TOUCH_INTERVAL_MS);
    if (key.lastUsedAt !== null && key.lastUsedAt >= before) return;
    this.store.touchKey(key.id, now, before).catch((error: unknown) => {
      this.logger.warn(
        `could not record the use of SDK key ${key.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    });
  }
}

function invalidCredential(): SdkGatewayError {
  return new SdkGatewayError(
    'invalid_credential',
    'Send a live SDK licence key (jsk_…) in x-jeiger-api-key or as a Bearer credential.',
  );
}
