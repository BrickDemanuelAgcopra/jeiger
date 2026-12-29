- [ ] TASK-332 · INB-2 · **Phase 4: inbox automation.** Saved replies, an instant first reply, an away message and follow-up sequences that stop on a reply, a booking or an opt-out; inbox, email and push, and SMS only through a registered sender inside quiet hours. After TASK-331. PRD §12 q1520.
- **Acceptance:**
  - A follow-up is not sent after the customer replies or opts out.
  - No SMS leaves outside quiet hours or without a registered sender.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built and pushed, not closed.

- Built: saved replies, instant reply, away message, follow-up sequence; the API routes, the listener, the
  sweep, the dashboard page at `/b/<id>/inbox/automation` and the saved-reply picker in the thread composer.
- Closed until `inbox.automation_rules` is set by the owner (no default).
- Not built: an email or push copy of an automatic line (it is written into the thread only); SMS (no
  registered sender, q1340); stopping a follow-up when the customer books.
- Not yet checked: a signed-in browser walk on the deployed site.

**Decided while building:**

- An automatic line is a system message that starts with "Automatic reply:", "Automatic away message:" or
  "Automatic follow-up:", so a customer can tell nobody typed it.
- A follow-up is judged again at the moment it is due, and is marked sent before the line is written. A
  failed write loses one line; it never sends two.
- The routes are `/inbox-automation` and `/saved-replies`, not under `/inbox/`, where
  `GET /inbox/:conversationId` would answer them.

**Released (2026-12-29):** v0.7.140 (commit 60d6ac0d; full CI run 52462309921 green; deploy run 52465495227, smoke 29 of 29). On production `GET /businesses/<id>/inbox-automation` and `/saved-replies` answer 401 signed out, and an unknown route 404.
