/**
 * The object the client actually sent, rather than the instance class-transformer
 * built from it.
 *
 * ## The defect this exists for
 *
 * P57 found that **every `approve` and every `reject` of an invitation — by link
 * and in-app — had always answered `400 "That answer is not well formed."`**
 * Two of `CS-5`'s three answers had never worked on either surface, and no test
 * caught it because every test that answers an invitation counter-proposes.
 *
 * The cause is two correct decisions meeting:
 *
 * 1. The repository compiles to `target: ES2023`, so `useDefineForClassFields`
 *    is on and a declared class field **without** a definite-assignment
 *    assertion is emitted as a real field. `pct?: number` on
 *    `InvitationAnswerDto` therefore becomes an **own property whose value is
 *    `undefined`** on every instance, present or not:
 *
 *    ```
 *    Object.keys(plainToInstance(InvitationLinkAnswerDto,
 *      { action: 'approve', participantId, token }))
 *    // ['action', 'pct', 'startsAt', 'venueId', 'participantId', 'token']
 *    ```
 *
 * 2. `InvitationLinkAnswerSchema` is a **discriminated union** whose
 *    `approve | reject` branch is `.strict()` and does not know `pct`,
 *    `startsAt` or `venueId` — deliberately, because those belong to a
 *    counter-proposal and silently ignoring them would be the wrong answer.
 *
 * So zod sees three keys the client never sent and refuses the whole request.
 * The `counter` branch is unaffected, which is exactly why the bug survived:
 * the only answer anybody had tested was the one that happens to allow the
 * manufactured keys.
 *
 * ## Why this, rather than the alternatives
 *
 * - **Loosening the schema** (`.passthrough()`, or adding the three keys to the
 *   approve branch) would give up the property the strictness is there for: an
 *   answer that carries a percentage *and* says `approve` is a client
 *   disagreeing with the server, and it should be told so.
 * - **Reading `request.body`** would work — it is the raw JSON — but it steps
 *   around the `ValidationPipe` that just ran, and it puts a second idea of
 *   "the body" in a handler that already has one.
 * - **Dropping the `?`** would make the fields required, which they are not.
 *
 * Removing keys whose value is `undefined` restores what `.strict()` is a
 * statement about: **the keys the request contained**. A key the client really
 * did send as `null` is kept, because `null` is a value and the schema should
 * have an opinion about it.
 *
 * Only a **discriminated union** can be bitten by this — for an ordinary strict
 * object an `undefined`-valued optional key is recognised and accepted. The
 * invitation answers were the first; `POST /gifts`, whose recipient union sits
 * one level down, was the second (TASK-196: every send answered 400 on prod).
 * A nested DTO is its own instance, so it needs its own call.
 * `test/common/as-submitted.test.ts` pins both halves, and
 * `test/modules/commerce/gifts/gift-send-pipe.test.ts` drives the gift route
 * through the real pipe.
 */

/**
 * Shallow copy of `value` without the own keys whose value is `undefined`.
 *
 * Shallow on purpose: the schemas this feeds are flat, and a deep walk would
 * quietly rewrite nested request data that no schema asked it to touch.
 */
export function asSubmitted<T extends object>(value: T): Partial<T> {
  const submitted: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) submitted[key] = entry;
  }
  return submitted as Partial<T>;
}
