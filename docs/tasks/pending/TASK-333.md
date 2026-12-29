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
