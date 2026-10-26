- [x] TASK-190 · 2026-10-26 · HOME-3, HOME-5, COL-2, PAY-3, FLAG-1 · PRD §12 q1300 · `infra/k8s/data/evidence/gift-flag-prod-2026-10-25.blocks.txt` (branch `ops/task-190-gift-flag-prod`, commit 19c10a4a, sha256 d78d41c14758d4c17f3e740cc7724d3a2aeb989764f703f1635154a99b292616, acked by the prod operator) · **Gift this is live on prod: `gift_this` enabled for everyone and the Free plan grants `gift.send`.** Verification: the block's V2 (`verify`) passed on 2026-10-26 at 16:48:35Z, and the owner saw Gift this in a card's ⋯ signed in as a Free consumer.

  - **Order, from the timestamps** (not the planned F1 → F2):
    - V0 (`before`, local Claude, read-only): 2026-10-26 11:41:58Z, after TASK-191's A1/V1. Kept in the local `gift-flag-prod.before.txt`.
    - F2 (owner, admin console): Free's matrix replace-write at **16:35:51Z**. All four cells carry that `updated_at`.
    - F1 (owner, admin console): `PUT /api/v1/admin/flags/gift_this` at **16:40:17Z** and **16:40:39Z**, both 200 with identical writes. The second was a re-save after the flags page showed the old state (see Known limits).
    - Nothing wrote to either after 16:40:39Z.
  - **V0 output (11:41:58Z):**
    ```
    image|ghcr.io/brickdemanuelagcopra/api-core:v0.7.8
    cell|event.create.meetup|true
    cell|events.per_month|{"limit": 3, "period": "monthly"}
    cell|groups.max|{"limit": 1}
    flag|gift_this|disabled|{}
    ```
  - **V2 output (16:48:35Z):**
    ```
       V1 attempt 1: gift_this = True
    image|ghcr.io/brickdemanuelagcopra/api-core:v0.7.8
    cell|event.create.meetup|true
    cell|events.per_month|{"limit": 3, "period": "monthly"}
    cell|gift.send|true
    cell|groups.max|{"limit": 1}
    flag|gift_this|enabled|{}
    == VERIFY PASSED (now the owner checks a card's ⋯ signed in on jeiger.com)
    ```
    Free's matrix differs from V0 only by `gift.send = true`. The flag row read back as `enabled|rollout 0|{}`, `updated_at` 16:40:39Z. The image is unchanged. R1–R2 were not run.
  - **Owner check:** signed in as a Free consumer on jeiger.com, Gift this shows in a card's ⋯ menu and opens its form.
  - **Known limits (not TASK-190 failures):**
    - **Sending fails.** Every `POST /gifts` answered 400 "The recipient does not match its kind" (17:07:19Z and 17:09:11Z, nothing charged: 0 gifts, 0 transactions). That is TASK-196, and the live test's steps 2–6 wait for it on prod.
    - **The admin flags page showed the old state after a save.** web-admin logged `Failed to update prerender cache for /system/feature-flags … ENOENT … mkdir '/app/apps/admin/.next/server/route-cache'`. That is TASK-197. Until TASK-190 was recorded, the owner reloaded every admin page before saving.
