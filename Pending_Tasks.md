# JEIGER — Pending Tasks

Seeded by **P01 · TASK-001** from `docs/IMPLEMENTATION_PLAN.md`. One line per prompt in the 110-prompt series; ordering is the dependency order fixed in §0.2, not PRD chapter order.

**The open tasks are the files in `docs/tasks/pending/`, one per task (`TASK-###.md`, suffix letters kept);
this file is their index and does not list them** (TASK-169b, prod operator 2026-10-25). Until then every open
task was a line here, every pull request added or ticked one, and any two open PRs conflicted on this file — each
conflict a main merge, a `+/-` cmp and a fresh verdict. A file per task cannot conflict with another task's.
`apps/api/test/quality/claude-md.test.ts` holds the layout.

- **Open a task:** write `docs/tasks/pending/TASK-###.md`. Line 1 is the entry,
  `- [ ] TASK-### · PRD IDs · scope · acceptance`; indented lines under it belong to it; then a blank line and
  `Part: <key>`, where the key is a heading below up to the em dash after its name (`★ FIRST PRIORITY`, `Part G`, …). A PR edits
  this file only to add a Part heading.
- **Close a task:** `git mv docs/tasks/pending/TASK-###.md docs/tasks/completed/`, tick the line and record the
  evidence under it (`docs/tasks/completed/README.md`). When `completed/` already holds that ID (progress recorded
  earlier), append the ticked entry there and delete the pending file.
- **Split a task:** one new file per part, `TASK-###a`, `TASK-###b` … — finish them in order, never skip a bullet.
- Rules (§0.4): one prompt per session, `/clear` between them; do not start a task until the previous one is
  recorded in `docs/tasks/completed/TASK-###.md` with evidence. PRD IDs come from the plan's Appendix A coverage
  map; where a task carries no PRD requirement of its own (repo, infra, CI, release gates), its doc references
  stand in their place, and `—` means neither.
- The ticked plan lines this file held until TASK-169b are `docs/tasks/closed-plan-lines.md`, byte for byte.
  `ls docs/tasks/pending` lists what is open; `grep -l '^Part: Part G$' docs/tasks/pending/*.md` one Part.

## ★ FIRST PRIORITY — consumer UI matches the Claude Design (owner, 2026-10-17)

The owner's direction: the UI sells the product, so this block comes before every infra task below
(TASK-108*, 113, 114, 115, 116). Infra work resumes only for a prod incident or a prod-operator blocker.
Investigation 2026-10-17: jeiger.com and staging both serve the "product feed is not switched on yet"
fallback, because all 80 flags are off on both. `masonry_home_v2` was rolled to 100% at TASK-041b, but
`FlagsStagingSeedContributor` resets it to `rollout 0` in every staging release's `jeiger-seed` job.
Prod has 0 products and staging has only text-only fixture products. The design's `AppHeader` (glass bar,
search, Date Mode, notifications, theme toggle) is built in `packages/ui` and, since TASK-117c (2026-10-19),
is what `(consumer)/layout.tsx` draws; `EventCard`, `CounterProposalPanel` and `Avatar` have no web caller.

## Part A — Phase 0/1: Foundation & Core Platform

## Part B — Deployment Track 1: Kubernetes on Contabo, Helm, CD, Observability, first Staging

## Part C — Phase 2: Groups, Unified Event Engine & Cost Sharing

## Part D — Phase 3: RPS Game & Dating

## Part E — Phase 4: Business Suites & Monetization

## Part F — Phase 5: Scale

## Part G — Production Hardening, DR, Store Release, Operations

## Part H — Meetup Event end to end, and Partiful parity (owner, 2026-10-24; local window 2)

The owner's directive, through the prod operator: "Create Meetup Event must work end to end, from the card's
kebab to a creator filling in every detail, with working forms, a Partiful-style theme and co-hosts, plus the
Partiful feature list." One PR per task, in this order; each cites its PRD IDs and carries unit + integration +
one Playwright spec and `docs/tasks/completed/TASK-17x.md`. Every capability ships behind a flag that is off.
Decisions and working defaults: PRD §12 q1260–q1270; design: PDD §8.13.

## Part I — Gift this live, end to end (owner, 2026-10-25; local window 3)

## Part J — Tournaments for premium organizers (owner, 2026-11-25)

The owner asked for tournaments for pickleball, tennis, table tennis, volleyball, basketball, golf and bowling,
available only to organizers on a paid plan, with free or paid entry and every rule controlled from the Super
Admin. Research: `docs/research/tournaments/report.md`. Decisions and working defaults: PRD
§12 q1352–q1361; requirements `TRN-1`–`TRN-12`; design PDD §8.14, ADR-182. Pickleball first; each sport behind
its own flag, off until its engine tests pass.

## Part K — Yelp revenue parity: ads, business subscriptions, transactions (owner, 2026-12-28)

The owner asked whether Yelp's revenue products are fully implemented and to build what is missing, Super Admin
control included. Audits and research found the groundwork built and switched off and none of the three lines
complete. Decisions: PRD §12 q1513–q1520; requirements `ADS-4`, `ADS-5`, `SVC-2`, `PAGE-2`, `PLAN-4`, `RST-8`,
`INB-2`, `PAY-4`, `MON-6`; design PDD §8.17. Six phases in order, one tagged release per task, every capability
behind a flag that is off.
