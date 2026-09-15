# ADR-061 — The invitation UI: a link page that reads without spending, answers that land on token-less pages, one form for link and app, and a response console whose only new write is re-send

- **Status:** Accepted
- **Date:** 2026-09-15
- **Task:** P53 · TASK-053
- **Refs:** PRD `CS-4`, `CS-5`, `CS-6` · feature map §12 · PDD §8.2, §8.4, §15, §21 · ADR-054 (invitations),
  ADR-055 (renegotiation loop), ADR-060 (event UI) · PRD §12 questions 242, 243, 247, 257, 312–316

## Context

P46 and P47 built the invitation and renegotiation API — `GET/POST /i/:eventId` by link,
`GET/POST /events/:eventId/invitation` in-app, `POST …/proposals/:roundId/approve|reject` and
`GET …/responses` — and P52 left `/i/:eventId` as a placeholder that deliberately did not read its token. P53 builds
the pages. Four facts decide their shape:

1. **The link is a bearer credential in a URL.** 256 bits, single-use, stored as a hash, and PDD §8.4 fixes its
   shape (`/i/{eventId}?t={token}`).
2. **Reading is not redeeming.** The API's GET only looks; the answer spends the link (ADR-054 §3).
3. **The server describes the form.** `InvitationForm` says which actions are open and which counter fields the
   scheme takes; `formFor` stops offering Counter-propose when the rounds are used.
4. **Every write needs an `Idempotency-Key`**, and every successful write changes what the page it came from renders.

The console's prompt also names a **re-send**, which q242 had left open with no route.

## Decision

### 1. The link page reads without the session, and a participant with a session is sent in-app

`/i/:eventId` reads `GET /i/:eventId?t=` with no access token — the link is the identity, and a signed-in visitor
following a forwarded link is not the participant. Before that, if the session's own account is on the event
(`GET /events/:id/invitation` answers), the page redirects to `/events/:id/invitation` and the link stays unspent:
PDD §8.4's "token is bypassed via session". A token that is not the right shape is "not found" without a round
trip. Refusals render as sentences, not `notFound()`: not found, already answered (with a sign-in link to the
in-app view, q243), expired (with when). The page is `noindex` and `referrer: no-referrer`, so no product image and
no outbound link carries the URL in a `Referer`.

### 2. The token travels in the form body, and success lands on a page without it

`answerInvitationByLink` is CSRF- and origin-checked but asks for no session; it posts the token and participant
id in the body with the key minted at render, and `redirect()`s to `/i/:eventId/answered?answer=&state=` — a
page that reads nothing and validates both values against their closed lists, so it is safe to reload or share.
The in-app action redirects to `/events/:id/invitation?answered=`, which stays readable after answering and shows
the event's state with a form that offers nothing.

### 3. One form for link and app, drawn from `InvitationForm`

`AnswerForm` takes `mode: 'link' | 'app'`, which only picks the action and the hidden binding. Approve and Reject
are real submit buttons carrying `action`; Counter-propose opens a fieldset with the controls the server names — a
share select of `costshare.pct_steps` (absent under the RPS Challenge), a date and start time in **the event's
zone**, and a venue from the public venue search with P44's hint. Any combination, at least one (q314); controlled
inputs, so a refused proposal keeps what was typed; the API's structured errors land on `pct`, `startsAt`,
`venueId` or `counter`. Enter in the venue search runs the search, because it would otherwise press the first
submit button, Approve. The UI kit's `CounterProposalPanel`, `InvitationDecisionBar` and `InvitationOutcome` are not
used — English-only copy and click handlers (q314); `InvitationSummary` and `CostShareTable` are.

### 4. The response console, and re-send as the one new API write

`/events/:id/responses` (organizer only; the API's 404 is `notFound()`) reads `GET …/responses` beside the event
view for the zone. It shows counts by status; one card per participant with status, share, when they answered,
whether the link is unused, and **Round n of max**; a **counter-proposal card** for the pending round with what was
proposed, its own countdown and Approve / Reject (one form, two submit buttons, `decision`); the decided rounds as
history; and a **countdown** for the invitations. Countdowns first paint from the server's clock and are not live
regions. A decision `redirect()`s back with `?decided=approved|rejected_new_round|rejected_final`, because its card
is gone.

**Re-send** is `POST /events/:eventId/participants/:participantId/resend` (q312): the send gate, `Idempotency-Key`,
the invitation throttle; only a participant still `Invited` on a sent, non-terminal, unexpired event; a new token
whose hash replaces the old one under the event row lock, dispatched after commit; the window unchanged; no
transition, no funnel step. The re-send stays on its row and says the previous link no longer works.

### 5. Links from the event page

The event page links the organizer to **Responses** once a cost-share event is past `Draft`, and anybody else who can
read the cost share (everybody on the negotiation) to **Your invitation**.

## Consequences

- A participant can open their email link as often as they like; only answering spends it, and the page after the
  answer never carries it. The token does remain in the browser's address bar and history while the tab is open
  (q313).
- The link and the in-app form cannot drift: one component, one description from the server.
- The participant sees no round counter until `InvitationView` carries one (q315, q257); the organizer does.
- Re-sending invalidates the link the person may be about to click; the console says so.
- The acceptance spec plants links by SQL rather than reading Mailpit (q316).

## References

`apps/web/src/app/(consumer)/i/[eventId]/page.tsx`, `…/answered/page.tsx`,
`apps/web/src/app/(consumer)/events/[eventId]/invitation/page.tsx`, `…/responses/page.tsx`,
`apps/web/src/components/invitations/*`, `apps/web/src/actions/invitation.actions.ts`,
`apps/web/src/lib/invitation-form.ts`, `apps/web/src/lib/server/invitations.ts`,
`apps/api/src/modules/costshare/invitations/invitation-resend.service.ts`, `apps/web/e2e/invitations.spec.ts`.
