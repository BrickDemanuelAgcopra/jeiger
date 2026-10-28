- [ ] TASK-111a · AUTH-1 · NOT-1 · PRD §12 q1221 · ADR-175 (TASK-111's follow-up; prod operator, #165 review, 2026-10-26) · **Drop the `TWILIO_*` entries from the committed SealedSecrets, once no release we would roll back to requires them.** Every release before TASK-111 (all of v0.7.x up to v0.7.9) has `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID` as **required** keys in its env schema. A `helm rollback` to one of those releases boots only because the three ciphertexts are still in `jeiger-api-core`, `jeiger-api-worker` and `jeiger-notification-worker` (staging and prod). So they stay until the oldest rollback target in each environment contains #165 (the first release with it is v0.7.10). **Scope:**
  1. For each environment, read `helm history` and record the release each rollback target runs. Go ahead only when every one of them contains #165's merge commit.
  2. A way to remove keys from the committed SealedSecrets. `seal-app-secrets.sh` only adds or rotates keys today, so this is either a new mode (checked against the cluster like `--telnyx`, files written last) or a hand edit that deletes exactly those three lines from each file. In both cases it needs a DRAFT block for the prod operator's ack.
  3. A sealed-manifest PR per environment that removes only those `TWILIO_*` lines. Then `kubectl apply` from its merge commit and a rollout restart. Afterwards the Secret's keys list no `TWILIO_` (key names only, never values).
  4. Update `infra/helm/jeiger/docs/SECRETS.md`'s rollback note: the entries are gone, and the reason this task is safe.

  Note: a fresh `seal-app-secrets.sh <env>` bootstrap no longer writes `TWILIO_*`, so an environment sealed from scratch can't roll back to a pre-TASK-111 release. The PR that opened this task already says so in `SECRETS.md`.

  **Acceptance:** `helm history` shows no pre-v0.7.10 rollback target in either environment. After the apply, the three Secrets in each environment list no `TWILIO_` key. api-core, api-worker and notification-worker roll out healthy, and `/webhooks/sms/telnyx` still answers as it did before (403 unsigned with the Telnyx keys sealed, 503 without).

Part: Part G
