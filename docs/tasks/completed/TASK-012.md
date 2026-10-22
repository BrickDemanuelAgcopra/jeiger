- [x] TASK-012 · 2026-09-07 · AUTH-4, AUTH-6, AUTH-8 · 76 files, listed below · unit 1469/1469, integration 136/136, coverage 91.33% stmts / 81.94% branches, erasure proven against four real stores

  **Prompt:** P12 · **Commits:** `2454816` contracts+config vocabulary, `0a256f4` schema, `6f4fa40` TOTP/passkeys/step-up, `314441f` data-rights registry, `de4243b` deletion/erasure/export/activity, `5a531f5` `api-worker`, `a0cf3d5` the integration proof.

  **What shipped**

  - **`AUTH-4` — second factors.** TOTP (RFC 6238) with two-step enrolment, replay-blocked by `user_totp.last_used_counter`; WebAuthn passkeys as a second factor _and_ as passwordless sign-in; ten Crockford-base32 recovery codes; `auth.business_2fa` as the policy and `auth.passkeys_enabled`/`auth.webauthn` as the brand switches. `POST /auth/login` now answers `AuthSessionResponse` **or** `MfaChallengeResponse` and never both.
  - **`AUTH-6` — deletion and data rights.** Deletion with a stamped `restore_until`, a restore link (`user_tokens` gains an `account_restore` purpose), an immediate-erasure request, business account closure through the same path, support-assisted recovery (`@Public()`, always 202), a GDPR/CCPA export with a signed expiring download, and a nightly BullMQ sweep that erases across PostgreSQL, Cassandra, OpenSearch and object storage with an append-only `admin_audit` receipt.
  - **`AUTH-8` — the activity trail.** `user_audit_trail` in Cassandra, written from every security-relevant path, with `privacy.location_history_lawful_basis` region-scoped and failing closed; `GET /me/activity`, cursor-paginated on Cassandra's own page state.
  - **`api-worker` becomes a real deployable.** PDD §16 has listed it since P06 and `worker-entrypoint.ts` stood in for it; the erasure sweep and the export builder are the work it was waiting for.

  **Decisions worth keeping** (full reasoning in `docs/adr/ADR-019-account-security-and-data-rights.md`)

  - **A pending second factor is not a session.** No access token, no refresh token, no `user_sessions` row until the factor is proved. Issuing the session with a "please also enter a code" flag makes 2FA a _screen_, and a screen is something a client can skip.
  - **The TOTP secret is the one credential here that is encrypted rather than hashed**, because the server has to recompute codes from it. A recovery code carries 125 bits, so a plain `sha256` is right for it and `KeyMaterial.otpHash` is not needed.
  - **A _non-zero_ signature counter must advance.** Refusing zero would refuse Apple's passkeys and most synced credentials — which is most of what the feature exists to support.
  - **`requireUserVerification: false` on both WebAuthn paths.** That is the "biometric _fallback_" half of `AUTH-4`: a platform authenticator falls back to the device passcode, and demanding UV would turn "add a passkey" into "add a passkey if your hardware is new enough".
  - **The platform refuses to remove an account's last credential.** `user_passkeys.device_type`/`backed_up` are the authenticator's own BE/BS flags, and a `single_device` passkey is one dropped phone away from an unrecoverable account. The policy check runs _before_ the proof, so a refusal never costs a recovery code.
  - **Erasure and export are one registry with one interface.** A module that could implement erase and forget export would be a gap nobody notices — an export that omits its rows and an erasure that leaves them are the same bug from two sides. The registry lives in `infra/` because both halves depend on that layer already.
  - **PostgreSQL is deleted last; the receipt is written before it.** A failure anywhere earlier leaves an account that is still findable and still due. The id would be in the job payload either way; what deleting first destroys is any way to tell an operator _which_ account failed.
  - **The download is an application token, not a signed URL.** `StorageService`'s one-hour ceiling is never widened, revoking is one `UPDATE` where an emailed signed URL cannot be recalled, and the object store only ever sees a five-minute signature.
  - **Lawful basis fails closed, and the decision is on the row.** A null country beside `lawful_basis = false` is "we deliberately did not record this"; a null country alone is indistinguishable from a failed lookup, and the two call for opposite answers when a user asks why their history is empty.
  - **No IP address on the trail, in any form.** `user_sessions` already holds a keyed hash for the one support question that needs one; repeating it per action builds the location history the flag governs, in a store with no column encryption.
  - **`suppression_list` is deliberately not erased.** Its rows are facts about an _address_ — a bounce, a complaint — and deleting one resumes mailing somebody who asked to stop.

  **The bugs the tests caught**

  - **`user_tokens_ip_hash_check` violated on every deletion.** `DeletionService` handed `SingleUseTokenService.issue` a raw IP where the column is CHECK-constrained to a hex digest. Unit tests could not see it — the fake repository has no constraints — and the integration suite failed on the first real deletion. Fixed by passing `RequestFingerprint.hashIp`.
  - **`notification-worker` would not have started.** Adding a data-rights contributor to `NotificationModule` gave it a dependency on a `@Global()` module that `NotificationWorkerModule` did not import. It surfaced only when the integration suite booted the worker. Fixed, and `test/composition-roots.test.ts` now compiles all three roots on every `pnpm test` — verified by removing the import again and watching it fail with the provider name and argument index.

  **Files touched** (76)

  - Contracts: `packages/contracts/src/mfa.ts` (new), `account-data.ts` (new), `config-keys.ts`, `notification-templates.ts`, `index.ts`; tests `identity.test.ts`, `notification-templates.test.ts`
  - Config: `packages/config/src/env.schema.ts` (`apiWorkerEnvSchema`)
  - Schema: `apps/api/src/migrations/1789000500000-CreateMfaAndDataRequests.ts` (new), `migrations/cql/user-audit-trail.ts` (new), `migrations/cql/index.ts`, `infra/database/entity-registry.ts`; entities `user-totp`, `user-passkey`, `user-recovery-code`, `data-request` (new), `user-token` (third purpose)
  - `AUTH-4`: `modules/identity/mfa/` — `totp.service`, `recovery-codes.service`, `passkey.service`, `webauthn-relying-party`, `mfa-challenge.store`, `mfa.service`, `mfa.controller`, `me-mfa.controller` (all new); `dto/mfa.dto.ts` (new); `authentication.service.ts`, `session/session.service.ts`
  - `AUTH-6`: `modules/identity/account/` — `deletion.service`, `data-request.service`, `account-export.service`, `erasure.service`, `data-request.mapper`, `erasure.jobs`, `erasure-scheduler`, `me-account.controller`, `admin-data-requests.controller`, `processors/erasure.processor`, `processors/data-export.processor` (all new); `dto/account.dto.ts` (new); `auth.controller.ts`, `auth-error.mapper.ts`, `identity.types.ts`, `identity.constants.ts`, `identity-notifications.service.ts`, `crypto/pii-cipher.ts`, `tokens/single-use-token.service.ts`
  - `AUTH-8`: `modules/identity/activity/` — `activity-trail.service`, `lawful-basis`, `me-activity.controller` (all new)
  - Cross-module: `infra/data-rights/` (new, three files), `infra/infra.module.ts`, `infra/storage/storage.service.ts`, `infra/storage/storage.types.ts`, `infra/queue/queue.constants.ts`, `modules/notification/notification-data-rights.contributor.ts` (new), `modules/notification/notification.module.ts`, `modules/notification/seed/account-copy.ts`, `modules/profile/profile-data-rights.contributor.ts` (new), `modules/profile/profile.module.ts`
  - Deployables: `api-worker.module.ts` (new), `env/api-worker-env.module.ts` (new), `worker.ts`, `worker-entrypoint.ts`, `notification-worker.module.ts`, `app.module.ts`, `modules/identity/identity.module.ts`, `vitest.config.ts`
  - Tests: `composition-roots.test.ts`, `modules/identity/{totp,recovery-codes,passkey,mfa,account-lifecycle,account-export,erasure,activity-trail,account-jobs,account-controllers,data-rights-contributors}.test.ts`, `integration/account-erasure.integration.test.ts` (all new); `infra/storage.test.ts`, `infra/cql-migrations.test.ts`, `modules/identity/controllers.test.ts`, `modules/notification/seed-and-dto.test.ts`, `integration/identity.integration.test.ts`, `setup/containers.ts`, `setup/integration.setup.ts`, `worker-entrypoint.test.ts`
  - Docs: `docs/adr/ADR-019-account-security-and-data-rights.md` (new), `docs/JEIGER_PRD.md` (§12 questions 24–26; 23 updated), `apps/api/src/modules/identity/README.md`, `CLAUDE.md`

  **Verification**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total
  $ pnpm typecheck       Tasks: 12 successful, 12 total
  $ pnpm test            @jeiger/api        85 files, 1469 tests passed
                         @jeiger/contracts  15 files,  246 tests passed
                         @jeiger/config      3 files,   59 tests passed
                         @jeiger/ui          7 files,   80 tests passed
                         @jeiger/ui-native   7 suites, 233 tests passed
  $ pnpm --filter api test:cov
                         Statements 91.33% (3774/4132)
                         Branches   81.94% (1883/2298)
                         Functions  92.66% (1010/1090)
                         Lines      92.16% (3484/3780)   — floor is 80%
  $ pnpm --filter api test:integration
                         Test Files 11 passed (11)
                         Tests     136 passed (136)      — 169s, six containers
  ```

  Acceptance criteria, each against the evidence:

  - **"integration test proves erasure removes rows in every store"** — `account-erasure.integration.test.ts` seeds an account with rows in all four (nine PostgreSQL tables, two Cassandra ones, an OpenSearch document, two bucket objects), asserts each is present, erases, and asserts each is gone. The harness gained a MinIO container for the fourth. A bystander account is untouched; a second run is a no-op.
  - **"export job produces valid JSON"** — the built document is parsed against `DataExportManifestSchema` in both the unit and the integration suite, and the serialised bytes are asserted to contain no hash, no ciphertext, no public key and no credential id.
  - **"2FA + passkey flows pass"** — 29 tests on the policy and step-up, 9 on TOTP against codes `otpauth` itself generates, 14 on passkeys (relying-party derivation, challenge single-use, counter regression, cross-account credential), 8 on recovery codes.
  - **"lawful-basis off → no location stored"** — `activity-trail.test.ts` asserts the written row has null country, region and city _and_ `lawful_basis = false`, plus three ways the flag fails closed (unknown country, absent country, unreachable config store).

  **Known limitations, recorded rather than hidden**

  - **A `recovery` data request is never swept.** Its `user_id` is null by design — the claimant could not sign in — so nothing cascades it away, and it holds an encrypted identifier until an operator closes it. No retention rule exists for the support queue; P13 owns the support console and is where one belongs.
  - **The OpenSearch erasure is a `delete_by_query` over three clauses** (`_id`, `user_id`, `owner_user_id`) because `INDEX_TEMPLATES` is still empty — P21 owns the mappings. A clause naming a field an index does not have simply matches nothing, so this is correct today and grows with the mappings; the integration test indexes a real document and asserts it is gone.
  - **The media manifest's `sha256` is over the object _key_, not its bytes**, and the field says so. Computing a content digest would mean downloading every object into the worker — gigabytes for a gallery — to produce a number JEIGER does not itself hold. P17 stores a real content hash at upload and the manifest reads it from there when it exists.
  - **`@AdminOnly()` still grants nothing.** `/admin/data-requests` answers 403 to everyone until P13 fills `Principal.roles`, which is the posture P07 chose deliberately.
  - **PRD §12 question 23 — "remove my phone number" — is still open.** Deleting an account and removing one identifier from a live one are different questions; the second has to decide what happens to Date Mode and to any open match, and guessing would ship an answer to a product question as behaviour.
  - **Two dependencies added, latest stable and exactly pinned:** `@simplewebauthn/server` 14.0.1 and `otpauth` 9.5.2. Both APIs were read from the installed types before use — which is how v14's rename of `authenticator` to `credential` on `verifyAuthenticationResponse` was found, and how the `Secret({size})` constructor was preferred over slicing a pooled `Buffer`'s backing `ArrayBuffer`.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged since TASK-001.
