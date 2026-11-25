- [ ] TASK-243n · RST-6 · **Bowling waitlist** — when no lanes are free for the asked slot, the organizer may join a waitlist for that slot; a lane that frees (a cancellation, an expired hold) is offered to the head of the line for a short claim window, the "line of people" pattern the restaurant waitlist uses (`modules/restaurant/waitlist`, P77: one lock, a pure order, the head told once). Behind its own flag.
- **Acceptance:** two organizers wait for a full 19:00 slot, a cancellation offers the lane to the first, an unclaimed offer passes to the second, and nobody is offered a lane that is still held; CI run id green.

Part: Part G
