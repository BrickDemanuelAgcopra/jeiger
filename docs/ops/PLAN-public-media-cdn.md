# Plan — public media on jeiger.com (TASK-117e)

**Status:** built 2026-10-18 on `feat/task-117a-launch-catalogue` (not pushed, nothing applied).
**Decided by the owner (2026-10-18):** media is served from a **separate domain**,
**`brisrania.com`** (registered at Cloudflare), written below as `<media-domain>`: the image host
is `img.brisrania.com` in prod and `img-staging.brisrania.com` in staging. The origin lock is on
and the cache life is one day.
**Why now:** no product or listing photo can show on jeiger.com, real merchants' included, and the
launch catalogue (TASK-117a) is ready apart from this.

## What is true today

- `CDN_BASE_URL` in prod is `https://cdn.jeiger.com`. Every public photo URL the API hands out
  starts with it (`StorageService.publicUrl`).
- `cdn.jeiger.com` does not exist: `nslookup` answers NXDOMAIN.
- Nothing serves the `media-public` bucket. The chart says so (`values.yaml`, `hosts.cdn`: "NOTHING
  IN THIS CHART SERVES IT"), and `provision.sh` sets `anonymous none` on it, intending "a CDN that
  authenticates to MinIO".
- Verified locally on 2026-10-18. The upload pipeline writes all four WebP sizes into
  `media-public`, and an unsigned `GET` of one answers `403`.
- Only approved media of an owner type in `media.public_owner_types` is ever copied
  into `media-public` (`MediaPublicationService`). Private media stays in `media-private`, which the
  API's boot check guards. That check never looks at `media-public`, so nothing below trips it.

## The recommended fix, in two parts

```
browser / app ──https──▶ Cloudflare edge (cache) ──https──▶ ingress (img.<media-domain>)
                                                              │
                                                              ▼
                                               media-origin (nginx, read-only, 2 pods)
                                                              │  GET/HEAD only, /media/** only
                                                              ▼
                                               MinIO  media-public  (GetObject only)
```

### Part 1 — a read-only origin inside the cluster

As built (`templates/media-origin.yaml`, `mediaOrigin` in `values.yaml`, `provision.sh`,
`20-network-policies.yaml`, `05-apply-issuers.sh`; probe evidence in
`infra/helm/jeiger/evidence/media-origin.txt`). Three things differ from the first draft below,
each for a reason found while building:

- **The origin lock is in `media-origin`'s nginx, not on the Ingress.** NGINX Inc.'s controller
  5.6.1 allow-lists a plain Ingress only through a Policy custom resource, and it runs with
  `enableCustomResources: false`, so the annotation would be ignored. The controller sets
  `X-Real-IP $remote_addr` (the hostPort peer, i.e. the Cloudflare edge), and the origin believes
  it only from the pod network.
- **The DNS-01 issuer lists the new zone** (`DNS01_EXTRA_ZONES=brisrania.com`); its solver
  answers only for zones in `dnsZones`.
- **NetworkPolicies only add.** The new pair opens MinIO's :9000 to `media-origin` alone; they
  cannot take away the egress every app-namespace pod already has (DNS, intra-namespace,
  internet), so "egress to MinIO only" is not something a policy here can express.

A small web server whose only job is to hand out files from `media-public`.

1. **MinIO (data plane, `provision.sh`).** Give `media-public` a bucket policy granting
   anonymous `s3:GetObject` on `media-public/media/*` only.
   - No `s3:ListBucket`, so nobody can list the bucket.
   - `media-private` and `pg-backups` stay `anonymous none`.
   - "Anonymous" here means any pod the NetworkPolicies let reach MinIO. MinIO is never exposed
     outside the cluster.
   - The policy JSON is written explicitly, not with `mc anonymous set download`, whose exact grant
     must not be assumed.
2. **`media-origin` Deployment (jeiger chart).** `nginx-unprivileged` at a pinned digest.
   - Hardening: non-root, read-only root filesystem, 2 replicas, a PDB, resource limits.
   - It serves **only** `GET`/`HEAD` on `/media/**`, proxied to `media-public`. Every other method
     answers `405`; every other path answers `404`.
   - It strips `Authorization` and `Cookie` from requests, hides `x-amz-*` response headers, and
     adds `X-Content-Type-Options: nosniff`.
   - It sets `Cache-Control: public, max-age=86400`. See "Deleted photos" below for why it is not
     a year.
   - Its config file lives in the chart, so a review sees every rule.
3. **NetworkPolicy.** `media-origin` → MinIO `:9000`, and nothing else. Today only the api, worker
   and game pods may reach data stores (CLAUDE.md), and this adds exactly one more, read-only one.
4. **Ingress `img.<media-domain>` → `media-origin`.** The certificate is issued through DNS-01,
   like every other host. The Cloudflare token today is scoped to the `jeiger.com` zone only, so it
   gains the new zone, or a second token is sealed, and the issuer gets a `dnsZones` selector for it.
   This host serves no app, so it does not need the pinned stable key.

### Part 2 — Cloudflare in front

1. **The domain (owner).** Buy `<media-domain>` (about $10–15 a year; candidates such as
   `jeigermedia.com` or `jeigercdn.com`, whichever is free). Add it to Cloudflare as its own zone
   on the free plan, and point the registrar's nameservers at Cloudflare. Add a `CAA` record for
   Let's Encrypt, as `DNS.md` does for `jeiger.com`.
2. **DNS:** `img` gets `A` × node-1…n, **proxied (orange cloud)**.
   - `jeiger.com`'s hosts are untouched and stay "DNS only". `DNS.md` gives two reasons for that:
     the per-IP throttles must see client IPs, and TLS must end in the cluster.
   - Neither reason applies to a static, unauthenticated image host, which has no throttle and no
     session.
3. **SSL/TLS: Full (strict)** on the new zone. Cloudflare connects to the origin over HTTPS and
   checks its Let's Encrypt certificate. `jeiger.com`'s zone settings do not change.
4. **A cache rule** for `img.<media-domain>`: cache everything, and respect the origin's
   `Cache-Control`.
5. **Origin lock (recommended):** the `img` Ingress admits only Cloudflare's published IP ranges, so
   nobody bypasses the cache to load the nodes directly.
6. **Cost:** the domain, plus Cloudflare's free plan. Serving the site's own images is a CDN's
   ordinary use.

## Two things the plan must not break

### The phone app's certificate pinning — why a separate domain

`apps/mobile/plugins/with-tls-pinning.js` pins `jeiger.com` **with `includeSubdomains`**. A
Cloudflare-proxied `cdn.jeiger.com` would present Cloudflare's certificate, and the app would refuse
every image. `<media-domain>` is not under `jeiger.com`, so it is not pinned and the pin-set does not
change. It also gives:

- **Isolation:** user uploads are served from a domain that holds no `jeiger.com` cookie or
  storage, so a file that ever slipped past the upload checks could not reach a session. This is
  the reason large sites keep media apart (`pinimg.com`, `fbcdn.net`).
- **Lighter requests:** a browser sends no `jeiger.com` cookie with an image request.

A test keeps it this way: the media host must never be added to `PINNED_HOSTS`.

### Where the new host has to be named

Only configuration. URLs are built from `CDN_BASE_URL` when read (`StorageService.publicUrl`), and
no table stores one, so nothing in the database changes.

- `hosts.cdn` in `values-prod.yaml`, plus a staging host (e.g. `img-staging.<media-domain>`) in
  `values-staging.yaml`.
- That one value feeds `CDN_BASE_URL` (api) and `NEXT_PUBLIC_CDN_URL` (the three web apps, whose CSP
  `img-src` and `next/image` `remotePatterns` are derived from it). The web images are built per
  environment (`docs/RELEASE.md`), so a new value means a new web build.
- The mobile app's CDN setting, if it names one.

### Deleted photos (`AUTH-6` erasure, moderation removals)

Erasure deletes the object from `media-public`, but Cloudflare and browsers may still hold a copy.
So:

- **Now:** `max-age=86400`. A deleted photo is gone from every cache within a day. The keys contain
  the media id and never change, so a longer life would be safe for caching but not for erasure.
- **Follow-up task:** when media is deleted or unpublished, the API purges its URLs through
  Cloudflare's purge-by-URL API. That needs a token scoped to `Zone:Cache Purge`, sealed like the
  DNS token. After that the TTL can rise to a year.

## Rollout (who does what)

| #   | Step                                                                                                                                                                                                                 | Who                        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 0   | ✅ `brisrania.com` registered at Cloudflare (2026-10-18). Add `CAA 0 issue "letsencrypt.org"` and the `iodef` line; SSL/TLS **Full (strict)**; edit the existing DNS-01 token to add this zone (DNS:Edit, Zone:Read) | owner (Cloudflare console) |
| 1   | ✅ Code (this branch)                                                                                                                                                                                                | local Claude (PR)          |
| 2   | Review the PR, `VERDICT`                                                                                                                                                                                             | prod operator              |
| 3   | Cluster, once per cluster: `03-apply-cluster-config.sh` (the four NetworkPolicies), then `ACME_EMAIL=… DNS01_ZONE=jeiger.com DNS01_EXTRA_ZONES=brisrania.com ./05-apply-issuers.sh`                                  | owner via prod operator    |
| 4   | Data plane, per environment: `infra/k8s/data/02-deploy.sh staging --skip-opensearch` (re-runs the provision Job; read its log for `media-public reads media/* anonymously`)                                          | owner via prod operator    |
| 5   | Staging release with the tag; wait for `media-origin-tls` to be Ready; then the `img-staging` `A` records, **proxied**, and the cache rule                                                                           | prod operator, then owner  |
| 6   | Verify staging (below), then steps 4–5 for prod with `img`                                                                                                                                                           | prod operator, then owner  |
| 7   | The storage-diet backfill (TASK-117f), the launch catalogue seed, then `masonry_home_v2` on                                                                                                                          | owner via prod operator    |

The records are created **after** the certificate, not before: DNS-01 needs no `A` record, and a
proxied record in front of an origin with no valid certificate answers 526 under Full (strict).

## How we know it works (acceptance)

- `curl -I https://img.<media-domain>/<a published variant key>` from outside answers `200`,
  `content-type: image/webp`, `cf-cache-status` present, and the second request answers `HIT`.
- A key under `media-private` (through the same host) answers `404`; a bucket listing (`/`)
  answers `404`; a `PUT` or `DELETE` answers `405`.
- A direct unsigned `GET` to MinIO from outside the cluster still does not connect.
- The API's boot log still says `Bucket "media-private" is private`.
- jeiger.com in a browser shows the masonry with photos, and the browser's CSP report shows no
  `img-src` violation.
- The phone app loads the feed's photos with its pin-set unchanged, and an image request sends no
  `jeiger.com` cookie.

## Rollback

Each step reverses on its own. Grey-cloud or delete the `img` record, and photos stop loading (today's
state); nothing else changes. Remove the `media-origin` release values. Put `anonymous none` back on
`media-public` with the provision job.

**One step does not reverse:** turning on `media.publish_moves_variants` (TASK-117f). After it, and
after the storage diet removes the private copies of published photos, no release older than the
one carrying TASK-117f may be rolled back to: such a pod would delete a photo's only copy when it
unpublishes it. It stays off until the owner accepts that in writing
(`docs/launch-catalogue/RUNBOOK.md`, "The move, and the rollback floor it sets").

## Decisions needed from the owner

1. ~~Pinning: carve-out or a separate media domain?~~ **Decided 2026-10-18: separate domain,
   `brisrania.com`.**
2. ~~Origin lock~~ **Decided 2026-10-18: on**, Cloudflare's ranges fetched 2026-10-18, enforced by
   `media-origin` itself (see Part 1).
3. ~~Cache life~~ **Decided 2026-10-18: one day** until the purge follow-up exists.
4. ~~Storage size~~ **Decided 2026-10-18:** TASK-117f (storage diet, built) stores a photo once,
   ~0.65 MB, so the 300 GB volume holds ~460,000; past that, IDrive e2 (TASK-117g). A published
   photo then lives in `media-public` alone, which is the bucket this plan serves.
