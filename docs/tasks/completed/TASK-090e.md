- [x] TASK-090e · 2026-09-26 · PRD CMS-1, NOT-1 · Feature map §35 row 6, §32, §40 (Notifications ▸ Campaigns) ·
      Campaign composer and consumer opt-in surfaces over P90d's `/admin/campaigns`.

  **Built.**
  - **Contracts.** `marketingCampaignRefusalOf`, `marketingCampaignThrottleOf` (its own `scope: 'place'`
    schema), `marketingCampaignFieldErrorsOf` and `marketingAudienceQuery` (`marketing-campaigns.ts`);
    `notificationFamilyChannels`, the channels a family's catalogued templates use (`notification-templates.ts`).
  - **Admin: Notifications ▸ Campaigns.** The planned panel is replaced by the latest campaigns with their
    counts. Beside it: `…/email-push` (every campaign, paged), `…/email-push/:id` (counts, a `?sent=sent`
    outcome), and `…/email-push/new`:
    - rules from `GET …/rules`;
    - a country select and a city search over the public geo vocabulary;
    - a live count through the read-only `previewCampaignAudienceAction`;
    - a preview per chosen channel, and Send offered only from the preview, never at 0;
    - one Idempotency-Key per message, minted at the press and kept while a fingerprint of words, channels
      and place is unchanged;
    - each refusal worded and saying nothing was sent, with what was typed kept (`onSubmit` in a transition).
  - **Permissions.** Reads draw on `permission.notification.read`; the composer on `permission.campaign.send`.
  - **Web and phone settings.** The `marketing` family's switch is the consent ("Send me news and offers from
    JEIGER", with what it means). The six other families no longer draw their `marketingOptIn` (it decides
    nothing) and send the stored value back unchanged. A family draws only the channels its templates use:
    no SMS under the consent, and none under Reviews.
  - **q742 decided.** A campaign has no link.
  - **Fixed along the way.** `campaigns.integration.test.ts` used `Promise.withResolvers` (ES2024; the lib is
    ES2023), which left `@jeiger/api#typecheck` red since P90d. It is now a plain deferred, still 6/6.

  **Files.**
  - `packages/contracts/src/{marketing-campaigns,notification-templates}.ts`,
    `packages/contracts/test/marketing-campaigns.test.ts`.
  - `apps/admin/src/{lib/campaigns.ts,lib/server/campaigns.ts,actions/campaigns.actions.ts,
components/notifications/campaign-{composer,table}.tsx,app/(admin)/notifications/campaigns/**}`,
    `apps/admin/test/unit/{campaigns,server-boundary}.test.ts`,
    `apps/admin/e2e/{campaigns,cms,a11y}.spec.ts`, `apps/admin/e2e/support/fixtures.ts`.
  - `apps/web/src/components/notifications/preference-grid.tsx`, `apps/web/messages/{en,es}.json`,
    `apps/web/test/unit/preference-grid.test.tsx`.
  - `apps/mobile/app/settings/notifications.tsx`, `apps/mobile/test/notification-settings.test.tsx`,
    `apps/mobile/e2e/{consent.test.ts,support/fixtures.ts}`.
  - `apps/api/test/integration/campaigns.integration.test.ts`.
  - PRD §12 q742 decided, q743–q745; ADR-117 addendum; feature map §32, §35 row 6, §40 note; CLAUDE.md pattern.

  **Verification.**
  - **Unit.**
    - Contracts: `marketing-campaigns.test.ts` 19/19. This sweeps `notificationFamilyChannels` over every
      family against the catalogue, and reads every refusal the API writes.
    - Admin: 30 files, 433 tests. `campaigns.test.ts` covers place parsing, the fingerprint, the path to
      control mapping, and one distinct sentence per refusal saying whether anything was sent. The sweep was
      mutation-checked (two refusals given one sentence fails it). Who reads and who sends is read off the
      RBAC catalogue: the Read-only Auditor reads, only `super_admin` sends.
    - Web: 60 files, 669 tests. `preference-grid.test.tsx` 15/15 reads the forms' own `FormData`. It was
      mutation-checked: submitting `false` for the hidden consent fails 6.
    - Mobile Jest: 32 suites, 343 tests. `notification-settings.test.tsx` 9/9.
  - **Integration.** `campaigns.integration.test.ts` 6/6 on PostgreSQL after the typecheck fix.
  - **Browser, live `api-core` + `api-worker` + `notification-worker`.**
    - `e2e/campaigns.spec.ts`: 4/4 in Chromium and 4/4 in WebKit.
    - With the flag off the send is refused, and the title is kept after Edit.
    - With the flag on, the only consenting account in a seeded city has the campaign in
      `GET /me/notifications`, and the account beside it that never opted in has nothing. The campaign's
      page shows it addressed 1.
    - A second send to the city is refused with its wait.
    - The Read-only Auditor reads the list and the campaign and gets no composer.
    - Mutation-checked: with `notification-worker` stopped, the inbox test fails.
    - `cms.spec.ts` 14/14 and `a11y.spec.ts` (with the three new screens) passed in both browsers. The
      Message field's `<label>` had wrapped its hint, so its accessible name was not "Message"; the browser
      run found it and it is fixed.
  - **Detox** (embedded-bundle APK, `android.attached.debug`, jeiger_detox): `e2e/consent.test.ts` 3/3,
    56 s, no skips.
    - A fresh account has no marketing row.
    - Opening `jeiger://settings/notifications` shows the consent switch, no SMS switch under it, and no
      other family's opt-in.
    - Turning it on then off stores `marketing_opt_in` true then false.
  - **Gates.**
    - `pnpm format:check`, `pnpm lint` and `pnpm typecheck` are green (13/13).
    - `pnpm test`: everything is green except two things:
      - `apps/api` `test/quality/claude-md.test.ts` (11 failures): the untracked file from the in-progress
        `.claude/rules` split, which was there before this task.
      - `apps/web` `message-extras` "resends a warned message…": the recorded 5 s timing flake under turbo.
        It passes alone, 6/6.
