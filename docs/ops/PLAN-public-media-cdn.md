# Plan — public media on jeiger.com (TASK-117e)

**Status:** draft for the owner and the prod operator, 2026-10-18. Nothing here is applied.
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
browser / app ──https──▶ Cloudflare edge (cache) ──https──▶ ingress (cdn.jeiger.com)
                                                              │
                                                              ▼
                                               media-origin (nginx, read-only, 2 pods)
                                                              │  GET/HEAD only, /media/** only
                                                              ▼
                                               MinIO  media-public  (GetObject only)
```

### Part 1 — a read-only origin inside the cluster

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
4. **Ingress `cdn.jeiger.com` → `media-origin`.** The certificate is issued by
   `letsencrypt-dns01`, like every other host, with the stable key.

### Part 2 — Cloudflare in front

1. **DNS:** `cdn` gets `A` × node-1…n, as every host does, but **proxied (orange cloud) for this
   host only**.
   - Every other host stays "DNS only". `DNS.md` gives two reasons: the per-IP throttles must see
     client IPs, and TLS must end in the cluster.
   - Neither reason applies to a static, unauthenticated image host, which has no throttle and no
     session.
2. **SSL/TLS: Full (strict).** Cloudflare connects to the origin over HTTPS and checks its
   Let's Encrypt certificate. This zone setting only affects proxied hosts, which is `cdn` alone.
3. **A cache rule** for `cdn.jeiger.com`: cache everything, and respect the origin's
   `Cache-Control`.
4. **Optional:** the `cdn` Ingress admits only Cloudflare's published IP ranges, so nobody bypasses
   the cache to load the nodes directly.
5. **Cost:** Cloudflare's free plan. Serving the site's own images is a CDN's ordinary use.

## Two things the plan must not break

### The phone app's certificate pinning

`apps/mobile/plugins/with-tls-pinning.js` pins `jeiger.com` **with `includeSubdomains`**, so
`cdn.jeiger.com` is pinned. Behind Cloudflare it would present Cloudflare's certificate, and the app
would refuse every image. The apps are not in the stores yet (TASK-110 is open), so either fix costs
no shipped build:

- **(a) Recommended:** carve `cdn.jeiger.com` out of the pin-set. Android gets a more specific
  `<domain-config>` with no `<pin-set>`; iOS gets its own ATS domain entry with no pins.
  - The photos are public, so pinning them protects nothing secret.
  - The API, sign-in and payments stay pinned.
  - Before relying on the precedence rule ("the most specific domain wins"), it is checked against
    Android's and Apple's documentation, and then on a device.
- **(b)** Serve media from a separate domain (for example `jeigermedia.com`, about $10 a year).
  This needs no pinning change, and no `jeiger.com` cookie can ever be sent with an image request.

### Deleted photos (`AUTH-6` erasure, moderation removals)

Erasure deletes the object from `media-public`, but Cloudflare and browsers may still hold a copy.
So:

- **Now:** `max-age=86400`. A deleted photo is gone from every cache within a day. The keys contain
  the media id and never change, so a longer life would be safe for caching but not for erasure.
- **Follow-up task:** when media is deleted or unpublished, the API purges its URLs through
  Cloudflare's purge-by-URL API. That needs a token scoped to `Zone:Cache Purge`, sealed like the
  DNS token. After that the TTL can rise to a year.

## Rollout (who does what)

| #   | Step                                                                                                             | Who                        |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 1   | Code: `provision.sh` policy, `media-origin` chart templates, NetworkPolicy, Ingress, mobile pin carve-out, tests | local Claude (PR)          |
| 2   | Review the PR, `VERDICT`                                                                                         | prod operator              |
| 3   | Staging: apply the provision job, release; `cdn.staging.jeiger.com` DNS-only first, then proxied                 | owner via prod operator    |
| 4   | Cloudflare: `cdn` record (proxied), SSL Full (strict), cache rule                                                | owner (Cloudflare console) |
| 5   | Prod release with the tag                                                                                        | prod operator              |
| 6   | Verify (below), then the launch catalogue seed, then `masonry_home_v2` on                                        | owner via prod operator    |

## How we know it works (acceptance)

- `curl -I https://cdn.jeiger.com/<a published variant key>` from outside answers `200`,
  `content-type: image/webp`, `cf-cache-status` present, and the second request answers `HIT`.
- A key under `media-private` (through the same host) answers `404`; a bucket listing (`/`)
  answers `404`; a `PUT` or `DELETE` answers `405`.
- A direct unsigned `GET` to MinIO from outside the cluster still does not connect.
- The API's boot log still says `Bucket "media-private" is private`.
- jeiger.com in a browser shows the masonry with photos, and the browser's CSP report shows no
  `img-src` violation.
- An Android build with the carve-out loads the feed's photos while `api.jeiger.com` stays pinned:
  a proxy with a foreign certificate is refused for the API and accepted for nothing else.

## Rollback

Each step reverses on its own. Grey-cloud or delete the `cdn` record, and photos stop loading (today's
state); nothing else changes. Remove the `media-origin` release values. Put `anonymous none` back on
`media-public` with the provision job.

## Decisions needed from the owner

1. **Pinning:** (a) carve `cdn.jeiger.com` out (recommended), or (b) a separate media domain?
2. **Origin lock:** admit only Cloudflare's IP ranges on the `cdn` Ingress? Recommended: yes.
3. **Cache life:** start at one day until the purge follow-up exists? Recommended: yes.
