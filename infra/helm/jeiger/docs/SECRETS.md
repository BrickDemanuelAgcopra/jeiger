# Secrets the application plane reads

Every Secret `infra/helm/jeiger` references, what reads it, and the exact
`seal.sh` line that produces it. **Nothing in this repository holds a value**,
and the chart creates no Secret — a missing one is a pod in
`CreateContainerConfigError`, which `NOTES.txt` says out loud.

This is the application-plane counterpart to
`infra/k8s/data/docs/SECRETS.md`, which covers the stores. Several values below
are the _same_ credential seen from the other side: `pg-jeiger-api` there is the
password inside `DATABASE_URL` here.

In staging and production these are **SealedSecrets** (ADR-007): encrypted with
the cluster's public key, safe to commit, decryptable only by the controller
inside that cluster. `infra/k8s/bootstrap/seal-app-secrets.sh <env>` runs every
step below on a server node in one go (TASK-096b), with each Secret's keys held
to the chart's `secretKeys` by `apps/api/test/infra/seal-app-secrets.test.ts`;
the recipe stays as the reference. `seal.sh` writes
`infra/k8s/secrets/<namespace>/<name>.sealedsecret.yaml`, and its scope is
`strict` — the sealed value is bound to that exact namespace **and** name, so a
renamed or moved manifest becomes permanently unreadable rather than silently
readable somewhere it should not be.

---

## The rule for every value below

Pass secrets through a **variable or a file**, never as a literal on the command
line — an argument is in your shell history before `seal.sh` has finished
running, and `seal.sh` warns when it sees one.

```sh
cd infra/k8s/bootstrap
export ENV=staging          # or prod
export NS="$ENV"            # the application namespace
export DATA_NS="${ENV}-data"
```

You will need the passwords `infra/k8s/data/docs/SECRETS.md` generated. They are
not recoverable from the SealedSecrets — read them out of the live cluster:

```sh
pw() { kubectl -n "$DATA_NS" get secret "$1" -o "jsonpath={.data['$2']}" | base64 -d; }

PG_API="$(pw pg-jeiger-api password)"
PG_WORKER="$(pw pg-jeiger-worker password)"
PG_INDEXER="$(pw pg-jeiger-indexer password)"
PG_GAME="$(pw pg-jeiger-game password)"
CA_API="$(pw cassandra-credentials API_PASSWORD)"
CA_WORKER="$(pw cassandra-credentials WORKER_PASSWORD)"
CA_INDEXER="$(pw cassandra-credentials INDEXER_PASSWORD)"
CA_GAME="$(pw cassandra-credentials GAME_PASSWORD)"
REDIS="$(pw redis-credentials REDIS_PASSWORD)"
OS_API="$(pw opensearch-credentials API_PASSWORD)"
OS_INDEXER="$(pw opensearch-credentials INDEXER_PASSWORD)"
S3_ID="$(pw media-object-credentials S3_ACCESS_KEY_ID)"
S3_KEY="$(pw media-object-credentials S3_SECRET_ACCESS_KEY)"
```

Two host strings, which must match what the chart renders (`OPENSEARCH_URL`,
`CASSANDRA_CONTACT_POINTS` in the ConfigMaps — `helm template` shows them):

```sh
PG_HOST="pg-jeiger-rw.${DATA_NS}.svc.cluster.local:5432"
REDIS_HOST="redis.${DATA_NS}.svc.cluster.local:6379"
```

---

## 1. Per-deployable Secrets — eight of them, and that is the point

One Secret per deployable, not one shared. `indexer` has no business holding a
Stripe key, and `packages/config/src/env.schema.ts` makes exactly this argument
about its own per-deployable schemas. Each also carries its **own** database
role, which is what makes CLAUDE.md's "least-privilege DB roles per deployable"
true rather than aspirational: `jeiger_worker`, `jeiger_indexer` and
`jeiger_game` are `.spec.managed.roles` with no DDL rights, and only
`jeiger_api` owns the schema.

`DATABASE_URL` and `REDIS_URL` carry their password inline, which is why they
are sealed whole rather than assembled from a ConfigMap and a Secret.

```sh
# --- api-core -----------------------------------------------------------
./seal.sh "$NS" jeiger-api-core \
  "DATABASE_URL=postgresql://jeiger_api:${PG_API}@${PG_HOST}/jeiger" \
  "CASSANDRA_PASSWORD=${CA_API}" \
  "REDIS_URL=redis://:${REDIS}@${REDIS_HOST}" \
  "OPENSEARCH_PASSWORD=${OS_API}" \
  "S3_ACCESS_KEY_ID=${S3_ID}" "S3_SECRET_ACCESS_KEY=${S3_KEY}" \
  "STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY}" \
  "STRIPE_WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}" \
  "STRIPE_CONNECT_CLIENT_ID=${STRIPE_CONNECT_CLIENT_ID}" \
  "NOTIFICATION_UNSUBSCRIBE_SECRET=$(openssl rand -hex 32)" \
  "GAME_SERVICE_TOKEN=${GAME_SERVICE_TOKEN}"

# --- api-worker ---------------------------------------------------------
# The same shape with the worker's roles. `jeiger_api` on OpenSearch, not a
# `jeiger_worker` that does not exist: the security plugin defines two users,
# and this is the deployable whose AUTH-6 erasure deletes a subject's
# documents.
./seal.sh "$NS" jeiger-api-worker \
  "DATABASE_URL=postgresql://jeiger_worker:${PG_WORKER}@${PG_HOST}/jeiger" \
  "CASSANDRA_PASSWORD=${CA_WORKER}" \
  "REDIS_URL=redis://:${REDIS}@${REDIS_HOST}" \
  "OPENSEARCH_PASSWORD=${OS_API}" \
  "S3_ACCESS_KEY_ID=${S3_ID}" "S3_SECRET_ACCESS_KEY=${S3_KEY}" \
  "STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY}" \
  "STRIPE_WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}" \
  "STRIPE_CONNECT_CLIENT_ID=${STRIPE_CONNECT_CLIENT_ID}" \
  "NOTIFICATION_UNSUBSCRIBE_SECRET=${UNSUBSCRIBE_SECRET}" \
  "CMS_REVALIDATE_SECRET=${CMS_REVALIDATE_SECRET}"

# --- notification-worker ------------------------------------------------
# No OpenSearch: it indexes nothing, and `workerEnvSchema` does not ask for it.
# No SMTP_URL here either: the Amazon SES relay (TASK-112) is merged in
# afterwards with `seal-app-secrets.sh "$NS" --smtp-url` (see below the
# recipe), and the worker boots without it, with email unavailable.
./seal.sh "$NS" jeiger-notification-worker \
  "DATABASE_URL=postgresql://jeiger_worker:${PG_WORKER}@${PG_HOST}/jeiger" \
  "CASSANDRA_PASSWORD=${CA_WORKER}" \
  "REDIS_URL=redis://:${REDIS}@${REDIS_HOST}" \
  "S3_ACCESS_KEY_ID=${S3_ID}" "S3_SECRET_ACCESS_KEY=${S3_KEY}" \
  "STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY}" \
  "STRIPE_WEBHOOK_SECRET=${STRIPE_WEBHOOK_SECRET}" \
  "STRIPE_CONNECT_CLIENT_ID=${STRIPE_CONNECT_CLIENT_ID}" \
  "NOTIFICATION_UNSUBSCRIBE_SECRET=${UNSUBSCRIBE_SECRET}"

# --- indexer ------------------------------------------------------------
# Six values. It reads the stores, writes OpenSearch and touches no money; the
# media credential is in the chart's `indexer.secretKeys`, and a recipe that
# left it out would have been a CreateContainerConfigError (TASK-096b).
./seal.sh "$NS" jeiger-indexer \
  "DATABASE_URL=postgresql://jeiger_indexer:${PG_INDEXER}@${PG_HOST}/jeiger" \
  "CASSANDRA_PASSWORD=${CA_INDEXER}" \
  "REDIS_URL=redis://:${REDIS}@${REDIS_HOST}" \
  "OPENSEARCH_PASSWORD=${OS_INDEXER}" \
  "S3_ACCESS_KEY_ID=${S3_ID}" "S3_SECRET_ACCESS_KEY=${S3_KEY}"

# --- colyseus -----------------------------------------------------------
# Two values (P59). The room server reaches Redis and api-core and no database,
# so it holds no PostgreSQL or Cassandra credential at all.
./seal.sh "$NS" jeiger-colyseus \
  "REDIS_URL=redis://:${REDIS}@${REDIS_HOST}" \
  "GAME_SERVICE_TOKEN=${GAME_SERVICE_TOKEN}"

# --- the three web surfaces --------------------------------------------
# One value each, and a DIFFERENT one each: the CSRF token is scoped to the
# surface that issued it, and sharing the secret would let a token minted for
# the consumer site authorise a mutation on the admin console.
# web-consumer also verifies the CMS revalidation push (P90b), with the value
# api-worker signs it with.
./seal.sh "$NS" jeiger-web-consumer \
  "CSRF_SECRET=$(openssl rand -hex 32)" \
  "CMS_REVALIDATE_SECRET=${CMS_REVALIDATE_SECRET}"
for app in web-business web-admin; do
  ./seal.sh "$NS" "jeiger-${app}" "CSRF_SECRET=$(openssl rand -hex 32)"
done
```

`GAME_SERVICE_TOKEN` **must be identical** in `api-core` and `colyseus`: the game
server presents it and `api-core`'s `@ServiceToken()` compares it. Generate it once
(`GAME_SERVICE_TOKEN=$(openssl rand -hex 32)`) and use that variable in both.
Unset in `api-core`, every internal game route refuses — rooms cannot resolve a seat.

`CMS_REVALIDATE_SECRET` **must be identical** in `api-worker` and `web-consumer`
(P90b · `CMS-1`, ADR-116 §4): the worker signs each publish's cache tags and every
consumer pod's `POST /api/revalidate` verifies them. Generate it once
(`CMS_REVALIDATE_SECRET=$(openssl rand -hex 32)` — at least 32 characters, it is an
HMAC key). Unset in `web-consumer`, every push is refused with a 503 and the job
retries; unset in `api-worker`, nothing is pushed. Either way a publish then reaches
readers only when the web's `cacheLife` runs out.

`NOTIFICATION_UNSUBSCRIBE_SECRET` **must be identical** in `api-core`,
`api-worker` and `notification-worker`: the worker signs an unsubscribe link and
`api-core` verifies it. Generate it once into `$UNSUBSCRIBE_SECRET` and use that
variable in all three.

Third-party credentials (`STRIPE_*`, and `TELNYX_*` below) come from those providers'
dashboards and differ between staging and production — a staging deployment
holding a live Stripe key is a real charge away from being a problem.

`SMTP_URL` (TASK-112, PRD §12 q1222) is Amazon SES's SMTP interface and lives in
`notification-worker` only — no other deployable sends email. It is the one key
`notification-worker.secretKeys` names that the recipe above leaves out: an
environment runs without email (`SmtpEmailAdapter` reports unconfigured and every
email dead-letters), while a placeholder URL would be dialled. Add it to the
existing SealedSecret on a server node:

```sh
sudo infra/k8s/bootstrap/seal-app-secrets.sh "$NS" --smtp-url   # ssh -t: it asks
```

It asks for the SMTP user name and password from the SES console's SMTP
credentials CSV (IAM SMTP credentials, `ses:SendRawEmail` only — not Mail Manager),
percent-encodes the password, builds `smtps://…@email-smtp.us-east-2.amazonaws.com:465`
(`SES_SMTP_HOST` overrides the endpoint), merges it with `kubeseal --merge-into`
on a copy, and splices the one new line into the committed file after checking
every other key's ciphertext is unchanged. A rerun rotates it. Then a
sealed-manifest PR, `kubectl apply` from the merge commit, and
`kubectl -n "$NS" rollout restart deployment/notification-worker`. Give staging
and production separate SMTP credentials, so either can be revoked alone.

The real Stripe credentials (TASK-191, PRD §12 q1300, q1303) are merged in the
same way:

```sh
sudo infra/k8s/bootstrap/seal-app-secrets.sh "$NS" --stripe   # ssh -t: it asks for four
```

It asks for `STRIPE_SECRET_KEY` (`sk_`/`rk_`, test or live), `STRIPE_WEBHOOK_SECRET`
(the _Your account_ destination's `whsec_`), `STRIPE_CONNECT_CLIENT_ID` (`ca_`)
and `STRIPE_CONNECT_WEBHOOK_SECRET` (the _Connected accounts_ destination's own
`whsec_`) at hidden prompts, and refuses any answer not shaped like its key.
The first three go into `api-core`, `api-worker` and `notification-worker`; the
Connect secret goes into `api-core` only, where both webhook routes live. Before
it merges anything it checks that every key of each committed file is the
ciphertext the live SealedSecret holds, so a stale checkout cannot roll another
key back. Nothing is generated, so `GAME_SERVICE_TOKEN`,
`NOTIFICATION_UNSUBSCRIBE_SECRET` and `pii.key` cannot move. Then come a
sealed-manifest PR, `kubectl apply` of the three files from the merge commit,
and `kubectl -n "$NS" rollout restart deployment/api-core deployment/api-worker
deployment/notification-worker`. Live keys later replace the sandbox's the
same way.

Telnyx SMS and voice (TASK-111, ADR-175, PRD §12 q1221) are merged in the same
way, and only then: the recipe above seals no SMS credential, because every
`TELNYX_*` is optional and an environment runs with SMS, the voice OTP, inbound
texts and the receptionist each reporting unavailable.

```sh
sudo infra/k8s/bootstrap/seal-app-secrets.sh "$NS" --telnyx   # ssh -t: it asks for up to seven
```

It reads every value at a hidden prompt (`read -s`: never echoed, never an
argument, written only to its 0700 work directory) and refuses one not shaped
like its key:

| Key                                | From Mission Control                                               | Into                                      | Enables                     |
| ---------------------------------- | ------------------------------------------------------------------ | ----------------------------------------- | --------------------------- |
| `TELNYX_API_KEY`                   | API Keys (v2)                                                      | api-core, api-worker, notification-worker | every outbound call         |
| `TELNYX_MESSAGING_PROFILE_ID`      | Messaging ▸ the profile's ID (Advanced Opt-Out on)                 | api-core, api-worker, notification-worker | SMS                         |
| `TELNYX_PUBLIC_KEY`                | Keys & Credentials ▸ Public Key                                    | api-core, api-worker                      | every inbound webhook       |
| `TELNYX_VOICE_CONNECTION_ID`       | the voice OTP's TeXML application (with an outbound voice profile) | api-core, api-worker                      | the voice OTP               |
| `TELNYX_VOICE_FROM_NUMBER`         | its caller id, `+E.164`                                            | api-core, api-worker                      | the voice OTP               |
| `TELNYX_ACCOUNT_SID`               | the account's ID (a UUID; `AccountSid` in a TeXML webhook)         | api-core, api-worker                      | the voice OTP (TASK-111c)   |
| `TELNYX_OUTBOUND_VOICE_PROFILE_ID` | Voice ▸ Outbound Voice Profiles                                    | api-core, api-worker                      | receptionist, tracked calls |
| `TELNYX_VOICE_WEBHOOK_BASE_URL`    | `https://<API host>/api/v1/webhooks/voice/telnyx`                  | api-core, api-worker                      | receptionist, tracked calls |

The first three must be answered; each voice pair may be skipped with Enter,
both halves or neither. A voice OTP pair needs `TELNYX_ACCOUNT_SID` in the same run
(TASK-111c: the call is placed through the account's Calls endpoint, the one
with a ring timeout); the account alone may be given to complete a pair
already sealed. As `--stripe` does, it first checks that every key of
each committed file is the ciphertext the live SealedSecret holds, merges on
copies, and writes the three committed files only after all of them passed.
Point the Messaging Profile's inbound webhook at
`https://<API host>/api/v1/webhooks/sms/telnyx`. Then a sealed-manifest PR,
`kubectl apply` of the three files from the merge commit, and
`kubectl -n "$NS" rollout restart deployment/api-core deployment/api-worker
deployment/notification-worker`.

**Keep the `TWILIO_*` entries the first sealing wrote.** No release since
TASK-111 reads them, but every release before it (v0.7.x up to v0.7.9)
_requires_ `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and
`TWILIO_MESSAGING_SERVICE_SID`. A `helm rollback` to one of those releases boots
only because the three ciphertexts are still in the Secrets. They come out in
TASK-111a (`docs/tasks/pending/`), and only once no rollback target in that
environment predates TASK-111. A fresh `seal-app-secrets.sh <env>` bootstrap no
longer writes them, so an environment sealed from scratch can't roll back to a
pre-TASK-111 release.

The _publishable_ key is not a Secret. It is public by definition and baked
into the web bundle at build time: see `docs/RELEASE.md`, "Three repository
variables".

`CANVA_CLIENT_SECRET` (TASK-177, PRD §12 q1269, q1286) is the Canva Connect app's
client secret and lives in `api-core` only — it does every token call, and the
web's `/api/canva/callback` only forwards the code and state. It is optional and
not in `api-core.secretKeys`: absent, Design with Canva reports unavailable. The
secret comes from the owner's password manager and is typed at a hidden prompt
(`read -s`), twice; it reaches `kubectl` through a pipe — never an argument,
never echoed, never written to disk:

```sh
sudo infra/k8s/bootstrap/seal-app-secrets.sh "$NS" --canva-secret   # ssh -t: it asks
```

First the committed `jeiger-api-core` is held to the live SealedSecret key by key,
as `--stripe` does (one shared `held_to_cluster`): any key that differs refuses,
and nothing is sealed. The merge is `--smtp-url`'s (a copy, the one line spliced
in, every other key's ciphertext checked unchanged). Then a sealed-manifest PR,
`kubectl apply` from the merge commit, and
`kubectl -n "$NS" rollout restart deployment/api-core`. The client id is
configuration (`canva.client_id`), not a secret.

Store billing (P78, ADR-086) is optional per store and `api-core` only. The
identifiers (`APPLE_BUNDLE_ID`, `APPLE_APP_APPLE_ID`, `APPLE_API_ISSUER_ID`,
`APPLE_API_KEY_ID`, `GOOGLE_PLAY_PACKAGE_NAME`, `GOOGLE_RTDN_AUDIENCE`,
`GOOGLE_RTDN_SERVICE_ACCOUNT`) are plain values; the App Store Server API `.p8`
key and the Play service-account JSON are **files**, mounted like the key
material below and named by `APPLE_API_PRIVATE_KEY_PATH` and
`GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH`. Without them the store routes answer
503 and both store webhooks refuse every delivery.

---

## 2. Key material — mounted as files, not as environment variables

```sh
# The pair `apps/api` signs access tokens with, and the HKDF root the four PII
# subkeys derive from. `pnpm --filter api keys:dev` generates a development set;
# production keys are generated once, on an operator's machine, and sealed.
openssl genpkey -algorithm ed25519 -out /tmp/jwt.key
openssl pkey -in /tmp/jwt.key -pubout -out /tmp/jwt.pub
openssl rand -out /tmp/pii.key 32

./seal.sh "$NS" jeiger-key-material \
  --from-file=jwt.key=/tmp/jwt.key \
  --from-file=jwt.pub=/tmp/jwt.pub \
  --from-file=pii.key=/tmp/pii.key

shred -u /tmp/jwt.key /tmp/jwt.pub /tmp/pii.key
```

Mounted at `/run/jeiger/keys` in `api-core` and `api-worker` — the deployables
whose schemas require `JWT_ED25519_*_PATH` and `PII_ENCRYPTION_KEY_PATH` — and,
**`jwt.pub` alone**, in `colyseus` (P59: `keyMaterialItems`), which verifies room
tokens and must not be able to mint one. `notification-worker` and `indexer` get neither, and
must not: demanding a signing key of a process that signs nothing is the
"validating the wrong contract" mistake `worker-entrypoint.ts` warns about.

**`pii.key` is the one value that cannot be rotated casually.** Every
`*_encrypted` column in `users` was written with a subkey derived from it; a new
key makes every stored address and phone number undecryptable. Rotation is a
migration, not a Secret edit.

Rotating the **signing** pair is a volume remount plus a rollout: the `kid` is
derived from the key, and `JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH` is what lets
tokens signed by the outgoing key keep verifying through the overlap.

---

## 3. The KEDA Redis password — in the `keda` namespace, not this one

```sh
# NOTE THE NAMESPACE. This is the one Secret that does not live beside the
# workload that causes it to be read.
./seal.sh keda "jeiger-redis-${ENV}" "REDIS_PASSWORD=${REDIS}"
```

One key, one password, and it is next door because
`infra/k8s/bootstrap/values/keda.values.yaml` sets
`permissions.operator.restrict.secret`. KEDA's chart default gives its operator
`list` and `watch` on Secrets **cluster-wide** — every database password, every
Stripe key, every CSRF secret and the PII encryption key above, in order to read
one Redis password. With the restriction on, the operator can read Secrets only
in `keda`, so authentication is a `ClusterTriggerAuthentication` and its Secret
goes there. ADR-045 §4. `06-verify.sh` asserts the restriction is still in
place.

The name carries the environment because a `ClusterTriggerAuthentication` is
cluster-scoped and `staging-data` and `prod-data` have different Redis
passwords.

---

## What this chart does NOT need sealed

|                                                   |                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The PostgreSQL and OpenSearch **CA certificates** | Copied out of `<env>-data` on every release by the `jeiger-store-ca` pre-install hook. They are public certificates, and a copy made by hand once is a copy that is wrong the day a CA is rotated.                                                 |
| `NEXT_PUBLIC_*`                                   | Public by definition, and **baked into the client bundle at build time** by `infra/docker/web.Dockerfile` — setting them here governs only what the Next.js server sees. PRD §12 carries the consequence.                                          |
| Anything in a ConfigMap                           | `helm template` prints all of it. If something there looks like it should be secret, it is in the wrong list — `apps/api/test/infra/helm-chart.test.ts` asserts that no value declared with `secret()` in `env.schema.ts` is ever a ConfigMap key. |

---

## `ghcr-pull` — the registry credential (P39 · TASK-039)

`deploy.yml` publishes to **private** GHCR packages, so the kubelet needs
credentials to pull them. `global.imagePullSecrets` in both environment values
files names `ghcr-pull`, and every Deployment, ServiceAccount and hook Job
carries it.

It is the one Secret here that is not JEIGER's own material: it is a GitHub
token with `read:packages` and nothing else, belonging to a machine account
rather than to a person — a personal token in a cluster keeps working after the
person leaves, and carries every scope they ever granted it.

```sh
NS=staging
GHCR_USER=<the machine account>
GHCR_TOKEN=<a classic PAT with read:packages ONLY>

kubectl create secret docker-registry ghcr-pull   --docker-server=ghcr.io   --docker-username="$GHCR_USER"   --docker-password="$GHCR_TOKEN"   --namespace "$NS" --dry-run=client -o yaml | kubeseal --format yaml --scope strict > sealed/ghcr-pull.${NS}.yaml

unset GHCR_TOKEN
```

**The one thing that will go wrong.** A pull secret is read by the kubelet at
pull time, not by the pod, so a wrong or expired one produces
`ImagePullBackOff: unauthorized` **minutes after** `helm upgrade` reported
success — which is precisely the failure `deploy.sh` treats as "the rollout
never became healthy" and rolls back. The rollback is right; the token still
needs replacing, and `kubectl -n "$NS" describe pod` is where it says so.

Rotate it on the same cadence as any other credential. The images are immutable
and already pulled, so a rotation breaks nothing until the next pod starts —
which is the worst possible property, because it means a broken token is
discovered by a node reboot at 04:00 rather than by a release.

## `jeiger-staging-seed` — the seed secret, **staging only** (P41a · TASK-041a)

One key, `STAGING_SEED_SECRET`, read by the chart's `post-install` seed hook and
by nothing else. It is what every staging test account's password is derived from:
`HKDF-SHA256(STAGING_SEED_SECRET, <account key>)`, so **the same value on every
run reproduces the same thirty-four credentials** — including the two the deploy
gate signs in as.

```sh
NS=staging
openssl rand -base64 32 > /tmp/staging-seed

kubectl create secret generic jeiger-staging-seed \
  --from-file=STAGING_SEED_SECRET=/tmp/staging-seed \
  --namespace "$NS" --dry-run=client -o yaml \
  | kubeseal --format yaml --scope strict > sealed/jeiger-staging-seed.${NS}.yaml
```

Then derive the gate's two credentials from it and store them as GitHub
**environment** secrets for `staging`:

```sh
STAGING_SEED_SECRET="$(cat /tmp/staging-seed)" \
  pnpm --filter api db:seed:staging --print-credentials
# copy the rows marked SMOKE_USER and SMOKE_ADMIN
gh secret set SMOKE_USER_PASSWORD  --env staging
gh secret set SMOKE_ADMIN_PASSWORD --env staging

# Last, not first: the step above needs it, and an earlier draft of this recipe
# shredded the file and then read it back.
shred -u /tmp/staging-seed
```

**There is no production equivalent, deliberately.** `values-prod.yaml` sets
`seed.enabled: false`, `jeiger.seedEnv` **refuses to render** for a `prod` release
so `--set seed.enabled=true` is a template error rather than a Job, and
`staging-seed.guard.ts` refuses `JEIGER_ENV=prod` with no override. Three controls,
because the Job creates a Super Admin whose password anybody holding this secret
can compute. Production's two smoke accounts are still unowned — PRD §12
question 204.

**Rotating it re-passwords nothing that already exists.** The identity contributor
skips an account it finds rather than updating it, because a rerun must not reset
the password of an account somebody is using or resurrect one an erasure removed.
So a rotation changes the credentials of accounts created _after_ it, and the
honest way to rotate all of them is to delete the seeded accounts first. The seed
report names how many it skipped.

---

## Checking before a deploy

```sh
kubectl -n "$NS" get secret \
  jeiger-key-material jeiger-api-core jeiger-api-worker \
  jeiger-notification-worker jeiger-indexer jeiger-colyseus \
  jeiger-web-consumer jeiger-web-business jeiger-web-admin ghcr-pull \
  jeiger-staging-seed
kubectl -n keda get secret "jeiger-redis-${ENV}"
```

Eleven objects. A `NotFound` here is the failure you want — the alternative is
finding out from a pod that will not start, twenty minutes into a release.
