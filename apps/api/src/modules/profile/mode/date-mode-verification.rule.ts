/**
 * "Mandatory selfie verification by region" — `VER-1` (feature map §30
 * "mandatory by region", "geo rules"; PRD §12.1 #5; P70 · TASK-070; ADR-078).
 *
 * PRD §12.1 #5: *"Mandatory selfie verification is a per-region flag, default
 * off; a region is opted in explicitly."* The flag is
 * `photo_verification_required` and the region is its `countries` targeting,
 * so opting a market in is one `/admin/flags` write and nothing here names a
 * country. The rule is a precondition of Date Mode, like `AUTH-2`'s verified
 * phone, which is why it lives beside the toggle rather than in the module that
 * runs the verification: the *badge* is this module's own `user_badges` row,
 * so answering it needs no port at all.
 *
 * Two places ask it, with one answer:
 *
 * - `DatingModeService` refuses to turn the mode **on** (`selfie_unverified`)
 *   and says so in `describe()` before anybody tries.
 * - `VerificationModeHook` refuses every Date Mode capability at `can()` step 3
 *   for a dater whose mode was already on when their region opted in — the
 *   rule is "mandatory", not "mandatory for new daters".
 *
 * **The country is the request's**, the one `GeoContextMiddleware` established
 * from the edge, not the profile's home: the law that makes a verification
 * mandatory applies where the person is (Travel Mode moves where a dater
 * *appears*, never which rules apply). A request with no country resolves the
 * flag the way every flag does — a dimension the context cannot answer does
 * not match — so it is **not required**. That is the opposite of the failure
 * direction a restriction usually takes, and it is recorded rather than
 * inverted here (PRD §12 q411): inverting it would make every caller behind
 * an edge that strips the country header unable to date anywhere.
 */

import { Injectable } from '@nestjs/common';
import type { FlagContext } from '@jeiger/contracts';

import { FlagsService } from '../../flags/flags.service.js';
import { ProfileStore } from '../profile.store.js';

@Injectable()
export class DateModeVerificationRule {
  constructor(
    private readonly flags: FlagsService,
    private readonly store: ProfileStore,
  ) {}

  /** Is a photo verification mandatory for Date Mode where this caller is? */
  async required(context: FlagContext): Promise<boolean> {
    return this.flags.isOn('photo_verification_required', context);
  }

  /** Does this account hold the photo badge? */
  async verified(userId: string): Promise<boolean> {
    return (await this.store.badge(userId, 'photo_verified'))?.status === 'active';
  }

  /** Mandatory and missing: the one combination that refuses. */
  async blocks(userId: string, context: FlagContext): Promise<boolean> {
    if (!(await this.required({ ...context, userId }))) return false;
    return !(await this.verified(userId));
  }
}
