# ADR-095 — The Q&A, search and discovery surfaces

**Status:** accepted · **Task:** TASK-083d · **Requirements:** `QA-1`, `SRCH-2`, `SRCH-4`
**Feature map:** §5 (rows 2, 3, 6), §20, §40 · **PRD §12:** q580–q585

P83a, P83b, P83c and P83e built an API that nothing called. This is the decision
record for the three surfaces over it, and it is mostly a record of what
**running the flow in a browser** said — every defect below was invisible to
typecheck, lint and the unit suites, and four of them had already passed a
green assertion.

---

## 1. A rule a composer may not set is read from the owner

`QaQuestionPage` is `{items, total, hasMore}` and `.strict()`. It carries no
page-level signal about whether asking is allowed, and a listing with **no
questions yet** is exactly the one where somebody wants to ask — the per-question
`canAnswer` has nothing to hang on. The two length limits are worse than absent:
`qa.limits.questionMax`/`answerMax` are region-scoped config rows at 500 and
2 000 while the wire ceilings are 1 000 and 20 000, so a form built from
`QA_QUESTION_CEILING` accepts twice what the API takes and turns a typed
paragraph into a 400.

So `GET /businesses/:id/qa/rules` was added — P82b's `…/page/portfolio/rules`
precedent, and the same argument: **a rule the surface may not edit is read from
the owner rather than copied into the app.** `canAsk` is `QaQuestion.canAnswer`'s
semantics applied to the listing (the category allows Q&A _and_ there is a
viewer), so the surface distinguishes "sign in to ask" from "this kind of listing
does not take questions" using its own `signedIn` and nothing else. Reads never
require the category, so `canAsk` is `false` on a listing that still lists
questions asked before it was turned off — which is the correct and slightly
surprising state the route's own description names.

## 2. `revalidatePath` does not refresh an uncached dynamic page

The largest finding, and the one that had a green assertion over it.

`/biz/:slug/qa` is dynamic and uncached. `revalidatePath` invalidates a cache
entry, and there is none, so the router keeps the RSC payload it already has: a
posted answer left **"No answers yet"** on screen beside the composer's own
success message. The spec passed throughout, because `getByText(ANSWER)` matched
the composer's own textarea — the assertion now names the answer **card**.

Every Q&A write that changes what the page shows therefore calls `redirect()` to
the page it came from. That is P52's rule, and this is the case it is about.

The same shape appears twice more, and **a redirect is the wrong answer to both**:

| Surface                                 | What happens                                                        | What it does instead                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `apps/web` ask / answer / vote / follow | the page must show the write                                        | `redirect()` to the page                                                                                           |
| `apps/admin` removal                    | the form unmounts with the row it removed                           | redirect with the outcome as a **closed-list URL value**, rendered by the queue                                    |
| `apps/business` answer                  | the form is re-parented as its question moves to the answered group | nothing — the answer arriving under the question **is** the feedback, and the two unreachable strings were deleted |

The rule generalises: **a form whose own success removes it cannot report that
success.** Decide where the outcome is said before writing the message.

_Left open (q581):_ `apps/web`'s review composer has the same shape and shows a
status line without refreshing, so a written review may not appear until a
reload.

## 3. A capability that ships is a capability that must be granted

`Permissions-Policy` carried `microphone=()` and `geolocation=()` under a comment
promising both "when those features ship". Both shipped here and neither grant
was made, and the failure mode is silent: `getUserMedia` rejects and
`getCurrentPosition` takes the error path, so voice search and the "Near you"
prompt would have read "no microphone" and "location refused" on every browser
for ever, with nothing in any log.

Both are now `(self)`, which permits the call from this origin and nothing more —
the browser still asks the person, and both controls only call it on a press.
`csp.spec.ts` asserts the grants **and** that the camera and payment stay closed,
because a header that only ever gets looser is not a policy.

## 4. `Number(null)` is `0`, and that put everybody on Null Island

`pointOf` read `lat`/`lon` with `Number(params.get(…))` and checked
`Number.isFinite`. With no point in the URL that is `(0, 0)` — finite, in range,
and sent. `near_you` stopped reporting `location_required`, the band came back
empty, the prompt never rendered, and nothing failed. **Presence and finiteness
are different questions**, and a coordinate needs both asked.

## 5. Browse is added to the search, never substituted for it

The first version replaced `/search`'s results with the discovery bands when
nothing had been asked. That took the filter panel and the result count with it,
so somebody who wanted to filter without typing had nowhere to begin — and
`/search` stopped being the page its own spec describes. Five existing tests said
so.

The bands now sit **above** the ordinary search. It is one page rather than a new
route because a shelf's "see all" deep-links back into `/search`: a shelf does not
paginate (q577), so "see all" is the shelf's **pool** expressed as filters, and
the two shelves with no honest equivalent — `recommended`, a personal ordering no
filter reproduces, and `near_you`, which needs a point — get no link at all
(q585). A link that quietly showed a different list would be worse than none.

## 6. One pure rule, because two surfaces apply it

`pinInterpretation` is in `lib/search-params.ts` beside the rest of the URL
vocabulary, not in either component. The "understood as" chips turn a removal
into a URL with it, and voice search builds its destination with it rather than
re-parsing a transcript it has already had interpreted — a second model call per
voice search, for an answer the transcription already gave.

The rule a second copy could get wrong is **explicit wins**: a filter the reader
set is never overwritten by one a model guessed, mirroring `mergeInterpretation`
on the API side. Mutation-checked — removing the guard fails exactly that test.

## 7. Three controls, one accessible name

The AI panel's field, the ask field and the ask form were all "Your question",
and both submits were "Ask". One page, three identical controls to a screen
reader — and `getByRole`'s `name` is a **substring** match, so `.first()` on
"Answer" pressed "Get an answer" and the spec hung on a composer that never
opened. Renamed rather than worked around: the locator problem and the
accessibility problem were the same problem.

## 8. What the e2e suites are, and what they cost

`apps/web/e2e/qa.spec.ts` walks a question from two browser contexts, because
`canVote` is false on your own answer and one context could not prove the vote at
all. `discovery.spec.ts` asserts the seam this app owns and deliberately not the
shelves' contents, which need an indexer. `apps/admin/e2e/qa.spec.ts` checks the
removal **in the row**. `apps/business/e2e/qa.spec.ts` uses a Customer Service
account — the narrowest role that still works a counter — because the screen
being ungated is the thing worth proving.

Two suite-level facts came out of it. `POST /auth/login` is twenty a minute, a
spec signs in **once per file** and reuses the cookies, and the business suite
already runs at that ceiling: one more sign-in tips a later spec into a 429 that
presents as a navigation timeout on `/login` (q583). And
`dist/modules/search/scripts/reindex.js` cannot boot — verified pre-existing by
checking out the source from before this task — which is why four web specs that
seed through it were already red (q584).

## 9. What was deliberately not built

- **Discovery ▸ \* and AI ▸ \*** stay TASK-095's, including the four `search.*`
  settings and the `rebuild` button beside `reindex`. The task line says so.
- **A business-side Q&A moderation queue.** A question is _about_ the listing, so
  its subject may not decide what stays visible (q558). The dashboard answers and
  withdraws its own answers; removal is Trust & Safety's and Content ▸ Q&A's.
- **A feature key for Q&A.** §29's matrix sells no tier of it, so one would refuse
  every account at `can()`'s `plan` step rather than gate anything (q557, the q543
  trap). `QA_CONSOLE.grants` is empty and a unit test asserts it.
