/**
 * "May this caller register at all?" — feature map §1, row 1
 * ("Enable/disable registration by country & platform; registration config").
 *
 * Extracted from `RegistrationService` by P11 because there are now two ways to
 * create an account — an address and a password, or a phone and a confirmed
 * code — and a rule that only one of them consults is a rule with a documented
 * bypass. It is also the gate the *phone* path has to apply at `start()` rather
 * than at the end: refusing after an SMS has been paid for and delivered would
 * be the worst of both outcomes.
 *
 * Three config rows, checked in the order that produces the most useful
 * refusal: the master switch, then country, then platform. No code here branches
 * on a country name — the CLAUDE.md rule — because the list is a config value
 * and the comparison is against whatever it happens to hold.
 *
 * A rule that is not restricting anything asks nothing of the caller: with
 * `countries.mode = 'all'` and every platform listed — the shipped defaults — a
 * request that states neither registers normally. The moment an administrator
 * *does* restrict either dimension, a caller who will not say which country or
 * platform they are is refused, for the same reason `FlagsService` treats an
 * unanswerable targeting dimension as a non-match: a restriction anyone can
 * escape by omitting a field is not a restriction.
 *
 * The refusal names which of the three rules applied and never its contents —
 * the list is the platform's rollout plan, not the caller's business.
 */

import { Injectable } from '@nestjs/common';
import { FLAG_PLATFORMS as CLIENT_PLATFORMS, type ConfigContext } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { RegistrationClosedError, type RequestContext } from './identity.types.js';

@Injectable()
export class RegistrationAvailability {
  constructor(private readonly config: ConfigStore) {}

  /** Throws {@link RegistrationClosedError} when registration is not open. */
  async assertOpen(country: string | undefined, context: RequestContext): Promise<void> {
    // `region` is `ConfigContext`'s name for the country a rule is resolved
    // at — the same value, and the reason a country-scoped override of any of
    // these three keys works without this file knowing a country name.
    const scope: ConfigContext = country === undefined ? {} : { region: country };

    if (!(await this.config.get('auth.registration_enabled', scope))) {
      throw new RegistrationClosedError('disabled');
    }

    const rule = await this.config.get('auth.registration_countries', scope);
    if (rule.mode !== 'all') {
      const listed = country !== undefined && rule.countries.includes(country);
      // An allow-list with an unknown country is a miss; a deny-list with an
      // unknown country is *also* a refusal, because otherwise omitting the
      // field is how you register from a blocked country.
      if (rule.mode === 'allow' ? !listed : country === undefined || listed) {
        throw new RegistrationClosedError('country');
      }
    }

    const platforms = await this.config.get('auth.registration_platforms', scope);
    const restricted = platforms.length < CLIENT_PLATFORMS.length;
    if (restricted && (context.platform === undefined || !platforms.includes(context.platform))) {
      throw new RegistrationClosedError('platform');
    }
  }
}
