- [ ] TASK-331 · RST-8 · **Phase 4: server sections and rotation.** A server picker on the floor set-up, servers on or off per shift, a rotation rule (last seated, current covers, total covers) and a next-up suggestion the host may override. After TASK-330.
- **Acceptance:**
  - Seating a party moves its server to the back; a server marked off is never suggested.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.
- **Decided while building:** the rotation is computed from today's seatings rather than stored, so nothing has to be kept in step with the floor; "on or off per shift" is on or off now (a server sent off stays off until brought back), because a shift has no roster to hang it on; the suggestion is a sentence, not a button that picks a table. A section's server can now be chosen (q877). **Not built:** a roster per shift, and a Playwright spec.

Part: Part K

**State (2026-12-29):** built; released in v0.7.139 (commit 4e062561; full CI run 52458430770 green; deploy run 52461867713, smoke 29 of 29). On production `GET /businesses/<id>/floor/rotation` and `/floor/servers` answer 401 signed out. A tie between two servers not yet sat was ordered by input order on the first push; run 52458051723's property test found it and 4e062561 fixed it. Not yet checked: a signed-in browser walk.
