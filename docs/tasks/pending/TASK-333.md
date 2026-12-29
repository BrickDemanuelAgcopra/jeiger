- [ ] TASK-333 · INB-2 · AI-1 · **Phase 4: AI-drafted replies** for messages and reviews, shown to a person and sent only on their approval; prompts in the AI module's registry; flag off. After TASK-332.
- **Acceptance:**
  - No draft is sent without an approval, and the global AI kill switch stops drafting.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built and pushed, not closed.

- Built: a draft route for a customer thread and one for a review, the "Draft a reply with AI" button on
  both reply forms of the dashboard, three config keys.
- Closed until an administrator writes the prompts `inbox.reply_draft` and `review.reply_draft` (none is
  seeded). There is no separate flag: the missing prompt is the off state, and the AI kill switch refuses
  the call.
- Not built: drafts on the phone.
- Not yet checked: a signed-in browser walk on the deployed site, and a real model's answer.
- Built (2026-12-29): drafts on the phone, not yet released or run. "Draft a reply with AI" on the phone's
  review replies and business thread screens (`ReplyDraft`, `lib/api/business-drafts.ts`) calls the same two
  routes with the member's session, on a press only, and puts the draft in the reply box; Send and Post reply
  are unchanged. Typed words are kept and the draft goes below them (`replyBoxWithDraft` in contracts); the
  dashboard still replaces the box, which is left for a decision. `replyDraftTextOf` in contracts now reads
  the answer for both clients. No new route or wire field. Local: contracts build, typecheck and lint, mobile
  and business typecheck and lint clean; Jest (`task-333-drafts.test.tsx`) and the contracts cases are
  written and have not run (tests run on CI). Not checked on a device.

**Released (2026-12-29):** v0.7.140 (commit 60d6ac0d; full CI run 52462309921 green; deploy run 52465495227, smoke 29 of 29). On production `POST /businesses/<id>/inbox/<id>/reply-draft` and `POST /reviews/<id>/reply-draft` answer 401 signed out, and an unknown route 404.

- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
