- [ ] TASK-243j · RST-7 · **Golf routes: 9 and 18 holes, and the turn** — the tee sheet learns which nine a round starts on and when it reaches the turn, so an 18-hole round that started on hole 1 takes places at the back nine's tee times (about the configured front-nine time later), and a 9-hole round booked on the back nine is refused where those places are already taken. Builds on `venue_tee_sheets` / `venue_tee_places` and `teeBookingFit` (TASK-243c); a course with one nine, or no turn time set, behaves exactly as today.
- **Acceptance:** an 18-hole booking at 08:00 with a 2h10 turn makes the 10:10 back-nine tee time show those places taken, and a back-nine 9-hole booking that would overfill it is refused; existing courses unchanged; CI run id green.

Part: Part G
