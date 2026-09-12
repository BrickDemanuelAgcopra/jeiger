# Secrets: the `kubeseal` workflow

P36 · TASK-036 · ADR-007 · CLAUDE.md ("No hardcoded secrets"; "Sealed Secrets or Vault")

Production secrets live in this repository as `SealedSecret` manifests. A
`SealedSecret` is asymmetrically encrypted to a key that only the controller in the
target cluster holds, so it is safe in a public git history and useless to anybody
who clones it. Local development uses git-ignored `.env` files and never touches
this workflow.

Vault is deferred, not rejected — ADR-007 has the argument.

## Once per machine

```sh
# Installed by 04-install-addons.sh on a node. On a laptop:
#   https://github.com/bitnami/sealed-secrets/releases/tag/v0.40.0
kubeseal --version          # must be 0.40.0 — see versions.env
```

The controller is deliberately `sealed-secrets-controller` in `kube-system`, which
is `kubeseal`'s own default for both flags. Every command below, and every command
anybody copies from upstream documentation, then works unmodified.

## Sealing a secret

Use the wrapper. It is three lines shorter than doing it by hand and it closes
three holes that doing it by hand leaves open:

```sh
cd infra/k8s/bootstrap
./seal.sh prod api-core-secrets DATABASE_PASSWORD="$PGPASS" JWT_KID="$KID"
./seal.sh prod pii-key --from-file=PII_ENCRYPTION_KEY=/secure/pii.key
```

It writes `infra/k8s/secrets/<namespace>/<name>.sealedsecret.yaml`, which you
commit.

What it guarantees, and why each one matters:

1. **The plaintext never reaches disk or the API server.** `kubectl create secret
--dry-run=client` builds the manifest in memory and it is piped straight into
   `kubeseal`. A temporary file holding a production key is a file somebody's
   backup finds later.
2. **`--scope strict`**, which is `kubeseal`'s default and worth understanding
   rather than accepting. A strict seal is bound to that exact namespace _and_
   name: move the manifest or rename the Secret and it becomes permanently
   unreadable. The alternatives — `namespace-wide` and `cluster-wide` — let a
   sealed value be renamed, or moved into a namespace whose pods were never meant
   to read it, and **nothing about the manifest looks different afterwards**. Use
   them only with a reason written next to them.
3. **It prints the cluster it is sealing for.** Sealing against the wrong cluster
   produces a manifest that applies cleanly and never unseals: the `SealedSecret`
   sits there with a decryption error in the controller's log, and the pod it feeds
   starts with no environment at all.

Pass values through a variable or `--from-file`, never literally — a literal is in
your shell history the moment you press return, and `seal.sh` will say so.

## Applying one

```sh
kubectl apply -f infra/k8s/secrets/prod/api-core-secrets.sealedsecret.yaml
kubectl -n prod get secret api-core-secrets      # appears once the controller unseals it
```

If it does not appear, the controller says why:

```sh
kubectl -n kube-system logs deploy/sealed-secrets-controller
```

The two answers it usually gives are "no key could decrypt this" (sealed for another
cluster, or the key has been rotated away) and "cannot decrypt with the scope" (the
manifest was renamed or moved after sealing).

## Rotating a value

```sh
./seal.sh prod api-core-secrets DATABASE_PASSWORD="$NEW"   # re-seal, same name
git commit -m 'chore(secrets): rotate the api-core database password'
kubectl apply -f infra/k8s/secrets/prod/api-core-secrets.sealedsecret.yaml
kubectl -n prod rollout restart deployment/api-core        # <- do not skip this
```

**An updated Secret does not restart a running pod.** Environment variables are
read once at process start, so until something restarts, the old value is still
live — which is the difference between "rotated" and "rotated in the repository".
Mounted-file secrets do get updated in place, eventually, on the kubelet's sync
period; environment variables never do.

A `SealedSecret` carries every key it was sealed with, so re-sealing one key means
re-sealing all of them. That is the cost of the format, and the reason a secret
should hold one deployable's values rather than everything a namespace needs.

## The controller's key, which is the thing to back up

Everything above depends on one private key. Lose it and every `SealedSecret` in
this repository is permanently undecryptable: recovery means re-sealing each value
from source material that, for a generated signing key, **does not exist any more**.
It is the most critical backup artefact in the platform — more than a database
snapshot, because a database can be restored from yesterday and a lost key cannot
be restored from anything.

```sh
kubectl -n kube-system get secret \
  -l sealedsecrets.bitnami.com/sealed-secrets-key=active \
  -o yaml > sealed-secrets-key.backup.yaml
```

That file is plaintext private key material. It goes to offline encrypted storage —
a password manager's secure file or an encrypted volume — and **never** into this
repository, a chat, an issue, or an object store the cluster itself can reach. A
backup the compromised cluster can read is not a backup.

Restoring it into a rebuilt cluster:

```sh
kubectl apply -f sealed-secrets-key.backup.yaml
kubectl -n kube-system rollout restart deployment/sealed-secrets-controller
```

The controller rotates its own sealing key every 30 days and keeps the old ones, so
existing manifests keep working and the backup needs retaking after each rotation.
**P109's disaster-recovery drill is what proves the backup is real** — an untested
key backup is a belief, not a control.

## Rules

- No secret material in this repository except `SealedSecret` manifests. Not in a
  values file, not in a ConfigMap, not in a comment, not "temporarily".
- One secret per deployable, named after it. Re-sealing is all-or-nothing.
- A `SealedSecret` is committed in the same change as whatever consumes it, so a
  reviewer can see which pod gained access to what.
- `--scope strict` unless there is a written reason beside it.
- Never `kubectl edit` a `SealedSecret`. Re-seal and commit; the manifest in git is
  the record of what the cluster holds, and an edited one makes that false.
