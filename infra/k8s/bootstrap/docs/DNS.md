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
| `jeiger.com`          | `A` × n | node-1 … node-n | `web-consumer`         | HTTP-01     |
| `www.jeiger.com`      | `CNAME` | `jeiger.com`    | redirect to the apex   | HTTP-01     |
| `api.jeiger.com`      | `A` × n | node-1 … node-n | `api-core`             | HTTP-01     |
| `business.jeiger.com` | `A` × n | node-1 … node-n | `web-business`         | HTTP-01     |
| `admin.jeiger.com`    | `A` × n | node-1 … node-n | `web-admin`            | HTTP-01     |
| `game.jeiger.com`     | `A` × n | node-1 … node-n | `colyseus` — WebSocket | HTTP-01     |

`game.jeiger.com` is the only host with behaviour the DNS has to respect: a
Colyseus room is a long-lived WebSocket bound to one pod, held together by the
`jeiger_room` cookie the ingress sets. Round-robin across node addresses is fine —
the cookie survives reconnecting to a different node, because the controller on
every node routes it to the same pod.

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
first HTTP-01 issuance is the step that punishes a stale record: Let's Encrypt's
production endpoint allows 5 duplicate certificates per week per hostname, and a
failed challenge against an old address burns one. Hence:

1. Create the records, wait for them to resolve from outside your own network
   (`dig +short api.jeiger.com @1.1.1.1`, not your resolver's cache).
2. Issue against **`letsencrypt-staging`** first — untrusted chain, effectively no
   rate limit. This is what catches a missing record, a firewall rule, and a
   redirect loop.
3. Only then switch that host's Ingress to `letsencrypt-prod`.

A week with no certificate on a live host is not a recoverable mistake, and step 2
is what makes it impossible.

## Not yet answered

- **Where `jeiger.com` is registered.** `31-cluster-issuer-dns01.yaml.tmpl` is
  written for Cloudflare because a token there can be scoped to
  `Zone:DNS:Edit` on one zone; cert-manager also has in-tree solvers for Route53,
  CloudDNS, AzureDNS, ACME-DNS and RFC2136, and only the `cloudflare:` block
  changes. PRD §12 carries this.
- **Whether staging is public at all.** The records above assume it is reachable;
  DNS-01 means it does not have to be.
