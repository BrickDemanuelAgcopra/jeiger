- [ ] TASK-321b · SVC-2 · **Phase 2: the suggested businesses on the phone.** The phone's send panel offers the one business the request started from; it draws the matches of `GET /me/service-projects/:id/matches` as unticked boxes beside it, as the web does since TASK-321. Needs an app build. After TASK-321.
- **Acceptance:**
  - A project sent from the phone can reach several suggested businesses in one send, up to the cap.
  - Lint and typecheck clean locally; tests on CI; checked on a phone.

Part: Part K

**State (2026-12-29):** built and pushed (commit 8184909e), not closed.

- Built: the request screen reads `GET /me/service-projects/:id/matches` whenever the project can be sent
  and draws each suggested business as an unticked box under the listing the request started from, with
  how far it is, how it answers, and "Sponsored" where it paid to be first. One send carries every box
  that is ticked; a refused suggestion is named under "Not sent to".
- Decided while building: the phone does not count against the cap itself. `services.lead_rules` is the
  API's to apply, and a business over it comes back refused with `over_limit`, as on the web.
- Not yet checked: on a phone. It reaches people with the next app build, which is the owner's to make.
- Evidence for the phone screens: commits 8184909e and 77d4db10; full CI run 52562375399 green on 77d4db10 (50 jobs; the phone's Jest suite is "Unit tests (native)"). Run 52550969324 on 8184909e was red on one test only, the solid-fill list, which 77d4db10 corrected.
