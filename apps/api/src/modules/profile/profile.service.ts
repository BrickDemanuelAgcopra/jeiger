/**
 * The unified profile (`PROF-1`, `PROF-5`) — read it, edit it, preview it.
 *
 * PDD §5.2's `profiles` columns, the privacy block, the badges and the
 * statistics, assembled into the two shapes `@jeiger/contracts` declares:
 * `ProfileSchema` for the owner and `ProfilePreviewSchema` for everybody else.
 *
 * Four things this file decides.
 *
 * **The preview is the public route.** "Preview as others see it" is
 * `preview()` called with the owner's own id and a forced relation — not a
 * second rendering. Two renderings would eventually disagree, and the one that
 * disagreed would be the one nobody was looking at.
 *
 * **The naming rules are configuration, applied here.** `checkDisplayName` is
 * pure and shared with the clients; the three numbers it needs are config rows
 * (feature map §2, "naming/bio rules"). Nothing about a name's length is
 * written into this module.
 *
 * **The completion percentage is recomputed on every write that could move
 * it** — an edit here, an answer, a photo — and stored on the row, because it
 * is the one number a card and the search index carry and neither should have
 * to read the whole field set to draw it.
 *
 * **The home location is checked against `locations`, not trusted.**
 * `LocationService` is `GeoModule`'s exported interface; this module never
 * reads that table. An unknown id becomes a *field* error rather than a
 * foreign-key violation the exception filter turns into a 500, because "that
 * city does not exist" is something a form can show on the control that sent it.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  checkDisplayName,
  DEFAULT_PROFILE_PRIVACY,
  isSensitiveProfileField,
  type DisplayNameIssue,
  type ProfileCompletion,
  type ProfileField,
  type ProfilePreview,
  type ProfilePrivacy,
  type ProfileStat,
  type ProfileUpdate,
  type ProfileView,
  type UserBadge,
  type ViewerRelation,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { LocationService } from '../geo/locations/location.service.js';
import { POLICY_SCAN, type PolicyScanPort } from '../trust/policy/policy-scan.port.js';
import { BadgeService } from './badges/badge.service.js';
import { ProfileCompletionService } from './completion/profile-completion.service.js';
import type { Profile } from './entities/profile.entity.js';
import type { ProfileFieldValueRow } from './entities/profile-field-value.entity.js';
import { ProfileFieldService } from './fields/profile-field.service.js';
import { ProfilePrivacyService } from './privacy/profile-privacy.service.js';
import { ProfileEvents } from './profile.events.js';
import { ProfileStore, type ProfileColumnPatch } from './profile.store.js';
import { ProfileStatRegistry } from './stats/profile-stat.registry.js';

/** A display name or bio broke a configured rule. */
export class ProfileFieldRuleError extends Error {
  constructor(
    readonly path: string,
    readonly issue: DisplayNameIssue | 'too_long' | 'unknown_location',
    message: string,
  ) {
    super(message);
    this.name = 'ProfileFieldRuleError';
  }
}

/** The profile is not visible to this viewer, or does not exist. */
export class ProfileNotVisibleError extends Error {
  constructor() {
    super('No such profile, or it is not visible to you.');
    this.name = 'ProfileNotVisibleError';
  }
}

/** Who is asking, as the guard and the geo middleware established it. */
export interface ProfileActor {
  readonly userId: string;
  /** ISO-3166-1 alpha-2 from `request.geo`, never from a parameter. */
  readonly country?: string | undefined;
}

@Injectable()
export class ProfileService {
  constructor(
    private readonly store: ProfileStore,
    private readonly fields: ProfileFieldService,
    private readonly completion: ProfileCompletionService,
    private readonly privacy: ProfilePrivacyService,
    private readonly badges: BadgeService,
    private readonly stats: ProfileStatRegistry,
    private readonly locations: LocationService,
    private readonly config: ConfigStore,
    private readonly events: ProfileEvents,
    /*
     * P85b · `TS-3`. `fake_profile` is the detector §31 row 4 names for exactly
     * these two fields, and a bio is where `scam` reaches strangers.
     * `@Optional()` because the indexer builds people documents and has no
     * `TrustModule`; a required port would make it fail to boot for a feature
     * it never runs.
     */
    @Optional() @Inject(POLICY_SCAN) private readonly policy: PolicyScanPort | undefined,
  ) {}

  private readonly logger = new Logger(ProfileService.name);

  /* --------------------------------------------------------------- read */

  /**
   * `GET /me/profile`.
   *
   * The row is created lazily, so an account that has never edited anything has
   * none — and this answers with a profile of nulls rather than a 404. A
   * settings screen asking "what is my profile" must not have to distinguish
   * "empty" from "missing"; they are the same thing.
   */
  async read(actor: ProfileActor): Promise<ProfileView> {
    const profile = (await this.store.find(actor.userId)) ?? emptyProfile(actor.userId);
    const values = await this.store.values(actor.userId);
    const offered = await this.fields.forCountry(actor.country);

    return {
      ...(await this.publicPart(profile, actor.country)),
      datingEnabled: profile.datingEnabled,
      privacy: this.privacy.settingsOf(profile.privacy),
      fields: this.ownerFields(values, await this.fields.list()),
      completion: await this.completion.compute({
        profile,
        values,
        fields: offered,
        country: actor.country,
      }),
      spotifyConnectedAt: profile.spotifyConnectedAt?.toISOString() ?? null,
      updatedAt: profile.updatedAt.toISOString(),
    };
  }

  /**
   * `GET /profiles/:userId`, and the owner's own preview.
   *
   * `forceRelation` is how the preview works: the owner asks for their own
   * profile as a `stranger` and gets exactly what a stranger gets. It cannot
   * make a viewer *more* privileged than they are — it is only consulted for
   * the owner's own id.
   */
  async preview(
    viewerId: string | null,
    ownerId: string,
    forceRelation?: ViewerRelation,
  ): Promise<ProfilePreview> {
    if (!(await this.privacy.canView(viewerId, ownerId))) throw new ProfileNotVisibleError();

    const actualRelation = await this.privacy.relationOf(viewerId, ownerId);
    const relation =
      forceRelation !== undefined && viewerId === ownerId ? forceRelation : actualRelation;

    const profile = await this.store.find(ownerId);
    if (profile === null) throw new ProfileNotVisibleError();

    const values = await this.store.values(ownerId);
    // The whole catalogue, not the *viewer's* region's slice of it. Region
    // rules decide what may be **answered**, and re-applying them on read would
    // hide a profile's occupation from a viewer who happened to be standing in
    // the wrong country. What decides what is shown is privacy, below.
    const catalogue = await this.fields.list();
    const byKey = new Map<string, ProfileField>(catalogue.map((field) => [field.key, field]));
    const keyOf = new Map(catalogue.map((field) => [field.id, field.key]));

    const settings = this.privacy.settingsOf(profile.privacy);
    const scoped = this.privacy.visibleFields(
      values.flatMap((row) => {
        const fieldKey = keyOf.get(row.fieldId);
        return fieldKey === undefined
          ? []
          : [{ fieldKey, visibility: row.visibility, value: row.value }];
      }),
      byKey,
      settings,
      relation,
    );

    return {
      ...(await this.publicPart(profile, undefined, settings)),
      viewerRelation: relation,
      fields: scoped.map((entry) => ({ fieldKey: entry.fieldKey, value: entry.value })),
      completionPct: profile.completionPct,
    };
  }

  /* -------------------------------------------------------------- write */

  /**
   * `PATCH /me/profile`.
   *
   * Validates what config says, writes, recomputes the percentage in the same
   * call, and announces. `null` clears a column; an omitted key leaves it.
   */
  async update(actor: ProfileActor, input: ProfileUpdate): Promise<ProfileView> {
    const patch: ProfileColumnPatch = {};

    if (input.displayName !== undefined) {
      patch.displayName = await this.checkedName(input.displayName, actor.country);
    }
    if (input.bio !== undefined) {
      patch.bio = await this.checkedBio(input.bio, actor.country);
    }
    if (input.homeLocationId !== undefined) {
      patch.homeLocationId = await this.checkedLocation(input.homeLocationId);
    }
    if (input.language !== undefined) {
      patch.language = input.language ?? null;
    }
    if (input.privacy !== undefined) {
      const current = await this.store.find(actor.userId);
      patch.privacy = { ...this.privacy.settingsOf(current?.privacy), ...input.privacy };
    }

    await this.store.upsert(actor.userId, patch);
    await this.recompute(actor);
    await this.events.publish({ userId: actor.userId, change: 'profile' });
    await this.scanText(actor, patch);

    return this.read(actor);
  }

  /**
   * Hand a changed name or bio to `POLICY_SCAN` (P85b · `TS-3`).
   *
   * **Only when one of the two actually changed.** A privacy toggle, a language
   * or a home location is not text anybody wrote about anybody, and scanning on
   * every `PATCH /me/profile` would send the same bio to a vendor every time
   * somebody flipped a switch — a per-edit bill nobody decided on.
   *
   * After the write, because the detectors need an id to open a case about (a
   * scan with no subject annotates and never files), and never throwing,
   * because a profile edit that failed for a detector would be the blocking
   * scan this design refuses to be.
   */
  private async scanText(actor: ProfileActor, patch: ProfileColumnPatch): Promise<void> {
    if (this.policy === undefined) return;
    if (patch.displayName === undefined && patch.bio === undefined) return;

    const fields = {
      ...(patch.displayName === undefined ? {} : { displayName: patch.displayName }),
      ...(patch.bio === undefined ? {} : { bio: patch.bio }),
    };
    if (Object.values(fields).every((value) => value === null)) return;

    try {
      await this.policy.scan(
        {
          surface: 'profile',
          fields,
          subject: { entityType: 'user', entityId: actor.userId },
        },
        actor.country === undefined ? {} : { region: actor.country },
      );
    } catch (error) {
      this.logger.warn(
        `the policy scan of ${actor.userId}'s profile could not run: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Recompute and store `completion_pct`.
   *
   * Called by every write that could move it — this service's own, an answer,
   * a visibility change, a Spotify connection — so no caller has to remember
   * which of them count. It writes only when the number actually changed, so a
   * no-op edit does not touch `updated_at` twice.
   */
  async recompute(actor: ProfileActor): Promise<ProfileCompletion> {
    const profile = (await this.store.find(actor.userId)) ?? emptyProfile(actor.userId);
    const values = await this.store.values(actor.userId);
    const offered = await this.fields.forCountry(actor.country);

    const completion = await this.completion.compute({
      profile,
      values,
      fields: offered,
      country: actor.country,
    });

    if (completion.pct !== profile.completionPct) {
      await this.store.upsert(actor.userId, { completionPct: completion.pct });
    }

    return completion;
  }

  /* -------------------------------------------------------------- parts */

  /** The columns, badges and statistics both wire shapes carry. */
  private async publicPart(
    profile: Profile,
    country: string | undefined,
    settings?: ProfilePrivacy,
  ): Promise<{
    userId: string;
    displayName: string | null;
    bio: string | null;
    homeLocationId: string | null;
    language: string | null;
    badges: UserBadge[];
    stats: ProfileStat[];
  }> {
    const hideStats = settings?.hideStats ?? false;

    return {
      userId: profile.userId,
      displayName: profile.displayName,
      bio: profile.bio,
      homeLocationId: profile.homeLocationId,
      language: profile.language,
      badges: await this.badges.activeFor(profile.userId),
      stats: hideStats
        ? []
        : await this.stats.statsFor(
            profile.userId,
            await this.config.get(
              'profile.visible_stats',
              country === undefined ? {} : { region: country },
            ),
          ),
    };
  }

  /**
   * The owner's field list: every answer, plus what the catalogue calls it.
   *
   * Keyed off the whole catalogue rather than the region's slice, so an answer
   * given where the field is offered stays visible — and deletable — to its
   * owner after they travel. Writing it again in a country that hides the field
   * is still refused; that is `validateProfileFieldValue`'s job and not this
   * list's.
   */
  private ownerFields(
    values: readonly ProfileFieldValueRow[],
    catalogue: readonly ProfileField[],
  ): ProfileView['fields'] {
    const keyOf = new Map(catalogue.map((field) => [field.id, field.key]));

    return values.flatMap((row) => {
      const fieldKey = keyOf.get(row.fieldId);
      // A field the catalogue no longer has at all. The foreign key cascades,
      // so this is only reachable mid-migration.
      if (fieldKey === undefined) return [];

      return [
        {
          fieldKey,
          value: row.value,
          visibility: row.visibility,
          sensitive: isSensitiveProfileField(fieldKey),
          updatedAt: row.updatedAt.toISOString(),
        },
      ];
    });
  }

  /* --------------------------------------------------------------- rules */

  private async checkedName(
    name: string | null,
    country: string | undefined,
  ): Promise<string | null> {
    if (name === null || name === '') return null;

    const scope = country === undefined ? {} : { region: country };
    const issue = checkDisplayName(name, {
      minLength: await this.config.get('profile.display_name_min_length', scope),
      maxLength: await this.config.get('profile.display_name_max_length', scope),
      pattern: await this.config.get('profile.display_name_pattern', scope),
    });

    if (issue !== null) {
      throw new ProfileFieldRuleError('displayName', issue, MESSAGES[issue]);
    }
    return name.trim();
  }

  private async checkedBio(
    bio: string | null,
    country: string | undefined,
  ): Promise<string | null> {
    if (bio === null || bio === '') return null;

    const max = await this.config.get(
      'profile.bio_max_length',
      country === undefined ? {} : { region: country },
    );
    if (bio.trim().length > max) {
      throw new ProfileFieldRuleError('bio', 'too_long', `A bio may be at most ${max} characters.`);
    }
    return bio.trim();
  }

  /**
   * A home location has to be a real `locations` row.
   *
   * Asked of `LocationService` rather than left to the foreign key, so an
   * unknown id is a field error a form can attach to a control instead of a
   * constraint violation the error filter turns into a 500.
   */
  private async checkedLocation(locationId: string | null): Promise<string | null> {
    if (locationId === null) return null;

    try {
      await this.locations.get(locationId);
      return locationId;
    } catch {
      throw new ProfileFieldRuleError('homeLocationId', 'unknown_location', 'No such location.');
    }
  }
}

const MESSAGES: Record<DisplayNameIssue, string> = {
  too_short: 'That name is too short.',
  too_long: 'That name is too long.',
  invalid_characters: 'That name contains characters that are not allowed.',
};

/**
 * The profile of an account that has never written one.
 *
 * A value rather than a `null` return, because "no row" and "an empty profile"
 * are the same state — the row is created lazily — and forcing every caller to
 * handle both would be one branch per read site for a distinction that means
 * nothing.
 */
function emptyProfile(userId: string): Profile {
  const now = new Date();
  return {
    userId,
    displayName: null,
    bio: null,
    homeLocationId: null,
    language: null,
    datingEnabled: false,
    datingChangedAt: null,
    completionPct: 0,
    privacy: { ...DEFAULT_PROFILE_PRIVACY },
    spotifyConnectedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}
