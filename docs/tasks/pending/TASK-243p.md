- [ ] TASK-243p · RST-6, RST-7, MON-3 · **Dynamic venue pricing** — a venue prices an offer by day and time (peak and off-peak, twilight golf) instead of one `unit_price_minor`; the hold, the request, the facility payment and the calendar read one pure contracts price rule, so the price shown is the price charged, and the price is copied onto the booking when it is held. Demand-based pricing is not assumed: ask the owner whether "dynamic" means time-of-day rates, demand, or both before starting. Separate from the plan price books (ADR-123).
- **Acceptance:** a lane priced at a higher Friday-evening rate charges that rate for a Friday 19:00 hold and the weekday rate otherwise, and an offer with no rates charges its single price as today; CI run id green.

Part: Part G
