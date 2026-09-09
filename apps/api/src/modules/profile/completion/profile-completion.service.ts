/**
 * The completion rules engine (feature map §2, `PROF-4`).
 *
 * "Profile completion % / preview | View | — | Completion rules engine,
 * rendering config" is all any document says, so the two decisions this file
 * makes are worth stating.
 *
 * **What counts is derived, not listed.** The elements are the five things a
 * `PROF-1` profile *is* — a name, a bio, a home location, a language and a
 * photo — plus every catalogue field the caller's country actually offers them.
 * Deriving the second half from `ProfileFieldService.forCountry()` is what
 * makes "add star sign to the product" an administrator writing a row rather
 * than an edit here, and what stops a field a jurisdiction hides counting
 * against somebody who is not allowed to answer it.
 *
 * **The weighting is uniform until an administrator says otherwise.**
 * `profile.completion_weights` ships `{}`, and an element with no entry weighs
 * one (`computeProfileCompletion`). That is the absence of a weighting rather
 * than a guessed one, which is why the key has a default at all — PRD §12
 * question 8's rule is that a *ranking* weight gets none.
 *
 * The percentage is stored on `profiles.completion_pct` by `ProfileService`,
 * which calls this after every write that could move it. Nothing here writes.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  computeProfileCompletion,
  type ProfileCompletion,
  type ProfileField,
} from '@jeiger/contracts';

import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { Profile } from '../entities/profile.entity.js';
import type { ProfileFieldValueRow } from '../entities/profile-field-value.entity.js';
import { PROFILE_OWNER_TYPE } from '../media/profile-media-owner.contributor.js';

/**
 * The five element keys that are not catalogue fields.
 *
 * Named constants because they are what an administrator writes into
 * `profile.completion_weights`, so a typo here is a weight that silently never
 * applies. Catalogue fields are `field.<key>` — prefixed so a future
 * `profile_fields` row keyed `bio` could not collide with the column.
 */
export const COMPLETION_ELEMENTS = {
  displayName: 'display_name',
  bio: 'bio',
  homeLocation: 'home_location',
  language: 'language',
  photo: 'photo',
} as const;

export const CATALOGUE_ELEMENT_PREFIX = 'field.';

/** Everything the engine needs, gathered once by the caller. */
export interface CompletionInput {
  readonly profile: Profile;
  readonly values: readonly ProfileFieldValueRow[];
  /** The fields this account is offered, with requiredness already resolved. */
  readonly fields: readonly (ProfileField & { required: boolean })[];
  /** Resolves `profile.completion_weights` at the right region. */
  readonly country?: string | undefined;
}

@Injectable()
export class ProfileCompletionService {
  private readonly logger = new Logger(ProfileCompletionService.name);

  constructor(
    private readonly config: ConfigStore,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
  ) {}

  async compute(input: CompletionInput): Promise<ProfileCompletion> {
    const answered = new Set(input.values.map((value) => value.fieldId));

    const elements = [
      { key: COMPLETION_ELEMENTS.displayName, complete: filled(input.profile.displayName) },
      { key: COMPLETION_ELEMENTS.bio, complete: filled(input.profile.bio) },
      { key: COMPLETION_ELEMENTS.homeLocation, complete: input.profile.homeLocationId !== null },
      { key: COMPLETION_ELEMENTS.language, complete: filled(input.profile.language) },
      { key: COMPLETION_ELEMENTS.photo, complete: await this.hasPhoto(input.profile.userId) },
      ...input.fields.map((field) => ({
        key: `${CATALOGUE_ELEMENT_PREFIX}${field.key}`,
        complete: answered.has(field.id),
      })),
    ];

    const weights = await this.config.get(
      'profile.completion_weights',
      input.country === undefined ? {} : { region: input.country },
    );

    const { pct, elements: weighted } = computeProfileCompletion(elements, weights);

    return {
      pct,
      elements: weighted,
      // Required *and* unanswered. Requiredness binds while Date Mode is on —
      // see `ProfileValueService` — and this is where it is reported rather
      // than enforced, because refusing a first edit would make an empty
      // profile unfillable. Only fields in `input.fields` can appear, so a
      // field this country hides is never demanded of somebody who is not
      // offered it.
      missingRequired: input.fields
        .filter((field) => field.required && !answered.has(field.id))
        .map((field) => field.key),
    };
  }

  /**
   * Does the profile carry at least one photo?
   *
   * Asked of `MEDIA_LOOKUP`, the narrow port `modules/content` exports —
   * this module may not read `media`. **A failure counts as "no photo" and is
   * logged**, rather than failing the whole profile read: an under-reported
   * percentage during a media outage is recoverable, a 500 on every profile
   * page is not.
   */
  private async hasPhoto(userId: string): Promise<boolean> {
    try {
      return (await this.media.countFor(PROFILE_OWNER_TYPE, userId, 'image')) > 0;
    } catch (error) {
      this.logger.error(
        `could not count profile media for ${userId}; completion treats it as no photo: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}

/** A whitespace-only bio is not a bio. */
function filled(value: string | null): boolean {
  return value !== null && value.trim().length > 0;
}
