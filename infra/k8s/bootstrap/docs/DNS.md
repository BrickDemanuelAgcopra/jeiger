# DNS for `jeiger.com`

P36 · TASK-036 · PDD §16 · ADR-043

Every host the platform serves, what answers it, and how its certificate is
issued. Nothing here is applied by a script — DNS lives at the registrar, and this
file is the record of what the cluster expects to find there.

## The shape of it

There is no cloud load balancer. The ingress controller runs as a DaemonSet and
binds `:80`/`:443` on **every** node (`values/nginx-ingress.values.yaml`), so each
public hostname gets one `A` record per node. A node lost to a reboot costs a
fraction of new connections rather than the site, and clients retry the next
address on their own — which is the cheapest high availability available on a VPS
fleet, and the reason UFW needs exactly two public ports open.

## Production records

`<node-1…n>` are the Contabo hosts' **public** addresses. Add an `AAAA` set
alongside each `A` set if the fleet has IPv6; the controller listens on both
unless `controller.disableIPV6` is set.

| Host                  | Type    | Value           | Serves                 | Certificate |
| --------------------- | ------- | --------------- | ---------------------- | ----------- |
| `jeiger.com`          | `A` × n | node-1 … node-n | `web-consumer`         | DNS-01      |
| `www.jeiger.com`      | `CNAME` | `jeiger.com`    | redirect to the apex   | DNS-01      |
| `api.jeiger.com`      | `A` × n | node-1 … node-n | `api-core`             | DNS-01      |
| `business.jeiger.com` | `A` × n | node-1 … node-n | `web-business`         | DNS-01      |
| `admin.jeiger.com`    | `A` × n | node-1 … node-n | `web-admin`            | DNS-01      |
| `game.jeiger.com`     | `A` × n | node-1 … node-n | `colyseus` — WebSocket | DNS-01      |

`game.jeiger.com` is the only host with behaviour the DNS has to respect: a
Colyseus room is a long-lived WebSocket bound to one pod, held together by the
`jeiger_room` cookie the ingress sets. Round-robin across node addresses is fine —
the cookie survives reconnecting to a different node, because the controller on
every node routes it to the same pod.

## Why DNS-01 everywhere (TASK-096b)

The first production bootstrap found that HTTP-01 cannot issue here. The NGINX
Inc. controller admits **one Ingress per host**, so cert-manager's separate
solver Ingress was rejected ("All hosts are taken by other resources"), and the
host's own Ingress redirected the challenge to an HTTPS listener that had no
certificate yet. Every Helm Ingress therefore names `letsencrypt-dns01`
(`manifests/31-cluster-issuer-dns01.yaml.tmpl`), which writes a TXT record
through a Cloudflare token scoped to `Zone:DNS:Edit` + `Zone:Zone:Read` on
`jeiger.com`, and never touches an Ingress. `letsencrypt-dns01-staging` is the
same solver on Let's Encrypt's staging endpoint, for `06-verify.sh` and a first
issuance on a new host. The two HTTP-01 issuers stay applied but unused.

DNS is on Cloudflare (nameservers `may`/`sonny.ns.cloudflare.com`, registrar
GoDaddy), records **DNS only** (grey cloud): the proxy would hide client IPs
from the per-IP throttles and terminate TLS outside the cluster.

## Staging

| Host                   | Type    | Value           | Serves              | Certificate     |
| ---------------------- | ------- | --------------- | ------------------- | --------------- |
| `staging.jeiger.com`   | `A` × n | node-1 … node-n | `web-consumer`      | DNS-01 wildcard |
| `*.staging.jeiger.com` | `A` × n | node-1 … node-n | every other surface | DNS-01 wildcard |

So: `api.staging.jeiger.com`, `business.staging.jeiger.com`,
`admin.staging.jeiger.com`, `game.staging.jeiger.com` — and anything P41 adds needs
no DNS change at all.

**One wildcard certificate covers all of it**, which is the reason
`manifests/31-cluster-issuer-dns01.yaml.tmpl` exists. A wildcard can only be issued
over DNS-01, and DNS-01 renews without the host being reachable from the internet.
The practical difference: staging can be closed to the public and still have a
trusted certificate, instead of six HTTP-01 challenges that each need a reachable
`:80` — or a browser warning that everybody learns to click through.

## The media domain, `brisrania.com` (TASK-117e)

Public photos are served from a zone of their own, registered at Cloudflare
(owner, 2026-10-18): the mobile app pins `jeiger.com` **with its subdomains**, and
a Cloudflare-proxied host presents Cloudflare's certificate, so a `cdn.jeiger.com`
would have broken every image in the app. It also keeps `jeiger.com`'s cookies off
every image request. `docs/ops/PLAN-public-media-cdn.md` is the plan.

| Host                        | Type    | Value           | Proxy                | Serves                   |
| --------------------------- | ------- | --------------- | -------------------- | ------------------------ |
| `img.brisrania.com`         | `A` × n | node-1 … node-n | **proxied** (orange) | `media-origin` (prod)    |
| `img-staging.brisrania.com` | `A` × n | node-1 … node-n | **proxied** (orange) | `media-origin` (staging) |

Unlike every `jeiger.com` host, these two are proxied: they are static,
unauthenticated and throttle nothing, so neither reason for "DNS only" applies.
The staging host is one label deep, like prod's, because Cloudflare's Universal
SSL covers `*.brisrania.com` and nothing deeper.

- **SSL/TLS: Full (strict)** on the zone. Cloudflare checks the origin's Let's
  Encrypt certificate, which cert-manager issues through DNS-01 like every other
  host. Create the records proxied only once that certificate exists, or the
  first requests answer 526.
- **The issuer must list the zone.** The DNS-01 solver answers only for zones in
  its `dnsZones` selector: re-run `05-apply-issuers.sh` with
  `DNS01_EXTRA_ZONES=brisrania.com`, and give the existing Cloudflare token
  `Zone:DNS:Edit` and `Zone:Zone:Read` on this zone too (editing a token's scope
  keeps its value, so nothing is re-sealed).
- **A cache rule** for both hosts: eligible for cache, edge and browser TTL
  "respect origin". The origin says `public, max-age=86400` for a photo and
  `no-store` for anything else.
- **CAA:** `brisrania.com. CAA 0 issue "letsencrypt.org"` and the `iodef` line as
  below. Cloudflare then adds its own CAs' entries for Universal SSL
  automatically; they do not appear in the dashboard, only in
  `dig brisrania.com caa +short`.
- **The origin refuses anyone but Cloudflare**, by Cloudflare's published ranges
  (`mediaOrigin.allowFrom`), so a request to a node address with this `Host`
  answers 403. Re-fetch the ranges when Cloudflare announces a change.

## CAA

Worth setting once, on the apex, and it applies to every subdomain:

```
jeiger.com.  CAA  0 issue "letsencrypt.org"
jeiger.com.  CAA  0 issuewild "letsencrypt.org"
jeiger.com.  CAA  0 iodef "mailto:<the ACME_EMAIL address>"
```

This is the only DNS record that is a security control rather than a routing
entry: without it, any public CA may be persuaded to issue for these names, and
nothing in the cluster would know. With it, the `issuewild` line is what keeps
`*.staging.jeiger.com` from being issued by somebody else.

## Mobile association files

`apps/mobile` needs `/.well-known/apple-app-site-association` and
`/.well-known/assetlinks.json` served from `https://jeiger.com` for universal
links (PRD §12 question 169, which asks which deployable serves them). Nothing is
decided here, but the DNS does not care: the apex already resolves to the cluster,
so the answer is a path rule on the apex Ingress in **P38**, pointing at whichever
service ends up holding the files. The fingerprints they contain do not exist until
there is a signed build (question 166).

## TTLs and the order to do things in

Set TTLs to **300 seconds while bootstrapping** and raise them afterwards. The
first issuance is the step that punishes a mistake: Let's Encrypt's
production endpoint allows 5 duplicate certificates per week per hostname, and a
failed challenge against an old address burns one. Hence:

1. Create the records, wait for them to resolve from outside your own network
   (`dig +short api.jeiger.com @1.1.1.1`, not your resolver's cache).
2. Issue against **`letsencrypt-dns01-staging`** first — untrusted chain,
   effectively no rate limit. This is what catches a token without the right
   scope or a zone the selector does not match.
3. Only then switch that host's Ingress to `letsencrypt-dns01`.

A week with no certificate on a live host is not a recoverable mistake, and step 2
is what makes it impossible.

## Not yet answered

- **Whether staging is public at all.** The records above assume it is reachable;
  DNS-01 means it does not have to be.
