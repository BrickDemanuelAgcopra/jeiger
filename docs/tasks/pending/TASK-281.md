- [ ] TASK-281 · EVT-25, EVT-24 · **Availability calendar in the Game form** (owner, 2026-12-12: "The user/organizer of the game event should be shown the calendar that shows whether those dates are booked or open").
- **Scope:** `occasion-form.tsx` When section: month of day states, a chosen day's unit × time grid, a free cell fills date, time, duration and the units; the edit page's hold takes those units; falls back to the date and time inputs without the flag, an offer or a zone. Mobile follows in its own task.
- **Acceptance:** on prod with `venue_availability_calendar` on, a pickleball venue's game form shows taken cells for a held court and lets a free one be picked; CI run id green.
- **Status (2026-12-12):** built and on `main` (7ab27ca5, fixes 60025091); CI run 49000000679 green. Not on prod: v0.7.113 deploy run 49002466660 rolled back (GHCR refused the cluster's `ghcr-pull` token, 403). Remaining: the deploy, `venue_availability_calendar` on, and the prod walk. The chosen court is not carried to the hold yet (the hold takes the first free one).

Part: Part G
