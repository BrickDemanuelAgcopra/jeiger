- [x] TASK-241h · 2026-11-22 · RST-5, EVT-22, BIZ-10 · commits 51824a83 (with 8baaf377, 49d6bf7a, df8f57aa, 3bae8db0) · apps/mobile/app/events/[eventId]/edit.tsx, apps/mobile/src/components/events/VenueHoldSection.tsx, apps/mobile/src/lib/api/events.ts, apps/mobile/src/lib/venue-details.ts, apps/mobile/test/task-241h-venue-hold.test.tsx · verification:
  - Local: `pnpm lint` (0 warnings, `--deny-warnings`), `pnpm typecheck`, prettier on every touched file. Tests run on CI only (owner, 2026-10-25).
  - CI push run 45027964280 on df8f57aa: every job green (quality, unit, Playwright WebKit).
  - Mutation run 45028011392 (`mutation.yml`, `infra/quality/mutations/task-241.json`): 14 of 14 mutants killed (cell exclusion constraint, venue lock, lapsed-hold delete, prepaid settlement branch, publish guard, tier gate, location-only eligibility, verified-booking check, …).
  - Full run 45044145937 on fab931d4: every integration shard green, the venue-booking suite included (cell constraint → `unit_taken`, hold lapse, facility payment settle); the one red test there (`dockerfiles.test.ts` build-arg list) fixed in c4d750ad, push run 45058536926 green.
  - Released: v0.7.41 (deploy 45042597433, smoke green) and v0.7.42. Every flag ships off; prod acceptance waits on the owner turning the flag on.

  Original task:
  - [ ] TASK-241h · RST-5, EVT-22, BIZ-10 · **Mobile: courts, instant hold, pay the venue, location-only pick** in the Expo event form (ADR-180). **Acceptance:** Detox walk of hold → pay → Send on the emulator; CI run id green.

  Part: Part G
