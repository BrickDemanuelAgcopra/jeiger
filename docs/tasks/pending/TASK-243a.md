- [ ] TASK-243a · TAX-5, RST-6 · **Golf course and Bowling center venue types** (owner research, 2026-11-24, PRD §12 q1350, ADR-181).
- **Scope:** categories `sports-recreation/golf-courses` and `/bowling-alleys`; `VENUE_TYPE_SEED_GOLF_BOWLING` (contracts) with the research's facility fields (holes, carts, caddies, rentals, dress code; lanes, bumpers, shoes, party room, food) and event fields (players, holes, cart, tee times; bowlers, lanes needed, shoes, party); migration inserting both types against those categories.
- **Acceptance:** with `venue_types` on in prod, a business under Bowling Alleys can tick "Bowling center" and a golf course "Golf course"; CI run id green.

Part: Part G
