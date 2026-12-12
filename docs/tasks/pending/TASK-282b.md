- [ ] TASK-282b · EVT-26 · **Delete QR payment receipts after the retention window** — a sweep deletes each manual payment's receipt photo (`venue_payment` media) `venue.manual_receipt_retention_days` (90) after the slot ends and clears `proof_media_id`, through a narrow media removal port on the content module (no such port exists yet); receipts also leave with an account's erasure. PRD §12 q1494, PDD §8.5d.
- **Acceptance:** a receipt older than the window is gone from storage and the payment row keeps its reference and amount; a younger one stays. CI run id green.

Part: Part G
