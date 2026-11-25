- [ ] TASK-243o · RST-6 · **Session extensions** — an organizer (or the venue) extends a running or upcoming lane booking by a number of minutes only when the same lanes are free for the extra time, turnaround included; the exclusion constraint on `venue_cell_holds` stays the judge, and a priced court adds the extra time to what is owed (TASK-241d). No extension moves another booking.
- **Acceptance:** extending a 2-hour lane booking by 30 minutes succeeds when the next booking starts later than the new end plus turnaround, and is refused (`unit_taken`) when it does not; CI run id green.

Part: Part G
