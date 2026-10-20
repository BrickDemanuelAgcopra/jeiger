/**
 * `modules/profile` — the unified profile (PDD §4, `PROF-*`, `AUTH-5`).
 *
 * Three prompts built it: **P11** the Date Mode toggle (`AUTH-5`), **P16** the
 * `PROF-3` field catalogue, and **P18** everything else — the `profiles`
 * columns of PDD §5.2, `profile_field_values`, privacy, badges, statistics,
 * completion, the preview and the Spotify integration.
 *
 * It is here rather than in `identity` for one reason that has only got
 * stronger: PDD §5.2 puts `dating_enabled` on `profiles`, and a table two
 * modules write is exactly what CLAUDE.md's module rule forbids.
 *
 * ## `@Global()` since P18, and for one export
 *
 * `ProfileStatRegistry`. `modules/identity` registers `member_since` into it,
 * P22 will register `review_count` and P48 `rsvp_count` — three modules that
 * would otherwise each need an import line expressing nothing, which is the
 * graph `ConfigModule`, `FlagsModule`, `GeoModule`, `TaxonomyModule` and
 * `ContentModule` are all `@Global()` to avoid. `ProfileFieldService` and
 * `ProfileAgeService` are exported beside it: the first is what P65's candidate
 * query asks "which fields are filterable", the second is what
 * `ProfileAgeGuard` needs from the composition root.
 *
 * ## The five registries this module touches
 *
 * Everything crossing a module boundary here is a contributor, in both
 * directions, and none of it is an import of somebody else's repository:
 *
 * | Registry | Direction | Why |
 * |---|---|---|
 * | `ModeEligibilityRegistry` | out | `DatingModeHook` — PDD §6 step 3 (P11) |
 * | `DataRightsRegistry` | out | erasure and export of three tables (`AUTH-6`) |
 * | `MediaOwnerRegistry` | out | `profile` media, whose visibility is `PROF-5` |
 * | `ProfileStatRegistry` | in | `member_since` from identity, and P22/P48 |
 * | `ViewerRelationRegistry` | in | `matches` from P65, blocks from P24 |
 * | `MESSAGING_POLICY` | out | `PROF-5`'s `dmControl`, decided — P24 enforces it |
 * | `PEOPLE_DISCOVERY` | out | feature map §19's nearby discovery, a `profiles ⋈ locations` query |
 * | `PLACE_RESIDENTS` | out | P90d · which of these accounts live in a country or city — a filter, never a list |
 * | `PROFILE_NAMES` | out | display names, batched — P42's join-request notification has to name who asked |
 * | `PROFILE_BOOTSTRAP` | out | TASK-125 · identity creates the row at registration, with the registered name and the new-account privacy (q678, q684) |
 * | `SENSITIVE_FIELD_REGIONS` | out | P100d · which sensitive fields the catalogue offers in a country — a registration form follows the same rule |
 *
 * **P17 claimed the `profile` media owner and P18 takes it back**, which is the
 * pattern working rather than a correction: `modules/content` could answer "the
 * owner is the uploader" and could not answer "who else may see it".
 *
 * ## What it reaches for, and how
 *
 * `LocationService` (a home location must be a real `locations` row),
 * `CatalogService` (a catalogue-backed field's legal options) and `MEDIA_LOOKUP`
 * (has this profile a photo; is this media id the answerer's own) — all three
 * are exported interfaces or ports from `@Global()` modules, so this module
 * imports none of them and reads none of their tables.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ProfileAgeGuard } from './age/profile-age.guard.js';
import { ProfileAgeService } from './age/profile-age.service.js';
import { AdminBadgeHoldersController } from './badges/admin-badge-holders.controller.js';
import { AdminBadgesController } from './badges/admin-badges.controller.js';
import { BadgeService } from './badges/badge.service.js';
import { EARNED_BADGES } from './badges/earned-badges.port.js';
import { EarnedBadgesService } from './badges/earned-badges.service.js';
import { TrustBadgeListener } from './badges/trust-badge.listener.js';
import { VERIFICATION_BADGES } from './badges/verification-badges.port.js';
import { VerificationBadgesService } from './badges/verification-badges.service.js';
import { ProfileCompletionService } from './completion/profile-completion.service.js';
import { ProfileInsightsService } from './insights/profile-insights.service.js';
import { DatingModeService } from './dating-mode.service.js';
import { Profile } from './entities/profile.entity.js';
import { ProfileFieldValueRow } from './entities/profile-field-value.entity.js';
import { ProfileFieldRow } from './entities/profile-field.entity.js';
import { UserBadgeRow } from './entities/user-badge.entity.js';
import { AdminProfileFieldsController } from './fields/admin-profile-fields.controller.js';
import { ProfileFieldsController } from './fields/profile-fields.controller.js';
import { ProfileFieldService } from './fields/profile-field.service.js';
import { ProfileValueService } from './fields/profile-value.service.js';
import { MeDatingModeController } from './me-dating-mode.controller.js';
import { MeProfileController } from './me-profile.controller.js';
import { ProfileMediaOwnerContributor } from './media/profile-media-owner.contributor.js';
import { DatingModeHook } from './mode/dating-mode.hook.js';
import { DateModeVerificationRule } from './mode/date-mode-verification.rule.js';
import { VerificationModeHook } from './mode/verification-mode.hook.js';
import { ProfilePrivacyService } from './privacy/profile-privacy.service.js';
import { MESSAGING_POLICY } from './privacy/messaging-policy.port.js';
import { MessagingPolicyService } from './privacy/messaging-policy.service.js';
import { PEOPLE_DISCOVERY } from './discovery/people-discovery.port.js';
import { PLACE_RESIDENTS } from './discovery/place-residents.port.js';
import { PlaceResidentsService } from './discovery/place-residents.service.js';
import { PROFILE_BOOTSTRAP } from './directory/profile-bootstrap.port.js';
import { ProfileBootstrapService } from './directory/profile-bootstrap.service.js';
import { PROFILE_NAMES } from './directory/profile-names.port.js';
import { PROFILE_ATTRIBUTES } from './directory/profile-attributes.port.js';
import { SENSITIVE_FIELD_REGIONS } from './directory/sensitive-field-regions.port.js';
import { SensitiveFieldRegionsService } from './directory/sensitive-field-regions.service.js';
import { ProfileAttributesService } from './directory/profile-attributes.service.js';
import { ProfileSegmentRules } from './directory/profile-segment-rules.js';
import { DATING_PROFILES } from './directory/dating-profiles.port.js';
import { DatingProfilesService } from './directory/dating-profiles.service.js';
import { ProfileNamesService } from './directory/profile-names.service.js';
import { PeopleDiscoveryService } from './discovery/people-discovery.service.js';
import { ViewerRelationRegistry } from './privacy/viewer-relation.registry.js';
import { LEADERBOARD_PROFILES } from './privacy/leaderboard-profiles.port.js';
import { LeaderboardProfilesService } from './privacy/leaderboard-profiles.service.js';
import { LeaderboardVisibilityRegistry } from './privacy/leaderboard-visibility.registry.js';
import { ProfileDataRightsContributor } from './profile-data-rights.contributor.js';
import { AdminRecommendationController } from './recommend/admin-recommendation.controller.js';
import { ProfileRecommendationRow } from './recommend/profile-recommendation.entity.js';
import { ProfileRecommendationService } from './recommend/profile-recommendation.service.js';
import { ProfileRecommendationStore } from './recommend/profile-recommendation.store.js';
import {
  MyRecommendationsController,
  ProfileRecommendationController,
  RecommendationLinkController,
} from './recommend/recommendation.controller.js';
import { ReferralRecorder } from './recommend/referral.recorder.js';
import { ProfileEvents } from './profile.events.js';
import { ProfileService } from './profile.service.js';
import { ProfileStore } from './profile.store.js';
import { ProfilesController } from './profiles.controller.js';
import { MeSpotifyController } from './spotify/me-spotify.controller.js';
import { SpotifyHttpClient } from './spotify/spotify-http.client.js';
import { SpotifyService } from './spotify/spotify.service.js';
import { SPOTIFY_CLIENT } from './spotify/spotify.types.js';
import { ProfileStagingSeedContributor } from './seed/profile-staging-seed.contributor.js';
import { ProfileStatRegistry } from './stats/profile-stat.registry.js';
import { MeDatingTravelController } from './travel/me-dating-travel.controller.js';
import { ProfileTravelRow } from './travel/profile-travel.entity.js';
import { TravelService } from './travel/travel.service.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Profile,
      ProfileFieldRow,
      ProfileFieldValueRow,
      UserBadgeRow,
      ProfileTravelRow,
      // P87d · `PROF-6`.
      ProfileRecommendationRow,
    ]),
  ],
  controllers: [
    MeDatingModeController,
    // P70 · `GEO-3`.
    MeDatingTravelController,
    MeProfileController,
    MeSpotifyController,
    ProfilesController,
    ProfileFieldsController,
    AdminProfileFieldsController,
    AdminBadgesController,
    AdminBadgeHoldersController,
    /*
     * P87d · `PROF-6`. Three narrow prefixes rather than one under
     * `profiles/:userId`, so nothing can shadow `ProfilesController`'s own
     * route (P54/P82b) — and `ProfilesController` is declared above them,
     * which `route-shadowing.e2e.test.ts` holds.
     */
    ProfileRecommendationController,
    MyRecommendationsController,
    RecommendationLinkController,
    AdminRecommendationController,
  ],
  providers: [
    ProfileStore,
    ProfileEvents,
    ProfileService,
    ProfileFieldService,
    ProfileValueService,
    ProfileCompletionService,
    // P84c · `PROF-4`'s AI half. Reads `AI_ENGINE` and `MEDIA_PIXELS`, both
    // `@Optional()` so a composition root without them still boots.
    ProfileInsightsService,
    ProfilePrivacyService,
    ViewerRelationRegistry,
    ProfileStatRegistry,
    BadgeService,
    /*
     * P25 · `TS-2`. Feature map §31's "revoke badges", carried out here because
     * `user_badges` is this module's table and `modules/trust` may not write
     * it. In every process, for the reason `TrustEnforcementListener` records.
     */
    TrustBadgeListener,
    // P75 · PDD §19 step 3. Date Mode for the two staging daters; injected by nothing.
    ProfileStagingSeedContributor,
    SpotifyService,
    ProfileAgeService,
    ProfileAgeGuard,
    // P70 · `VER-1`. The region's mandatory photo verification, asked by the
    // toggle and by `VerificationModeHook` — one rule, two askers.
    DateModeVerificationRule,
    DatingModeService,
    // P70 · `GEO-3`. Where a dater appears; `DatingProfilesService` reads the row.
    TravelService,
    /*
     * P24's two seams, both bound to tokens rather than exported as classes.
     *
     * `MESSAGING_POLICY` decides `PROF-5`'s `dmControl`, which this module
     * stores and `modules/social` enforces — neither can answer it alone, and
     * `messaging-policy.port.ts` sets out why. `PEOPLE_DISCOVERY` answers
     * feature map §19's "nearby discovery", which is a `profiles ⋈ locations`
     * question and therefore not one a social module may ask directly.
     */
    MessagingPolicyService,
    PeopleDiscoveryService,
    { provide: MESSAGING_POLICY, useExisting: MessagingPolicyService },
    { provide: PEOPLE_DISCOVERY, useExisting: PeopleDiscoveryService },
    // P90d · narrows a campaign's consenting ids to one country or city.
    PlaceResidentsService,
    { provide: PLACE_RESIDENTS, useExisting: PlaceResidentsService },
    /*
     * P42's one. `profiles.display_name` is this module's column and a
     * notification *about* somebody has to name them — `events.join_request`
     * says "{{requesterName}} asked to join {{groupName}}". Batched and
     * names-only; `profile-names.port.ts` sets out why it carries no viewer and
     * applies no privacy.
     */
    ProfileNamesService,
    { provide: PROFILE_NAMES, useExisting: ProfileNamesService },
    // TASK-125 · q678: identity creates the row at registration.
    ProfileBootstrapService,
    { provide: PROFILE_BOOTSTRAP, useExisting: ProfileBootstrapService },
    // P50. The rule engine's half of a badge; `modules/group`'s reputation job sets Super Organizer.
    EarnedBadgesService,
    { provide: EARNED_BADGES, useExisting: EarnedBadgesService },
    // P70. The verification half: `modules/trust`'s review queue sets photo_verified / id_verified.
    VerificationBadgesService,
    { provide: VERIFICATION_BADGES, useExisting: VerificationBadgesService },
    // P48. Public age, gender and interests for RSVP insights.
    ProfileAttributesService,
    { provide: PROFILE_ATTRIBUTES, useExisting: ProfileAttributesService },
    // P100e · `NET-1`: a saved segment's `topics` rule, over public interests.
    ProfileSegmentRules,
    // P100d. A registration form's sensitive questions follow the catalogue's region rules.
    SensitiveFieldRegionsService,
    { provide: SENSITIVE_FIELD_REGIONS, useExisting: SensitiveFieldRegionsService },
    /*
     * P65 · `DATE-2`. What the dating engine may know about a person: Date
     * Mode, home location, public answers to filterable fields (plus the two
     * filter inputs), verification. `dating-profiles.port.ts` says why the
     * candidate document is built there from facts answered here, and why a
     * non-public answer never reaches it.
     */
    DatingProfilesService,
    { provide: DATING_PROFILES, useExisting: DatingProfilesService },
    /*
     * P64 · `RPS-7`. Who may be listed on a leaderboard and which country's
     * board they belong to — the opt-out is this module's column, Incognito is
     * P71's contributor into the registry, and the country is `home_location_id`
     * resolved through geo. `leaderboard-profiles.port.ts` says why a game
     * module must never read any of the three itself.
     */
    LeaderboardVisibilityRegistry,
    LeaderboardProfilesService,
    { provide: LEADERBOARD_PROFILES, useExisting: LeaderboardProfilesService },
    // The three registrations this module makes into other modules' registries.
    // Each is a provider that does its work in `onModuleInit` and is injected by
    // nothing, which is the point of the pattern.
    DatingModeHook,
    VerificationModeHook,
    ProfileDataRightsContributor,
    ProfileMediaOwnerContributor,
    // P87d · `PROF-6`. `ReferralRecorder` reads the `@Global()`
    // `AnalyticsEventsService`, so nothing is imported for it.
    ProfileRecommendationStore,
    ProfileRecommendationService,
    ReferralRecorder,
    // Bound to a token so a unit test supplies a fake without a network, and so
    // the service's rules — the cap, the refusal, the fact that no token is
    // stored — are testable against a Spotify that does not exist.
    { provide: SPOTIFY_CLIENT, useClass: SpotifyHttpClient },
  ],
  exports: [
    ProfileFieldService,
    ProfileStatRegistry,
    ViewerRelationRegistry,
    ProfileAgeService,
    MESSAGING_POLICY,
    PEOPLE_DISCOVERY,
    PLACE_RESIDENTS,
    PROFILE_NAMES,
    PROFILE_BOOTSTRAP,
    EARNED_BADGES,
    VERIFICATION_BADGES,
    PROFILE_ATTRIBUTES,
    SENSITIVE_FIELD_REGIONS,
    DATING_PROFILES,
    LEADERBOARD_PROFILES,
    LeaderboardVisibilityRegistry,
  ],
})
export class ProfileModule {}
