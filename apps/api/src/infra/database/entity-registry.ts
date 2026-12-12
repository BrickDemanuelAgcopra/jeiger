/**
 * Every TypeORM entity in `apps/api`, in one list.
 *
 * A composition root, like `AppModule` — the one place infra is allowed to know
 * the modules exist. TypeORM builds entity metadata during `initialize()` from
 * `options.entities`, so the list has to be complete *before* the DataSource
 * connects; `autoLoadEntities` would satisfy the Nest app but not
 * `data-source.cli.ts`, which drives `db:migrate:generate` outside the
 * container and would then generate migrations against an empty schema.
 *
 * Adding an entity means adding it here. A module that forgets fails loudly on
 * its first query (`EntityMetadataNotFoundError`), not silently.
 */

import { BusinessAttributeValueRow } from '../../modules/business/entities/business-attribute-value.entity.js';
import { BusinessCategoryRow } from '../../modules/business/entities/business-category.entity.js';
import { BusinessClosureRow } from '../../modules/business/entities/business-closure.entity.js';
import { BusinessReportRow } from '../../modules/business/entities/business-report.entity.js';
import { BusinessSpecialHoursRow } from '../../modules/business/entities/business-special-hours.entity.js';
import { BusinessSubmissionRow } from '../../modules/business/entities/business-submission.entity.js';
import { BusinessRow } from '../../modules/business/entities/business.entity.js';
import {
  PortfolioAlbumRow,
  PortfolioItemRow,
} from '../../modules/business/portfolio/portfolio.entities.js';
import { BusinessDigestRow } from '../../modules/business/digest/business-digest.entity.js';
import { BusinessPostRow } from '../../modules/business/posts/business-post.entity.js';
import { SponsorRow } from '../../modules/group/sponsors/sponsor.entity.js';
import { NetworkGroupRow, NetworkRow } from '../../modules/group/networks/network.entity.js';
import {
  OrganizationImportRecordRow,
  OrganizationLocationGroupMemberRow,
  OrganizationLocationGroupRow,
  OrganizationLocationRow,
  OrganizationRow,
} from '../../modules/business/organizations/organization.entity.js';
import {
  HolidayTemplateDateRow,
  HolidayTemplateRow,
} from '../../modules/business/entities/holiday-template.entity.js';
import { VerificationRow } from '../../modules/business/entities/verification.entity.js';
import { ProductLikeRow } from '../../modules/business/products/entities/product-like.entity.js';
import {
  ProductStatsDailyRow,
  ProductStatsRow,
} from '../../modules/business/products/entities/product-stats.entity.js';
import { ProductRow } from '../../modules/business/products/entities/product.entity.js';
import { EventCohostRow } from '../../modules/event/cohosts/event-cohost.entity.js';
import {
  EventInvitationStyleRow,
  InvitationStyleTemplateRow,
} from '../../modules/event/style/invitation-style.entity.js';
import { EventDraftRow } from '../../modules/event/entities/event-draft.entity.js';
import {
  EventHostRow,
  EventParticipantRow,
  EventThemeRow,
  EventTypeRuleRow,
} from '../../modules/event/entities/event-children.entity.js';
import { EventRow } from '../../modules/event/entities/event.entity.js';
import {
  EventTemplateApplicationRow,
  EventTemplateRow,
  EventTemplateVersionRow,
} from '../../modules/event/entities/event-template.entity.js';
import {
  CalendarFeedTokenRow,
  CalendarSyncItemRow,
  EventSeriesRow,
  IntegrationConnectionRow,
  SavedEventRow,
} from '../../modules/event/entities/event-calendar.entity.js';
import {
  CostShareSchemeRow,
  EventCostShareRow,
  EventStateTransitionRow,
  ProposalRoundRow,
  RpsPaymentConfirmationRow,
} from '../../modules/costshare/entities/cost-share.entity.js';
import { RpsCycleRow, RpsGameRow } from '../../modules/game/entities/rps-game.entity.js';
import {
  RpsCheatReportRow,
  RpsLeaderboardEntryRow,
  RpsLeaderboardRow,
  RpsPlayerStatsRow,
} from '../../modules/game/entities/rps-standings.entity.js';
import {
  CheckInRow,
  RsvpRow,
  RsvpSettingsRow,
  WaitlistEntryRow,
} from '../../modules/rsvp/entities/rsvp.entity.js';
import { MeetupGuestRow } from '../../modules/rsvp/meetup/meetup-guest.entity.js';
import {
  TicketOrderLineRow,
  TicketOrderRow,
  TicketOrderTransitionRow,
  TicketPayoutRow,
  TicketPromoRow,
  TicketTierRow,
} from '../../modules/rsvp/tickets/ticket.entity.js';
import { DUES_ENTITIES } from '../../modules/rsvp/dues/dues.entity.js';
import { FUNDRAISING_ENTITIES } from '../../modules/rsvp/fundraising/fundraising.entity.js';
import {
  VenueBookingRow,
  VenueThemeNoticeRow,
} from '../../modules/restaurant/entities/venue-booking.entity.js';
import { VenueBookingPaymentRow } from '../../modules/restaurant/entities/venue-booking-payment.entity.js';
import { VenuePaymentProfileRow } from '../../modules/restaurant/entities/venue-payment-profile.entity.js';
import {
  EventChatRow,
  EventCommentLikeRow,
  EventCommentReportRow,
  EventCommentRow,
} from '../../modules/event/entities/event-comment.entity.js';
import {
  GroupDiscussionFollowRow,
  GroupDiscussionLikeRow,
  GroupDiscussionReplyLikeRow,
  GroupDiscussionReplyRow,
  GroupDiscussionReportRow,
  GroupDiscussionRow,
  GroupStatisticsRow,
  OrganizerReputationRow,
} from '../../modules/group/entities/group-discussion.entity.js';
import { GroupMemberRow } from '../../modules/group/entities/group-member.entity.js';
import { GroupQuestionRow } from '../../modules/group/entities/group-question.entity.js';
import { GroupRow } from '../../modules/group/entities/group.entity.js';
import {
  BillingProfileRow,
  BillingSubscriptionRow,
  PaymentMethodRow,
  StoreAccountRow,
} from '../../modules/commerce/entities/billing.entity.js';
import {
  CouponRedemptionRow,
  CouponRow,
  DisputeRow,
  InvoiceRow,
  PayoutAccountRow,
  PayoutRow,
  WebhookEventRow,
} from '../../modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../modules/commerce/entities/transaction.entity.js';
import { FeeScheduleRowEntity } from '../../modules/monetization/entities/fee-schedule.entity.js';
import { AiPromptRow, AiUsageDailyRow } from '../../modules/ai/entities/ai.entity.js';
import { CaseRow } from '../../modules/trust/entities/case.entity.js';
import { ReportRow } from '../../modules/trust/entities/report.entity.js';
import { UserRestrictionRow } from '../../modules/trust/entities/user-restriction.entity.js';
import { TravelCityRow } from '../../modules/geo/travel/travel-city.entity.js';
import { ProfileTravelRow } from '../../modules/profile/travel/profile-travel.entity.js';
import { ProfileRecommendationRow } from '../../modules/profile/recommend/profile-recommendation.entity.js';
import { TRUST_VERIFICATION_ENTITIES } from '../../modules/trust/verification/person-verification.entity.js';
import { TRUST_DETECTION_ENTITIES } from '../../modules/trust/detections/detection.entity.js';
import { ConversationParticipantRow } from '../../modules/social/entities/conversation-participant.entity.js';
import { ConversationRow } from '../../modules/social/entities/conversation.entity.js';
import { ForumReplyRow, ForumThreadRow } from '../../modules/social/entities/forum.entity.js';
import { CallQualityReportRow, CallRow } from '../../modules/social/entities/call.entity.js';
import {
  CmsDocumentRow,
  CmsRevisionRow,
  LegalAcceptanceRow,
} from '../../modules/cms/entities/cms.entities.js';
import { FollowRow } from '../../modules/social/entities/follow.entity.js';
import { FriendshipRow } from '../../modules/social/entities/friendship.entity.js';
import { UserBlockRow } from '../../modules/social/entities/user-block.entity.js';
import { UserReportRow } from '../../modules/social/entities/user-report.entity.js';
import { SearchFeaturedSlotRow } from '../../modules/search/entities/search-featured-slot.entity.js';
import { SearchQueryStatRow } from '../../modules/search/entities/search-query-stat.entity.js';
import { SearchRelatedQueryRow } from '../../modules/search/entities/search-related-query.entity.js';
import { CollectionEditorialSlotRow } from '../../modules/content/collections/entities/collection-editorial-slot.entity.js';
import { CollectionItemRow } from '../../modules/content/collections/entities/collection-item.entity.js';
import {
  CollectionCollaboratorRow,
  CollectionFollowRow,
} from '../../modules/content/collections/entities/collection-membership.entity.js';
import { CollectionReportRow } from '../../modules/content/collections/entities/collection-report.entity.js';
import { CollectionRow } from '../../modules/content/collections/entities/collection.entity.js';
import { MediaReportRow } from '../../modules/content/media/entities/media-report.entity.js';
import { MediaRow } from '../../modules/content/media/entities/media.entity.js';
import { ReviewAggregateRow } from '../../modules/content/reviews/entities/review-aggregate.entity.js';
import { ReviewReportRow } from '../../modules/content/reviews/entities/review-report.entity.js';
import {
  ReviewFeedbackRow,
  ReviewReplyRow,
  ReviewVoteRow,
} from '../../modules/content/reviews/entities/review-thread.entity.js';
import { ReviewOfTheDayRow } from '../../modules/content/reviews/entities/review-of-the-day.entity.js';
import { ReviewRow } from '../../modules/content/reviews/entities/review.entity.js';
import {
  BusinessAnswerRow,
  BusinessAnswerVoteRow,
  BusinessQuestionFollowRow,
  BusinessQuestionRow,
} from '../../modules/content/qa/entities/qa.entity.js';
import {
  ProductCommentLikeRow,
  ProductCommentRow,
} from '../../modules/content/product-comments/entities/product-comment.entity.js';
import { CanvaConnectionRow, CanvaDesignRow } from '../../modules/content/canva/canva.entities.js';
import { GreetingCardRow } from '../../modules/content/greeting-cards/greeting-card.entity.js';
import { EligibilityRuleRow } from '../../modules/config/eligibility/entities/eligibility-rule.entity.js';
import { AdminAudit } from '../../modules/config/entities/admin-audit.entity.js';
import { ConfigSetting } from '../../modules/config/entities/config-setting.entity.js';
import { Permission } from '../../modules/config/rbac/entities/permission.entity.js';
import { RolePermission } from '../../modules/config/rbac/entities/role-permission.entity.js';
import { Role } from '../../modules/config/rbac/entities/role.entity.js';
import { UserRole } from '../../modules/config/rbac/entities/user-role.entity.js';
import { PlanEntitlementRow } from '../../modules/entitlement/entities/plan-entitlement.entity.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../modules/entitlement/entities/price-book.entity.js';
import { Plan } from '../../modules/entitlement/entities/plan.entity.js';
import { QuotaRowEntity } from '../../modules/entitlement/entities/quota.entity.js';
import { UserSubscriptionRow } from '../../modules/entitlement/entities/user-subscription.entity.js';
import { FeatureFlag } from '../../modules/flags/entities/feature-flag.entity.js';
import { GeoFeatureRuleRow } from '../../modules/geo/entities/geo-feature-rule.entity.js';
import { LocationRow } from '../../modules/geo/entities/location.entity.js';
import { ServiceAreaRow } from '../../modules/geo/entities/service-area.entity.js';
import { DataRequest } from '../../modules/identity/entities/data-request.entity.js';
import { RefreshToken } from '../../modules/identity/entities/refresh-token.entity.js';
import { UserCredential } from '../../modules/identity/entities/user-credential.entity.js';
import { UserDevice } from '../../modules/identity/entities/user-device.entity.js';
import { UserPasskey } from '../../modules/identity/entities/user-passkey.entity.js';
import { UserRecoveryCode } from '../../modules/identity/entities/user-recovery-code.entity.js';
import { UserTotp } from '../../modules/identity/entities/user-totp.entity.js';
import { UserIdentity } from '../../modules/identity/entities/user-identity.entity.js';
import { UserSession } from '../../modules/identity/entities/user-session.entity.js';
import { UserToken } from '../../modules/identity/entities/user-token.entity.js';
import { User } from '../../modules/identity/entities/user.entity.js';
import { DatingPreferencesRow } from '../../modules/dating/preferences/dating-preferences.entity.js';
import { DatingVisibilityRow } from '../../modules/dating/visibility/dating-visibility.entity.js';
import { DatingSwipeRow } from '../../modules/dating/swipes/dating-swipe.entity.js';
import { MatchRow } from '../../modules/dating/matches/match.entity.js';
import { EventDatingCodeRow } from '../../modules/dating/instant-match/event-dating-code.entity.js';
import { WALLET_ENTITIES } from '../../modules/commerce/wallet/wallet.entity.js';
import { ADS_ENTITIES } from '../../modules/ads/entities/ads.entities.js';
import { SERVICES_ENTITIES } from '../../modules/services/entities/services.entities.js';
import { RESTAURANT_SUITE_ENTITIES } from '../../modules/restaurant/entities/restaurant.entities.js';
import { GIFT_ENTITIES } from '../../modules/commerce/gifts/gift.entity.js';
import { SETTLEMENT_ENTITIES } from '../../modules/commerce/settlements/settlement.entity.js';
import { DATING_CONSUMABLE_ENTITIES } from '../../modules/dating/consumables/dating-consumables.entity.js';
import { DATE_SHARE_ENTITIES } from '../../modules/dating/share-date/date-share.entity.js';
import { DeviceTokenRow } from '../../modules/notification/devices/device-token.entity.js';
import { InboxItemRow } from '../../modules/notification/entities/inbox-item.entity.js';
import { NotificationPreferenceRow } from '../../modules/notification/entities/notification-preference.entity.js';
import { NotificationTemplate } from '../../modules/notification/entities/notification-template.entity.js';
import { SuppressionEntry } from '../../modules/notification/entities/suppression-entry.entity.js';
import { ProfileFieldValueRow } from '../../modules/profile/entities/profile-field-value.entity.js';
import { ProfileFieldRow } from '../../modules/profile/entities/profile-field.entity.js';
import { Profile } from '../../modules/profile/entities/profile.entity.js';
import { UserBadgeRow } from '../../modules/profile/entities/user-badge.entity.js';
import { AttributeGroupRow } from '../../modules/taxonomy/entities/attribute-group.entity.js';
import { AttributeOptionRow } from '../../modules/taxonomy/entities/attribute-option.entity.js';
import { AttributeRow } from '../../modules/taxonomy/entities/attribute.entity.js';
import { CatalogItemRow } from '../../modules/taxonomy/entities/catalog-item.entity.js';
import { CategoryAttributeGroupRow } from '../../modules/taxonomy/entities/category-attribute-group.entity.js';
import { CategoryFeatureEligibilityRow } from '../../modules/taxonomy/entities/category-feature-eligibility.entity.js';
import { VenueTypeRow } from '../../modules/taxonomy/venue-types/venue-type.entity.js';
import { BusinessVenueTypeRow } from '../../modules/business/venue/business-venue-type.entity.js';
import { VenueSpaceRow, VenueUnitRow } from '../../modules/business/venue/venue-unit.entity.js';
import { EventOccasionRow } from '../../modules/event/occasion/event-occasion.entity.js';
import { EventVisibilityRow } from '../../modules/event/visibility/event-visibility.entity.js';
import { EventVenueSetupRow } from '../../modules/event/venue-setup/event-venue-setup.entity.js';
import { CategoryRow } from '../../modules/taxonomy/entities/category.entity.js';
import { TopicAssignmentRow } from '../../modules/taxonomy/entities/topic-assignment.entity.js';
import { TopicRow } from '../../modules/taxonomy/entities/topic.entity.js';

export const ENTITIES = [
  ConfigSetting,
  AdminAudit,
  Role,
  Permission,
  RolePermission,
  UserRole,
  EligibilityRuleRow,
  FeatureFlag,
  Plan,
  PlanEntitlementRow,
  // TASK-092c · the price book.
  PlanPriceRow,
  PriceTestRow,
  UserSubscriptionRow,
  QuotaRowEntity,
  LocationRow,
  GeoFeatureRuleRow,
  ServiceAreaRow,
  NotificationTemplate,
  NotificationPreferenceRow,
  SuppressionEntry,
  InboxItemRow,
  DeviceTokenRow,
  User,
  UserCredential,
  UserDevice,
  UserSession,
  RefreshToken,
  UserToken,
  UserIdentity,
  UserTotp,
  UserPasskey,
  UserRecoveryCode,
  DataRequest,
  Profile,
  ProfileFieldRow,
  ProfileFieldValueRow,
  UserBadgeRow,
  // P65 · `DATE-2`.
  DatingPreferencesRow,
  // P66 · `DATE-1`.
  DatingSwipeRow,
  // P67 · `DATE-4`.
  MatchRow,
  EventDatingCodeRow,
  // P68 · `PAY-2`, `DATE-5`, `DATE-3`.
  ...WALLET_ENTITIES,
  // P76 · `HOME-5`.
  ...GIFT_ENTITIES,
  // P77 · `CS-8`, `PAY-3`.
  ...SETTLEMENT_ENTITIES,
  // P79 · `ADS-1`, `ADS-2`.
  ...ADS_ENTITIES,
  // P80 · `SVC-1`.
  ...SERVICES_ENTITIES,
  // P81 · `RST-1`.
  ...RESTAURANT_SUITE_ENTITIES,
  ...DATING_CONSUMABLE_ENTITIES,
  // P69 · Share Date's links and their trusted contacts.
  ...DATE_SHARE_ENTITIES,
  // P71 · `DATE-7`. Snooze and Incognito.
  DatingVisibilityRow,
  CategoryRow,
  TopicRow,
  TopicAssignmentRow,
  AttributeGroupRow,
  AttributeRow,
  AttributeOptionRow,
  CategoryAttributeGroupRow,
  CategoryFeatureEligibilityRow,
  VenueTypeRow,
  BusinessVenueTypeRow,
  VenueSpaceRow,
  VenueUnitRow,
  EventVenueSetupRow,
  EventOccasionRow,
  EventVisibilityRow,
  CatalogItemRow,
  MediaRow,
  MediaReportRow,
  CollectionRow,
  CollectionItemRow,
  CollectionCollaboratorRow,
  CollectionFollowRow,
  CollectionReportRow,
  CollectionEditorialSlotRow,
  ReviewRow,
  ReviewReplyRow,
  ReviewVoteRow,
  ReviewFeedbackRow,
  ReviewReportRow,
  ReviewAggregateRow,
  ReviewOfTheDayRow,
  BusinessRow,
  BusinessCategoryRow,
  BusinessAttributeValueRow,
  BusinessSpecialHoursRow,
  BusinessClosureRow,
  BusinessSubmissionRow,
  BusinessReportRow,
  HolidayTemplateRow,
  HolidayTemplateDateRow,
  VerificationRow,
  ProductRow,
  ProductStatsRow,
  ProductStatsDailyRow,
  // TASK-181 · q1292: a like is a row.
  ProductLikeRow,
  // P82 · `PAGE-1`: business posts, the portfolio and sponsors.
  BusinessPostRow,
  BusinessDigestRow,
  PortfolioAlbumRow,
  PortfolioItemRow,
  SponsorRow,
  // P100a · `NET-1`: Pro Networks and the groups in them.
  NetworkRow,
  NetworkGroupRow,
  // P101a · `ADS-3`.
  OrganizationRow,
  OrganizationLocationRow,
  OrganizationLocationGroupRow,
  OrganizationLocationGroupMemberRow,
  OrganizationImportRecordRow,
  EventDraftRow,
  EventRow,
  EventThemeRow,
  EventParticipantRow,
  EventHostRow,
  // TASK-171 · `EVT-14`.
  EventCohostRow,
  // TASK-172 · `EVT-15`.
  InvitationStyleTemplateRow,
  EventInvitationStyleRow,
  EventTypeRuleRow,
  // P87b · `EVT-10`: the reusable blueprint and its versions.
  EventTemplateRow,
  EventTemplateVersionRow,
  EventTemplateApplicationRow,
  EventSeriesRow,
  SavedEventRow,
  CalendarFeedTokenRow,
  IntegrationConnectionRow,
  CalendarSyncItemRow,
  VenueBookingPaymentRow,
  VenuePaymentProfileRow,
  VenueBookingRow,
  VenueThemeNoticeRow,
  CostShareSchemeRow,
  EventCostShareRow,
  EventStateTransitionRow,
  ProposalRoundRow,
  // TASK-211 · `RPS-5`: the loser's "will you pay?" questions.
  RpsPaymentConfirmationRow,
  // P48 · `RSVP-1`.
  RsvpSettingsRow,
  RsvpRow,
  // TASK-173 · `RSVP-6`–`RSVP-9`: a Meetup's RSVP guests.
  MeetupGuestRow,
  // P86a · `RSVP-2`, `RSVP-3`: the queue and the attendance log.
  WaitlistEntryRow,
  CheckInRow,
  // P86b · `RSVP-4`: tiers, promo codes, orders and the organizer payout.
  TicketTierRow,
  TicketPromoRow,
  TicketOrderRow,
  TicketOrderLineRow,
  TicketOrderTransitionRow,
  TicketPayoutRow,
  // P103a · `RSVP-5`: membership dues.
  ...DUES_ENTITIES,
  // P103b · `RSVP-5`: fundraising campaigns, donations and pledges.
  ...FUNDRAISING_ENTITIES,
  // P58 · `RPS-3`, `RPS-5`, `RPS-6`.
  RpsGameRow,
  RpsCycleRow,
  // P64 · `RPS-7`: the derived standings, boards and the cheat feed.
  RpsPlayerStatsRow,
  RpsLeaderboardRow,
  RpsLeaderboardEntryRow,
  RpsCheatReportRow,
  GroupRow,
  GroupQuestionRow,
  GroupMemberRow,
  // P50.
  EventCommentRow,
  EventCommentLikeRow,
  EventCommentReportRow,
  EventChatRow,
  // TASK-132 · `HOME-9`.
  ProductCommentRow,
  ProductCommentLikeRow,
  // TASK-177 · `EVT-18`.
  CanvaConnectionRow,
  CanvaDesignRow,
  // TASK-176 · `EVT-17`.
  GreetingCardRow,
  GroupDiscussionRow,
  GroupDiscussionReplyRow,
  GroupDiscussionLikeRow,
  GroupDiscussionReplyLikeRow,
  GroupDiscussionFollowRow,
  GroupDiscussionReportRow,
  GroupStatisticsRow,
  OrganizerReputationRow,
  SearchFeaturedSlotRow,
  SearchQueryStatRow,
  SearchRelatedQueryRow,
  // P24 · `SOC-1`, `INB-1`.
  FriendshipRow,
  FollowRow,
  UserBlockRow,
  UserReportRow,
  ConversationRow,
  ConversationParticipantRow,
  // P25 · `TS-1`, `TS-2`.
  CaseRow,
  ReportRow,
  UserRestrictionRow,
  // P70 · `VER-1`, `GEO-3`: person verification attempts and location spoof findings.
  ...TRUST_VERIFICATION_ENTITIES,
  // P85b · `TS-3`: what a detector found, the model that found it, and the verdict.
  ...TRUST_DETECTION_ENTITIES,
  // P70 · `GEO-3`: the Travel Mode catalogue (geo) and a dater's destination (profile).
  TravelCityRow,
  ProfileTravelRow,
  // P87d · `PROF-6`: one single-use link recommending one profile.
  ProfileRecommendationRow,
  // P26 · `PAY-1`, `PLAN-3`, `MON-1`. `fee_schedule` belongs to
  // `modules/monetization`; the other eleven to `modules/commerce`.
  FeeScheduleRowEntity,
  TransactionRow,
  BillingProfileRow,
  PaymentMethodRow,
  BillingSubscriptionRow,
  StoreAccountRow,
  InvoiceRow,
  CouponRow,
  CouponRedemptionRow,
  PayoutAccountRow,
  PayoutRow,
  DisputeRow,
  WebhookEventRow,
  // P27 · `AI-1`.
  AiPromptRow,
  AiUsageDailyRow,
  // P83a · `QA-1`: business Q&A.
  BusinessQuestionRow,
  BusinessAnswerRow,
  BusinessAnswerVoteRow,
  BusinessQuestionFollowRow,
  // P88b · `SOC-4`: the Talk forum.
  ForumThreadRow,
  ForumReplyRow,
  // TASK-104a · `SOC-3`: voice and video calls.
  CallRow,
  CallQualityReportRow,
  CmsDocumentRow,
  CmsRevisionRow,
  LegalAcceptanceRow,
] as const;
