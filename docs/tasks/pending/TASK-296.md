- [ ] TASK-296 · BIZ-12 · **Services: duration, price type, Book (E).** PDD §8.15 E, PRD §12 q1500. A product type of `kind = service` (Barber & Salon Services, Spa, Auto Service) asks for `duration_minutes` (or a range) and a `price_type`: fixed, starts at, or a range up to `price_max_minor`. A service has no stock and uses the booking status words. The web and phone product pages show "45 min · from ₱250" and Book, linking to `/biz/:slug/book` when the business takes appointments.
- **Acceptance:** a haircut shows its duration and "from" price. A range price requires a maximum at or above the minimum. Book opens the business's appointments. CI is green.

Part: Part G
