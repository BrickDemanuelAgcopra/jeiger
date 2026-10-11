# Secrets the data stores read

Every Secret `02-deploy.sh` refuses to start without, what reads it, and the
exact `seal.sh` line that produces it. Nothing in this repository holds a value.

In staging and production these are **SealedSecrets** (ADR-007): encrypted with
the cluster's public key, safe to commit, decryptable only by the controller
inside that cluster. On a local `k3s-in-Docker` cluster `./dev-secrets.sh
staging` generates them instead and refuses to run against anything else.

`seal.sh` writes `infra/k8s/secrets/<namespace>/<name>.sealedsecret.yaml`. Its
scope is `strict`: the sealed value is bound to that exact namespace **and**
name, so a renamed or moved manifest becomes permanently unreadable rather than
silently readable somewhere it should not be.

**`../seal-secrets.sh <env>` does every recipe below in one run** (TASK-096c):
on a server node, as root, it generates each value with `openssl rand`, seals it
through `seal.sh --from-file=` (never an argument), sets the PostgreSQL type, and
refuses to overwrite a SealedSecret that already exists. `--ghcr-pull` seals the
registry credential into `<env>-data` and `<env>-restore` from a hidden prompt.
The recipes stay below as the reference for what it produces and for rotating
one Secret by hand.

---

## The rule for every value below

Pass secrets through a **variable or a file**, never as a literal on the command
line — an argument is in your shell history before `seal.sh` has finished
running, and `seal.sh` warns when it sees one. The examples use `$(openssl rand
…)` piped through a variable for exactly that reason.

```sh
cd infra/k8s/bootstrap
export ENV=staging          # or prod
gen() { openssl rand -base64 24 | tr -d '=+/' | cut -c1-32; }
```

---

## PostgreSQL — four roles

CloudNativePG requires the type `kubernetes.io/basic-auth` with **both** a
`username` and a `password` key. A plain `Opaque` Secret is rejected with a
message about the Secret rather than about its type.

`seal.sh` creates generic Secrets, so the type has to be set afterwards — which
is why these four are the one group with a two-step recipe.

```sh
for role in api worker indexer game; do
  PW="$(gen)"
  ./seal.sh "${ENV}-data" "pg-jeiger-${role}" \
      "username=jeiger_${role}" "password=${PW}"
  # add `type: kubernetes.io/basic-auth` to the generated SealedSecret's
  # spec.template before committing it:
  #   spec:
  #     template:
  #       type: kubernetes.io/basic-auth
  unset PW
done
```

| Secret              | Read by                                                                       |
| ------------------- | ----------------------------------------------------------------------------- |
| `pg-jeiger-api`     | the database owner, `bootstrap.initdb.secret`. `DATABASE_URL` for `api-core`. |
| `pg-jeiger-worker`  | `.spec.managed.roles`. `api-worker`, `notification-worker`.                   |
| `pg-jeiger-indexer` | `.spec.managed.roles`. The `indexer` deployable, read-only.                   |
| `pg-jeiger-game`    | `.spec.managed.roles`. `colyseus`.                                            |

Rotation: change the Secret. CloudNativePG reconciles `managed.roles`
continuously, so the database follows without a restart — but the **application
pods** still hold the old value in their environment until P38's charts roll
them.

---

## Object storage — three accounts, none of them interchangeable

```sh
ROOT_PW="$(gen)";  ./seal.sh "${ENV}-data" minio-root \
    "MINIO_ROOT_USER=jeiger_minio_admin" "MINIO_ROOT_PASSWORD=${ROOT_PW}"

BACKUP_PW="$(gen)"
./seal.sh "${ENV}-data" object-store-credentials \
    "ACCESS_KEY_ID=jeiger_backups" "ACCESS_SECRET_KEY=${BACKUP_PW}"
# THE SAME VALUES, in the restore namespace: the verifier reads the archive from
# there and a Secret cannot be read across namespaces.
./seal.sh "${ENV}-restore" object-store-credentials \
    "ACCESS_KEY_ID=jeiger_backups" "ACCESS_SECRET_KEY=${BACKUP_PW}"

MEDIA_PW="$(gen)"; ./seal.sh "${ENV}-data" media-object-credentials \
    "S3_ACCESS_KEY_ID=jeiger_media" "S3_SECRET_ACCESS_KEY=${MEDIA_PW}"

unset ROOT_PW BACKUP_PW MEDIA_PW
```

| Secret                     | Read by                                              | Reaches                                 |
| -------------------------- | ---------------------------------------------------- | --------------------------------------- |
| `minio-root`               | the MinIO server and the provisioning Job            | everything — used by nothing else, ever |
| `object-store-credentials` | the Barman Cloud sidecar **in every PostgreSQL pod** | `pg-backups` only                       |
| `media-object-credentials` | P38's application pods, as `S3_*`                    | `media-private`, `media-public` only    |

The separation is the point: the backup credential lives inside every database
pod, and it must not be able to read a single user photo. `provision.sh` proves
that before it exits — it authenticates as the backup account and asserts it is
**refused** on `media-private`.

---

## Cassandra

```sh
./seal.sh "${ENV}-data" cassandra-credentials \
    "SUPERUSER_PASSWORD=$(gen)" \
    "API_PASSWORD=$(gen)" "WORKER_PASSWORD=$(gen)" \
    "INDEXER_PASSWORD=$(gen)" "GAME_PASSWORD=$(gen)"
```

`SUPERUSER_PASSWORD` is what the bootstrap `cassandra` role is moved **to**. With
`PasswordAuthenticator` on, `cassandra/cassandra` is a published credential and
it is the only superuser in the cluster, so `init.sh` rotates it on first run and
`03-verify.sh` asserts the default no longer works.

The other four are the per-deployable roles, mirroring the PostgreSQL ones. P38
passes them to the deployables as `CASSANDRA_PASSWORD`.

---

## Redis

```sh
./seal.sh "${ENV}-data" redis-credentials "REDIS_PASSWORD=$(gen)"
```

One password, read by **four** things: `requirepass` on each node, `masterauth`
on each node (how a replica authenticates to its master after a failover),
`sentinel auth-pass` in each Sentinel, and the HAProxy health check that asks
each node whether it is the master.

Rotating it needs a rollout, not just a Secret change — `02-deploy.sh` stamps the
Secret's `resourceVersion` onto the HAProxy pod template for exactly that reason,
and `dev-secrets.sh --rotate` prints the commands.

---

## OpenSearch

```sh
# The security plugin rejects a weak password: >= 8 characters with an
# upper-case letter, a lower-case letter, a digit and a symbol.
ospw() { printf '%sA1!' "$(gen)"; }
./seal.sh "${ENV}-data" opensearch-credentials \
    "ADMIN_PASSWORD=$(ospw)" "API_PASSWORD=$(ospw)" "INDEXER_PASSWORD=$(ospw)" \
    "METRICS_PASSWORD=$(ospw)"
```

These are never hashed by hand. `internal_users.yml` carries
`hash: "${envbc.OPENSEARCH_ADMIN_PASSWORD}"`, and the security plugin bcrypts the
environment variable's value when it loads the file — so no password hash exists
in this repository and rotating one is a Secret change rather than a `hash.sh`
run.

**A change only takes effect on a FRESH cluster.** `allow_default_init_securityindex`
loads the configuration into `.opendistro_security` once; afterwards it is a
`securityadmin.sh` run. See `docs/RUNBOOK.md`.

---

## What P38 will need that is not here

The application pods need the **CA certificates** to verify their connections,
not just passwords:

| Mount                | From                                             | Environment variable                                                      |
| -------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| PostgreSQL server CA | Secret `pg-jeiger-ca` (created by CloudNativePG) | `DATABASE_SSL_CA_PATH`, so `sslmode=verify-full` is possible              |
| OpenSearch CA        | Secret `opensearch-ca`, key `ca.crt`             | `NODE_EXTRA_CA_CERTS`, so `OPENSEARCH_TLS_REJECT_UNAUTHORIZED=true` holds |

Neither is a secret in the sense this document means — they are public
certificates — but a pod without them fails to connect and the error names TLS
rather than a missing mount.
