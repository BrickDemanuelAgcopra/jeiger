- [ ] TASK-290 · EVT-25, BIZ-11 · **The phone's half of TASK-281/284–288** — the Game form's availability calendar, agreeing to court rules (a venue stating rules now refuses the phone's hold with `rules`), a promo code box and the booking reference on the phone. PRD §12 q1498.
- **Acceptance:** a Detox walk holds courts at a venue with rules and a code; CI green.

Part: Part G

**Built 2026-12-12 (open for the device walk):**

- Game screen (`app/events/occasion.tsx`) shows the court calendar when the draft names a venue and the sport maps to a venue type (`VenueCalendar`, `lib/venue-calendar.ts`, read through `venueAvailability` in `lib/api/discovery.ts`). It reads a week at a time, as far as the booking window. Each court shows its price, and blocked courts say why. Starts after midnight sit under "Next day". Tapping several courts at one start makes one pick. The pick sets the start, the length and the venue's zone on the new Meetup, and the court count follows it. The picked courts go to the edit screen as `?units=`.
- Hold section (`VenueHoldSection`): the picked courts start ticked. Court rules are listed, and Hold stays disabled until the "I agree" switch is on; `acceptRules` is then sent. The promo code box sends `promoCode`. A `rules` or `promo` refusal is shown beside its control, worded by `details.promoRefusal`. Once held, the section shows the booking reference and the code applied; the payment shows the discount and the reference.
- Unit tests: `test/task-290-venue-desk.test.tsx`. Every sentence the web also says is checked against `apps/web/messages/en.json`.
- Locally: mobile lint and typecheck clean. Jest runs on CI.
- **Still open:** the Detox walk on a device (hold courts at a venue with rules and a code).
