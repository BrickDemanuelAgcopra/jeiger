#!/usr/bin/env bash
# shellcheck disable=SC2034 # the lists are read by phase_flags_main (phase-flags.sh)
# Phase 4's flags, turned on progressively — one wave at a time, each flag
# 10% -> 100% -> enabled, with the smoke gate between steps.
#
#   infra/release/phase4-flags.sh --environment staging --wave a --to 10
#   infra/release/phase4-flags.sh --environment staging --wave a --to 100
#   infra/release/phase4-flags.sh --environment staging --wave a --enable
#   infra/release/phase4-flags.sh --environment staging --wave b --enable --smoke-tag v0.4.0
#   infra/release/phase4-flags.sh --environment staging --show
#   infra/release/phase4-flags.sh --environment staging --wave b --off
#
# P96 · TASK-096. The implementation plan's "Phase 4 flags enabled
# progressively". PDD §19 names no Phase-4 flag at all — its step 4 is about
# `fee_schedule` (`fee-stream.sh`) — so the waves below are an operational
# choice, recorded as PRD §12 q864 rather than presented as a requirement.
#
# ## Why a wrapper and not a new rollout
#
# `flag-rollout.sh` already does the part that is hard: it writes, reads back,
# computes the share the shipped `rolloutBucket` puts in, and asks the live API
# whether one real user's bucket agrees. This script only decides ORDER — which
# flags move together, and that a wave does not move until the gate passed —
# and it calls that script once per flag so each step keeps its own evidence.
#
# ## The waves
#
#   a  things that move no money: page upgrades, posts, portfolio, sponsors,
#      business Q&A, Talk, QR check-in, the waitlist, organizer broadcasts.
#   b  things that move money: gifts, tickets, Request a Quote, the
#      Restaurant Suite and its survey, advertising, Event Boost, the ad-free
#      upsell, support requests (their priority tier is a plan perk).
#
# A wave B flag is on only as far as Stripe is: with no key a purchase is
# recorded and closed unpaid (the P87a refusal chain), which is safe.
#
# ## Held, on purpose (q864)
#
#   · the model-backed flags — no model vendor is configured in staging and
#     every deciding threshold ships `null`, so turning them on proves only
#     that a disabled path says `available: false`;
#   · `marketing_campaigns` and `outbound_webhooks` — both send to somebody
#     outside the platform, which is a decision for a person, not a script;
#   · `virtual_goods` — the legal sign-off (docs/legal/VIRTUAL-GOODS-SIGNOFF.md).
#     This script FAILS if it finds it on, as both pilot scripts do.
#
# `test/infra/phase-flags.test.ts` holds WAVE_A, WAVE_B, HELD and EARLIER to
# the flag catalogue: every catalogued flag is in exactly one of them, so a flag
# added later cannot be silently absent from a phase's decision.
#
# ## Re-run after every release
#
# The staging seed hook resets `gift_this` to disabled with the other two
# phase-one flags (PDD §19 step 1, q457). So `--wave b --enable` is a
# post-release step, like `pilot-date-events.sh`.
#
# ## Credentials
#
#   SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   writes the flags
#   SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD     flag-rollout.sh's bucket probe; smoke

source "$(dirname "${BASH_SOURCE[0]}")/phase-flags.sh"

readonly WAVE_A=(
  page_upgrades business_posts portfolio sponsors business_qa
  talk_forum qr_checkin event_waitlist organizer_broadcasts
)
readonly WAVE_B=(
  gift_this event_ticketing services restaurant guest_survey
  ads event_boost ads_free_upsell support_requests
)
readonly HELD=(
  ai_business_qa ai_event_planner ai_gift_suggestions ai_business_digest
  ai_lead_summaries rps_trash_talk media_ai_moderation trust_detectors
  marketing_campaigns outbound_webhooks virtual_goods consumables
  meetup_organizer_payee
)
# Decided by an earlier phase's step or pilot, or owned by a later phase's task
# (Phase 5's are phase5-flags.sh's, PRD §12 q1204).
# Listed so the catalogue test can tell "decided elsewhere" from "forgotten".
readonly EARLIER=(
  date_events rps_challenge masonry_home_v2 ai_assistant menu_vision
  friends_enabled hybrid_events network_events event_templates community_events
  elite_events event_reviews member_dues opening_moves ai_photo_feedback
  travel_mode liked_you discover suggest_a_date share_date photo_verification
  id_verification photo_verification_required chat_gifs voice_notes
  question_game review_before_send snooze_mode bee_pilot calls fundraising
  instant_match profile_recommendations ai_receptionist pro_networks
  registration_form_builder broadcast_segments enterprise_organizations
  enterprise_lead_routing enterprise_data_feeds enterprise_ads ads_offline_attribution
  ads_audiences ads_creative_engine certified_partners affiliates data_licensing
  ads_syndication email_ads white_label sdk_licensing product_comments
  event_invitee_picker event_link_previews gift_payable_shops canva meetup_cohosts
  business_plan_holder organizer_plan_holder
  invitation_style
  meetup_rsvp
  meetup_guest_import meetup_reminders meetup_blasts event_share_qr
  meetup_guest_media
  meetup_tickets
  mobile_business
  greeting_cards
  venue_types venue_units venue_shared_space
  venue_instant_book
  venue_facility_payment
  venue_tiers venue_location_only
  venue_tee_sheets
  venue_extras
  venue_quotes
  venue_rain_checks
  venue_leagues
  venue_session_extensions
  venue_dynamic_pricing
  venue_waitlist
  venue_external_booking
  venue_availability_calendar
  venue_manual_payment
  venue_promo_codes
  reviews_verified_booking
  reviews_sport_criteria
  dashboard_category_sections
  tournaments tournaments_pickleball tournaments_tennis tournaments_table_tennis
  tournaments_volleyball tournaments_basketball tournaments_golf tournaments_bowling
  tournaments_swiss tournaments_circuits tournaments_offline_scoring
  tournament_venue_holds tournaments_rotating tournaments_team_ties
  tournament_rating_exports tournament_ratings
)

readonly HELD_WHY='PRD §12 q864'

# The order, the read-back, the virtual_goods refusal and the smoke gate are
# `phase-flags.sh`'s, shared with phase5-flags.sh since P108.
phase_flags_main 4 "$@"
