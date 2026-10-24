- [x] TASK-088a · 2026-09-24 · PRD NOT-1, SOC-4 · PDD §4 (`notification`), §12, §21 · Feature map §32
      ("Organizer broadcasts") · ADR-112 (new) · **PRD §12 q690–q695 (new; q695 closed in-task)** ·
      **Acceptance — audience-resolution tests; throttle test.**

  **First: TASK-088 was split four ways** under `Pending_Tasks.md`'s overflow rule (the
  TASK-083/085/087 precedent). One line carried the Talk forum, Community Managers and official
  events, organizer broadcasts and the surfaces for all of them across four apps. **088a** (this
  entry) is the broadcasts API, because the line's acceptance is theirs. **088b** is the Talk forum
  API, **088c** Community Managers and official events, **088d** every surface. Each has its own
  line, carrying what this prompt found.

  **Built.**
  - `modules/notification/broadcasts`: routes, service, store, fan-out worker, data-rights
    contributor.
  - **`BroadcastAudienceRegistry`**, a dependency-free provider of the `@Global()`
    `NotificationModule`. The owners of the people register a source into it:
    - `GroupBroadcastAudience`: `group` → active members, `permission.group.broadcast`;
    - `EventBroadcastAudience`: `event` → attendees (Going or Maybe), Going, Maybe, the live
      waitlist, with `EVENT_RSVPS.roleOf` editor or host.

    So the sender reads no other module's table and no role.

  - A `custom` segment is a list of people, each checked against the subject's population with
    `among`. The sender is always left out of their own fan-out.
  - Other pieces:
    - the `organizer_broadcasts` flag (`gates: []`, asked in the service at the preview, the send
      and the export);
    - `permission.group.broadcast` (Primary, Co- and Assistant Organizer, Network Admin);
    - five `broadcast.*` config rows;
    - template copy for `events.organizer_broadcast`, deep link `/broadcasts/{{broadcastId}}`;
    - the `broadcast` queue plus its `values.yaml` claim.
  - **The throttle** is two sliding windows counted from `organizer_broadcasts` under two advisory
    locks (sender, then subject), decided by the pure `broadcastThrottleDecision`. A refusal is 429
    `{ reason: 'throttled', scope, resetsAt, max, windowHours }`.
  - **Tracking** is recomputed:
    - notified, from recipient rows;
    - in-app delivered and read, from `inbox_items` found by the broadcast's deep link rather than
      a notification id a retried page would re-mint;
    - opened, from the recipient's `GET /me/broadcasts/:id`.
  - **The export** is `text/csv` with every cell made inert for a spreadsheet and **no addresses**
    (q692).
  - Files:
    - `packages/contracts/src/broadcasts.ts` (+ `flag-keys`, `config-keys`, `rbac`,
      `notification-templates`, `index`);
    - `apps/api/src/modules/notification/broadcasts/*` (registry, service, store, errors, jobs,
      jobs module, module, controller, DTO, data-rights);
    - `apps/api/src/modules/group/broadcasts/group-broadcast-audience.ts`,
      `apps/api/src/modules/rsvp/contributors/event-broadcast-audience.ts`;
    - `group.store.ts` / `rsvp.store.ts` (keyset reads);
    - migrations `1789007700000-CreateOrganizerBroadcasts`, `1789007710000-BroadcastNotificationCopy`;
    - `seed/broadcast-copy.ts`;
    - `app.module.ts`, `api-worker.module.ts`, `queue.constants.ts`,
      `infra/helm/jeiger/values.yaml` + snapshots;
    - ADR-112; PRD, PDD, feature map, notification README, CLAUDE.md.

  **Acceptance, proven three ways.**
  - **Contracts** (`test/broadcasts.test.ts`, 21):
    - the throttle agrees with the naive in-window count for arbitrary histories;
    - it refuses until `resetsAt` and allows _exactly_ from it;
    - no sequence of accepted sends ever puts more than `max` in any window;
    - CSV cells can never start a formula.

    Two mutations (the `resetsAt` index, the window's `>`) each fail the suite.

  - **API unit** (`broadcasts.test.ts` 27, `broadcast-sources.test.ts` 14):
    - every audience a subject answers, and refusal of the ones it does not;
    - the fan-out page by page with one trigger per page and the page-keyed idempotency, a
      redelivered page, and the audience read as it is when each page runs;
    - a custom segment sliced, re-asked and refusing an outsider as a field error;
    - the sender left out;
    - fails closed on an unregistered subject, a throwing source and an unreadable flag;
    - the fourth broadcast in 24 h → 429 `scope: 'subject'` with the exact `resetsAt`, and the
      sender limit across subjects;
    - each source's statuses, and the controller's route order.

    Mutations: removing the sender filter fails 3 tests, removing the subject throttle fails 3.

  - **Integration** (real PostgreSQL):
    - `broadcasts.integration.test.ts` (6): **ten concurrent sends with a limit of three leave
      exactly three rows**; mutation-checked, since without the advisory lock 7 of 10 got through;
      recipients are once-only; tracking reads the inbox by link; every CHECK is constructed in the
      state it refuses; AUTH-6 for sender and recipient.
    - `group.integration.test.ts` and `rsvp.integration.test.ts` gained the store predicates: active
      members only; Going/Maybe/attendees at their statuses; the live queue never expired.
    - 54 passed across the three files.

  **What a live `api-core` + `api-worker` showed that no gate could.** The walk ran after
  `db:migrate` as `jeiger_api`, `db:seed` and a restart:
  - flag off → 403 `flag`;
  - preview 3;
  - a non-organizer member → 403 `not_permitted`;
  - `going` on a group → 400;
  - three sends → 201, the fourth → 429 `resetsAt` 24 h out;
  - the fan-out wrote two recipients (sender excluded) and `sent`;
  - two inbox items delivered by the old notification-worker;
  - the recipient's read → `opened: 1`, and the organizer's own read → 404;
  - tracking `{targeted 3, notified 2, inboxDelivered 2, inboxRead 0, opened 1}`;
  - the export's headers and rows;
  - flag off again → history readable, new send 403.

  Two defects were found on the way:
  1. **Every `POST /broadcasts` was a 400.** `class-transformer` gives a DTO an _own_
     `userIds: undefined` property, which a `.strict()` zod parse refuses. The controller now hands
     zod a plain object (`audienceOf`), with a regression test that builds a real DTO.
  2. **Every 422 on the platform answered `code: 'internal_error'`.** `CODE_BY_STATUS` had no
     `UNPROCESSABLE_ENTITY`, which is q628's gap one status over, in twelve modules. It now maps to
     `validation_failed`, held by `error-mapping.test.ts` (q695).

  **Gates.**
  - `pnpm format:check`, `pnpm lint` (10/10), `pnpm typecheck` (13/13) green.
  - `pnpm turbo run test`:

    | package   | result                                 |
    | --------- | -------------------------------------- |
    | config    | 68                                     |
    | contracts | 2,348                                  |
    | ui        | 296                                    |
    | ui-native | 324                                    |
    | game      | 49                                     |
    | web       | 516                                    |
    | admin     | 343                                    |
    | business  | 271                                    |
    | mobile    | 281                                    |
    | api       | 8,366 passed, 1 skipped, **11 failed** |

    All 11 failures are in `apps/api/test/quality/claude-md.test.ts`, an **untracked** file from a
    separate, unfinished move of CLAUDE.md into `.claude/rules/` that is not part of this task. It
    fails identically without this diff.

  - The OpenAPI digest was regenerated (new routes only) and the Helm snapshots were regenerated
    with `verify.sh --update`.
  - Dependencies: API patch upgrades from `pnpm outdated` (`@nestjs/config` 12.0.1,
    `@nestjs/swagger` 12.0.2, `@nestjs/throttler` 6.7.1, `@anthropic-ai/sdk` 0.128.0, `supertest`
    7.3.0). The Expo/React Native minors stay with the SDK pins (`check-sdk-pins`), `unplugin-swc` 2
    is a major, and the Next/web minors belong to a surface task.
