/**
 * `PROF-5` — who may see what, and the one function that decides it.
 *
 * Three settings live in `profiles.privacy_json` (hide groups, hide interests,
 * DM control) and one lives on every answer (`profile_field_values.visibility`,
 * the field-level privacy of feature map §2). This service holds the rule that
 * combines them with **who is asking**, and it is the only place that rule
 * exists — the preview endpoint, the media contributor and P24's messaging gate
 * all ask this rather than each deciding for itself.
 *
 * Two properties are worth stating outright.
 *
 * **A viewer learns what they may see, never what was hidden.** `visibleFields`
 * *drops* an answer rather than returning it flagged, because "this profile has
 * an ethnicity you cannot see" is itself the disclosure the setting exists to
 * prevent. It is the same rule P16 applied to region-hidden fields, for the
 * same reason.
 *
 * **`hideInterests` is a section rule, not a field rule.** Feature map §2 says
 * "hide groups/interests" — a single switch over a family of answers — so it is
 * applied by the catalogue's `section`, not by naming five field keys here. An
 * administrator moving a field into the interests section moves it under the
 * switch, which is what makes the catalogue the source of truth.
 */

import { Injectable } from '@nestjs/common';
import {
  DEFAULT_PROFILE_PRIVACY,
  type ProfileField,
  type ProfileFieldVisibility,
  type ProfilePrivacy,
  type ViewerRelation,
} from '@jeiger/contracts';

import { ViewerRelationRegistry } from './viewer-relation.registry.js';

/** The section `hideInterests` covers, as the catalogue seeds it. */
export const INTERESTS_SECTION = 'interests';

/** One stored answer, as this service needs to see it. */
export interface PrivacyScopedValue {
  readonly fieldKey: string;
  readonly visibility: ProfileFieldVisibility;
  readonly value: unknown;
}

@Injectable()
export class ProfilePrivacyService {
  constructor(private readonly relations: ViewerRelationRegistry) {}

  /**
   * How a viewer stands to a profile.
   *
   * `null` is a logged-out visitor, and they are a stranger — the same answer
   * an unrelated signed-in account gets, because being signed in is not a
   * relationship.
   */
  async relationOf(viewerId: string | null, ownerId: string): Promise<ViewerRelation> {
    if (viewerId === null) return 'stranger';
    if (viewerId === ownerId) return 'self';
    return (await this.relations.isMatch(viewerId, ownerId)) ? 'match' : 'stranger';
  }

  /**
   * May this viewer open this profile at all?
   *
   * Two rules, and both are decisions rather than transcription.
   *
   * **A profile is visible to signed-in accounts only.** `PROF-1` calls it a
   * "unified *public* profile" and feature map §2's Consumer column is "Edit",
   * neither of which says whether a logged-out visitor may read one — and the
   * profile carries dating answers, so shipping it open is the direction that
   * cannot be taken back (PRD §12 question 51; question 46 asks the same thing
   * of the photos). Opening it later is one line and a flag.
   *
   * **A block hides the profile from both sides.** Asked of
   * `ViewerRelationRegistry`, which fails *closed* — see `isBlocked` there.
   * Nothing registers it until P24, so today nobody is blocked.
   */
  async canView(viewerId: string | null, ownerId: string): Promise<boolean> {
    if (viewerId === null) return false;
    if (viewerId === ownerId) return true;
    return !(await this.relations.isBlocked(viewerId, ownerId));
  }

  /**
   * Merge a stored privacy block with the shipped defaults.
   *
   * A row written before a setting existed has no key for it, and the schema is
   * strict — so the default fills the gap rather than the read failing. Which
   * makes adding a fifth setting a contracts change and nothing else.
   */
  settingsOf(stored: Partial<ProfilePrivacy> | null | undefined): ProfilePrivacy {
    return { ...DEFAULT_PROFILE_PRIVACY, ...stored };
  }

  /**
   * The answers this viewer may see.
   *
   * The order is: the owner sees everything, then the two switches that hide a
   * whole family, then each answer's own visibility. A field the caller's
   * *region* hides is not filtered here — a stored answer's region rule was
   * checked when it was written, and re-checking it against the *viewer's*
   * country would hide a profile's occupation from a traveller.
   */
  visibleFields<TValue extends PrivacyScopedValue>(
    values: readonly TValue[],
    fieldsByKey: ReadonlyMap<string, ProfileField>,
    privacy: ProfilePrivacy,
    relation: ViewerRelation,
  ): TValue[] {
    if (relation === 'self') return [...values];

    return values.filter((entry) => {
      if (privacy.hideInterests) {
        const field = fieldsByKey.get(entry.fieldKey);
        if (field?.section === INTERESTS_SECTION) return false;
      }

      return this.allows(entry.visibility, relation);
    });
  }

  /**
   * Does one visibility value admit this viewer?
   *
   * `hidden` admits nobody but the owner, who never reaches here. `matches`
   * admits a match — and, while nothing has registered a
   * `ViewerRelationContributor`, that is nobody, which is the documented and
   * deliberately conservative state until P65 lands.
   */
  allows(visibility: ProfileFieldVisibility, relation: ViewerRelation): boolean {
    switch (visibility) {
      case 'public':
        return true;
      case 'matches':
        return relation === 'match';
      case 'hidden':
        return relation === 'self';
    }
  }

}
