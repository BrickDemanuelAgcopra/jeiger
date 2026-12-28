#!/usr/bin/env bash
# shellcheck disable=SC2034 # the lists are read by phase_flags_main (phase-flags.sh)
# Phase 5's flags, turned on progressively — one wave at a time, each flag
# 10% -> 100% -> enabled, with the smoke gate between steps.
#
#   infra/release/phase5-flags.sh --environment staging --wave a --to 10 --smoke-tag v0.5.0
#   infra/release/phase5-flags.sh --environment staging --wave a --to 100 --smoke-tag v0.5.0
#   infra/release/phase5-flags.sh --environment staging --wave a --enable --smoke-tag v0.5.0
#   infra/release/phase5-flags.sh --environment staging --show
#   infra/release/phase5-flags.sh --environment staging --wave b --off
#
# P108 · TASK-108. The implementation plan's "flags on per legal/ops sign-off".
# No document names which Phase-5 flag goes on and none has been signed off, so
# the waves below are the owner's operational choice for the staging rehearsal,
# recorded as PRD §12 q1204 (the q864 shape) rather than presented as a
# requirement. Every Phase-5 flag seeds `disabled`, and no seed resets one.
#
# ## The waves
#
#   a  things that move no money: founding a Pro Network, the registration form
#      builder, saved segments, enterprise organizations and their lead routing.
#   b  things that move money: fundraising, membership dues, the Certified
#      Partner Program, affiliates, enterprise advertising and its offline
#      attribution, audiences and creative engine, white-label brands (the
#      operator's rev-share) and SDK licensing (licence bills).
#
# A wave B flag is on only as far as Stripe is: with no key a purchase is
# recorded and closed unpaid (the P87a refusal chain), which is safe.
#
# ## Held, on purpose (q1204)
#
#   · `virtual_goods` — the legal sign-off (docs/legal/VIRTUAL-GOODS-SIGNOFF.md),
#     still unsigned. The engine FAILS a run that finds it on.
#   · `ai_receptionist` — call recording periods and consent wording per region
#     are open (q895), and it is model- and telephony-backed.
#   · `data_licensing` — whether anonymised aggregates need consent is a legal
#     question still open per region (q1117).
#   · `calls` — no Jitsi deployment exists (q1062); on, a call has nowhere to go.
#   · `product_comments` — TASK-132, after this phase: public words under every
#     product, moderated by Trust & Safety; its go-live is the owner's call
#     through the prod operator (PRD §12 q1235), not a wave.
#   · `event_invitee_picker`, `event_link_previews` — TASK-170, after this
#     phase: their prod-enable is a DRAFT block the owner runs after the prod
#     operator's ack (PRD §12 q1266, q1267), not a wave.
#   · `gift_payable_shops` — TASK-193, after this phase: the owner turns it on
#     once no hand-installed phone build exists (PRD §12 q1302, q1304), not a
#     wave.
#   · `canva` — TASK-177, the same way (PRD EVT-18, §12 q1269, q1286); production waits for
#     Canva's review of the app, and staging needs the client id and CANVA_CLIENT_SECRET.
#   · `meetup_cohosts` — TASK-171, the same way (PRD EVT-14, §12 q1268, q1271);
#     it needs `event_invitee_picker` on too, whose picker is how co-hosts are asked.
#   · `business_plan_holder` — TASK-198b, the same way (ADR-176, PRD §12 q543,
#     q868): the prod operator's DRAFT block turns it on per environment, once
#     the release carrying it is live there.
#   · `organizer_plan_holder` — TASK-217, the same way (ADR-177): its own prod
#     DRAFT block, separate from `business_plan_holder`'s so each rolls back alone.
#   · `invitation_style` — TASK-172, the same way (PRD EVT-15, §12 q1272, q1273).
#   · `meetup_rsvp` — TASK-173, the same way (PRD RSVP-6–RSVP-9, EVT-20, §12 q1274–q1276).
#   · `meetup_guest_import`, `meetup_reminders`, `meetup_blasts`, `event_share_qr` — TASK-174,
#     the same way (PRD NOT-3, NOT-4, EVT-13, §12 q1277–q1282); the first three need `meetup_rsvp`.
#   · `meetup_guest_media` — TASK-175, the same way (PRD EVT-16, §12 q1283, q1284); needs `meetup_rsvp`.
#   · `greeting_cards` — TASK-176, the same way (PRD EVT-17, §12 q1285).
#   · `meetup_organizer_payee` — TASK-222, the same way (PRD CS-8, §12 q1341, q1342): it moves
#     guests' money to a person, so it is on only where Stripe Connect payouts are.
#   · `venue_types` — TASK-240, the same way (PRD TAX-5, BIZ-8, EVT-21, §12 q1347); and
#     TASK-241's venue flags (`venue_units`, `venue_shared_space`, … — PRD RST-5, EVT-22,
#     BIZ-9, BIZ-10, REV-4, §12 q1348): the owner turns each on, not a wave.
#   · `tournaments`, `tournaments_pickleball` — TASK-244b, and `tournaments_tennis`,
#     `tournaments_table_tennis` — TASK-245, and `tournaments_volleyball`,
#     `tournaments_basketball` — TASK-246, and `tournaments_golf`, `tournaments_bowling` —
#     TASK-247, and `tournaments_swiss`, `tournaments_circuits`,
#     `tournaments_offline_scoring` — TASK-248, and `tournament_venue_holds` — TASK-247b,
#     and `tournaments_rotating` — TASK-248a, and `tournaments_team_ties` — TASK-245b, and
#     `tournament_rating_exports`, `tournament_ratings` — TASK-248d, the same way
#     (PRD TRN-1, TRN-10, TRN-12, §12 q1355, q1361, q1413, q1440, q1450): each goes on in production
#     only after its tests pass.
#   · `menu_vision`, `bee_pilot` — model-backed: no model vendor is configured
#     in staging, so on proves only that a disabled path answers.
#   · `enterprise_data_feeds`, `ads_syndication`, `email_ads` — each sends to
#     somebody outside the platform (a partner's server, a third-party network,
#     members' inboxes), the reason q864 held `outbound_webhooks` and
#     `marketing_campaigns`: a decision for a person, not a script.
#
# `test/infra/phase5-flags.test.ts` holds WAVE_A, WAVE_B, HELD and EARLIER to
# the flag catalogue: every catalogued flag is in exactly one of them.

source "$(dirname "${BASH_SOURCE[0]}")/phase-flags.sh"

readonly WAVE_A=(
  pro_networks registration_form_builder broadcast_segments
  enterprise_organizations enterprise_lead_routing
)
readonly WAVE_B=(
  fundraising member_dues certified_partners affiliates enterprise_ads
  ads_offline_attribution ads_audiences ads_creative_engine white_label
  sdk_licensing
)
readonly HELD=(
  virtual_goods ai_receptionist data_licensing calls menu_vision bee_pilot
  enterprise_data_feeds ads_syndication email_ads product_comments
  event_invitee_picker event_link_previews gift_payable_shops canva meetup_cohosts
  consumables business_plan_holder organizer_plan_holder
  invitation_style
  meetup_rsvp
  meetup_guest_import meetup_reminders meetup_blasts event_share_qr
  meetup_guest_media
  meetup_tickets
  mobile_business
  greeting_cards
  meetup_organizer_payee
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
# Decided by an earlier phase's step, pilot or flag script (phase4-flags.sh,
# pilot-date-events.sh, PDD §19 step 1). Listed so the catalogue test can tell
# "decided elsewhere" from "forgotten".
readonly EARLIER=(
  date_events rps_challenge gift_this masonry_home_v2 ai_assistant
  friends_enabled qr_checkin event_waitlist hybrid_events network_events
  event_templates community_events elite_events event_reviews opening_moves
  ai_photo_feedback travel_mode liked_you discover suggest_a_date share_date
  photo_verification id_verification photo_verification_required chat_gifs
  voice_notes question_game review_before_send media_ai_moderation
  trust_detectors snooze_mode talk_forum ads event_boost services restaurant
  guest_survey page_upgrades business_posts portfolio sponsors business_qa
  ai_business_qa ai_event_planner ai_gift_suggestions ai_business_digest
  ai_lead_summaries rps_trash_talk event_ticketing instant_match
  profile_recommendations organizer_broadcasts marketing_campaigns
  outbound_webhooks ads_free_upsell support_requests
)

readonly HELD_WHY='PRD §12 q1204'

phase_flags_main 5 "$@"
