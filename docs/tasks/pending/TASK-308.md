- [ ] TASK-308 · BIZ-13 · **The business dashboard on a phone** (owner, 2026-12-27; PRD §12 q1511). `apps/business` shell, panels, tables and forms; one icon in `packages/ui`. Presentation only: no API or permission change.
- **Acceptance:**
  - Below 768 px the listing, group, network and organization consoles each open their own sidebar's sections from a menu button in the sticky header.
  - No listing or account screen sticks out of a 360 px window (`apps/business/e2e/a11y.spec.ts`, every section); a wide table scrolls in its own box.
  - Weekly hours, venue availability, the product list and the bookings week are read and edited without scrolling sideways.
  - Buttons are at least 44 px high and fields use 16 px text below 768 px.
  - Lint, typecheck and format clean locally; tests on CI; seen on business.jeiger.com at phone width.

Part: Part H
