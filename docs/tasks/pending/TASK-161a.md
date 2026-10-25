- [ ] TASK-161a · CFG-1 (TASK-161's follow-up) · **Business/web Server Actions that `revalidatePath` (or `refresh()`) the page they are on, on pages with a form per row — TASK-161's cause, unmeasured, not fixed there.** Acceptance per page: click → success ≤ 0.5 s in-page at 4× CPU, or measured already under it; the fix is TASK-161's rule (`.claude/rules/web-consoles.md`: answer with the row, or draw the forms on request).
  - business `reservations/*` (floor, floor-plans, shifts, texts, waitlist, to-go, kiosks, links) — a form per table/shift/party row.
  - business `menus/*` (`[menuId]`, ordering, vision) — a form per item and section.
  - business `hours/page.tsx` — a form per day and exception.
  - web `components/notifications/preference-grid.tsx` — a form per event × channel cell.
  - web `components/events/ticket-catalogue.tsx` — a form per ticket type.
  - web `components/profile/privacy-form.tsx` — a form per privacy field.
  - Also (prod operator, #139 review): a clear's `rowsAfter` compares `row.scope` to the parsed token as a string. Normalise the scope on both sides, or take the API's own scope from the clear.

Part: Part G
