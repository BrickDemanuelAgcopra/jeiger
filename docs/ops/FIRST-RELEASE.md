# The first release onto the production cluster

TASK-096b. The order the owner runs it in, one command at a time; each step
names who runs it and what "done" looks like. Written 2026-10-12, after
TASK-096c brought `prod-data` up and accepted it (68/0).

Why `jeiger.com` answers **Cloudflare 525** until step 6: Cloudflare is in front
(orange cloud) and the ingress controller on all three nodes has no Ingress and
no certificate for the name, so it refuses the TLS handshake. Nothing is broken;
nothing is deployed.

Every server step runs on **jeiger-1 as `brick`**, from a fresh copy of the
merged scripts. The prod Claude's clone is the source, so ask it first to
`git fetch && git checkout --detach origin/main` in `~/jeiger` — and check it
yourself rather than trusting its state: mid-review that clone can be detached
at a PR head. The `test` must print `ok`; anything else, stop.

```sh
git -C /home/claude-ops/jeiger fetch -q origin
test "$(git -C /home/claude-ops/jeiger rev-parse HEAD)" = \
  "$(git -C /home/claude-ops/jeiger rev-parse origin/main)" && echo ok
rm -rf ~/jeiger-k8s
sudo cp -r /home/claude-ops/jeiger/infra/k8s ~/jeiger-k8s
sudo chown -R brick: ~/jeiger-k8s
```

## 1. Staging's data plane (owner, ~45 min)

Staging runs on the same three nodes, in `staging-data` / `staging-restore`,
pulling the same GHCR images by digest as prod (`overlays/staging`).

```sh
cd ~/jeiger-k8s/data
sudo ./seal-secrets.sh staging                 # eleven store Secrets, generated
sudo ./seal-secrets.sh staging --ghcr-pull     # the same read:packages token as prod-data's
sudo k3s kubectl apply -f ../secrets/staging-data/ -f ../secrets/staging-restore/
sudo ./02-deploy.sh staging 2>&1 | tee ~/02-deploy-staging.txt
sudo ./03-verify.sh staging 2>&1 | tee ~/03-verify-staging.txt   # AFTER 02 has finished
```

Done: `PASS n FAIL 0`. The local Claude copies the transcript into
`infra/k8s/data/evidence/` and the sealed files into `infra/k8s/secrets/`.

## 2. The application Secrets, both environments (owner, ~10 min)

`seal-app-secrets.sh` reads every store password back out of the live data
plane and generates the rest; nothing is printed. Stripe and Twilio keys are
asked at hidden prompts — **Enter leaves the key unconfigured**: the site runs,
payments and SMS fail until the real keys are sealed. An unanswered identifier
(`*_ACCOUNT_SID`, `*_CLIENT_ID`, `*_MESSAGING_SERVICE_SID`) is sealed as
`not-configured`; the two Stripe secrets as the API's own placeholders
(`sk_test_replace_me`, `whsec_replace_me`), which it refuses, so payments and the
Stripe webhook answer 503; `TWILIO_AUTH_TOKEN` as a random value nobody ever
sees. Either way no one can sign a webhook the API would accept. With Twilio unanswered, SMS
(OTP by phone included) is attempted and fails at Twilio: sign the smoke
accounts in by email and password, not by phone.

```sh
cd ~/jeiger-k8s/bootstrap
sudo ./seal-app-secrets.sh staging
sudo ./seal-app-secrets.sh staging --ghcr-pull
sudo k3s kubectl apply -f ../secrets/staging/ -f ../secrets/keda/jeiger-redis-staging.sealedsecret.yaml

sudo ./seal-app-secrets.sh prod
sudo ./seal-app-secrets.sh prod --ghcr-pull
sudo k3s kubectl apply -f ../secrets/prod/ -f ../secrets/keda/jeiger-redis-prod.sealedsecret.yaml
```

Done: the check in `infra/helm/jeiger/docs/SECRETS.md` ("Checking before a
deploy") finds every object.

## 3. The deploy gate's credentials (owner, ~5 min)

A first install of an environment cannot sign the smoke suite in (PRD §12
q214), and production has no smoke accounts at all (q204), so the gate runs its
negative variants — set deliberately, and visibly, on the repository:

```sh
gh variable set SMOKE_ALLOW_ANONYMOUS --body true
```

For staging's own accounts, once the first staging install has seeded them:

```sh
sudo ./seal-app-secrets.sh staging --print-smoke    # on jeiger-1: four values
gh secret set SMOKE_USER_EMAIL     --env staging     # on your PC, each pasted at the prompt
gh secret set SMOKE_USER_PASSWORD  --env staging
gh secret set SMOKE_ADMIN_EMAIL    --env staging
gh secret set SMOKE_ADMIN_PASSWORD --env staging
```

## 4. Staging release (prod Claude)

`docs/ops/PROD-OPERATOR.md` §2: tag `v0.6.0-rc.1` from `main` and push it.
A prerelease deploys to staging only. Done: `deploy.yml`'s staging job green
and `https://staging.jeiger.com` serving.

## 5. Cloudflare (owner, once)

SSL/TLS → Overview → **Full (strict)**: the ingress serves Let's Encrypt
certificates (`letsencrypt-dns01`), so Cloudflare can verify the origin.
"Flexible" would reach the origin over plain HTTP, which is not what the
ingress is configured to serve the sites on.

## 6. Production release (prod Claude)

Tag `v0.6.0`; staging first, then the `prod` environment waits for the
approval, which the prod Claude gives once its conditions hold
(`docs/ops/PROD-OPERATOR.md` §2) — the first release is no exception. Done: `https://jeiger.com` serves, the 525 is gone, and GO-LIVE.md
§§1, 3, 4 start.

## 7. Off-cluster backups (owner, ~10 min, ~€2.49/month)

Until this runs, a backup that restores is a backup on the same hosts
(`infra/k8s/data/docs/RUNBOOK.md`, "What this backup is NOT").

1. Contabo Customer Control Panel → order **Object Storage** (250 GB, about
   €2.49/month, versioning and traffic included) in a region away from Japan's
   VPS hosts — Singapore (`sin1`) is closest.
2. Object Storage → **Access keys**: copy the access key and secret key (they go
   into the hidden prompts below, never into chat).
3. On jeiger-1:

```sh
cd ~/jeiger-k8s/data
sudo ./configure-offsite.sh prod            # endpoint, bucket, two hidden keys; runs the first copy
sudo ./configure-offsite.sh prod --status   # target, last good copy, lag under 15 min
```

Done: `--status` exits 0. (Since TASK-235 the target is AWS S3, docs/ops/AWS-SETUP.md step 11.4; the
Contabo Object Storage steps above are history.)
