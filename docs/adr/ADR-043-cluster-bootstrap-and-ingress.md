# ADR-043 — The ingress controller is NGINX Inc.'s, not `ingress-nginx`, and five other bootstrap decisions

- **Status:** Accepted
- **Date:** 2026-09-12
- **Task:** P36 · TASK-036
- **Refs:** PDD §16 · CLAUDE.md (Kubernetes, VPS UFW) · ADR-006 (superseded in part) · ADR-007
- **Supersedes:** the ingress half of ADR-006

## Context

P36 writes `infra/k8s/bootstrap/`: bare Contabo hosts to a cluster P37 can put
StatefulSets on and P38 can `helm install` into. Five of the six decisions below are
ordinary. The first is not optional.

**`kubernetes/ingress-nginx` is archived and past end-of-life.** Its README states
that best-effort maintenance ended in March 2026 and that afterwards there would be
"no further releases, no bugfixes, and no updates to resolve any security
vulnerabilities that may be discovered", and adds: "If you are not already using
ingress-nginx, you should not be deploying it as it is not being developed." Its
announced successor, `kubernetes-sigs/ingate`, is archived too. Last supported
version v1.15.1.

That component is named by the P36 task prompt, by **PDD §16** ("NGINX ingress with
cert-manager") and by **ADR-006** ("Traefik is disabled at install time;
**ingress-nginx** is installed instead"). It would terminate TLS for every
production request. Installing it would break two CLAUDE.md rules at once — "install
anything but the latest stable" is an absolute prohibition, and "no unresolved
high/critical advisories" is unsatisfiable for software that will never be patched
again.

## Decision

### 1. Install `nginx/kubernetes-ingress` v5.6.1 (chart 2.7.1), from NGINX Inc.

F5/NGINX's own controller: Apache-2.0, actively maintained, and still NGINX — so
PDD §16's sentence stays literally true and needs a pointer rather than a rewrite.
It keeps the **`Ingress` resource**, which is what stops this rippling into P38's
per-host Ingresses, P39's deploys and P41's staging release. A Gateway API
implementation would have been defensible on its own merits and would have changed
all three.

The two PDD §16 Colyseus requirements were verified against the controller's source
at that tag, not assumed:

| Requirement        | Annotation                         | Evidence                                                                                                                                                                                                                                                                                          |
| ------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebSocket upgrades | `nginx.org/websocket-services`     | `internal/configs/annotations.go:716`. Comma-separated with **no spaces** — `ParseServiceList` does not trim, so `"a, b"` looks for a service named `" b"`.                                                                                                                                       |
| Sticky sessions    | `nginx.org/sticky-cookie-services` | `annotations.go:783` — the `nginx.org/` form has no NGINX Plus gate (unlike `nginx.com/health-checks`, which warns). The **OSS** template `version1/nginx.ingress.tmpl` emits `sticky cookie`, and `build/Dockerfile` builds `NGINX_OSS_VERSION=1.31.4`, above the 1.29.6 the directive requires. |

**What P38 inherits:** the annotation _names_ differ from `ingress-nginx`'s, so
every Ingress needs translating. The ones that matter:

| `ingress-nginx`                                                        | this controller                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `nginx.ingress.kubernetes.io/affinity: cookie` + `session-cookie-name` | `nginx.org/sticky-cookie-services: "serviceName=<svc> <cookie> …"` |
| (WebSocket worked with no annotation)                                  | `nginx.org/websocket-services: "<svc>"` — **required**             |
| `nginx.ingress.kubernetes.io/proxy-read-timeout`                       | `nginx.org/proxy-read-timeout`                                     |
| `nginx.ingress.kubernetes.io/ssl-redirect`                             | `nginx.org/redirect-to-https` (set globally in the values)         |
| `configuration-snippet`                                                | deliberately unavailable — `enableSnippets: false`                 |

`manifests/91-test-ingress.yaml` carries the real annotations and `06-verify.sh`
asserts the `jeiger_room` cookie appears in the response, so a future rename breaks
a check rather than a room.

### 2. The controller is a DaemonSet on host ports, and ServiceLB is disabled

There is no cloud load balancer on Contabo. A DaemonSet binding `:80`/`:443` on
every node means each public hostname is an `A` record per node, a lost node costs a
fraction of connections, and UFW needs exactly the two public ports CLAUDE.md
allows. k3s's ServiceLB is disabled at install time because klipper would contend
for the same ports.

The alternative — a `LoadBalancer` Service through ServiceLB — was rejected on a
specific consequence, not on taste: klipper-lb MASQUERADEs, so NGINX would see a
node address as every client. The per-IP throttle buckets and
`auth.otp_max_per_ip_per_hour` would collapse into one shared bucket, and that limit
**fails closed** — one busy node would lock every user out of OTP.

### 3. `nginx-ingress` is the one namespace that does not enforce PSS `restricted`

`hostPort` is rejected at **`baseline`** as well as at `restricted`, and Pod Security
Standards cannot exempt a single control — the levels are whole profiles. Measured
rather than assumed; the transcript is `evidence/pss-hostport.txt`. So that
namespace enforces `privileged`, and three things keep it honest:

- the pod spec is restricted-compliant in every other respect — non-root, no
  privilege escalation, read-only root filesystem, `RuntimeDefault` seccomp, all
  capabilities dropped except `NET_BIND_SERVICE`, which is the one capability
  `restricted` itself permits adding back;
- `audit` and `warn` stay at `baseline`, so the deviation keeps reporting itself —
  exactly one warning, naming hostPorts 80 and 443, and a second warning is a
  regression that shows up at apply time;
- `06-verify.sh` asserts the level is `privileged`, so "fixing" it to `restricted`
  fails a check instead of producing a CrashLoopBackOff nobody connects to this
  file.

`NET_BIND_SERVICE` is not optional even on unprivileged ports: the controller binary
carries `cap_net_bind_service=+ep` as a **file** capability, and `execve` of such a
binary fails outright when the capability is outside the bounding set — `exec
/nginx-ingress: operation not permitted`, which reads nothing like a capability
problem. Setting `containerPort` to 8080/8443 with the matching
`defaultHTTP(S)ListenerPort` flags was tried and does not work either: those flags
do not move the server blocks an Ingress generates, so the rendered config still
said `listen 443 ssl` while hostPort 443 forwarded to a port nothing was bound to.

### 4. Data stores get their own namespaces, and the pairing is by label

PDD §16 names `prod` and `staging`. CLAUDE.md requires that "only api/worker/game
pods reach data stores", and a NetworkPolicy can express that cheaply only if the
stores sit somewhere with its own default-deny. Hence `prod-data` and
`staging-data`, denied in **both** directions, reachable only from pods labelled
`jeiger.app/data-client: "true"` in the app namespace carrying the **same**
`jeiger.app/env` — so nothing has to name `prod` or `staging` for a cross-environment
reach to be impossible. PRD §12 carries the naming question.

Two things are deliberately belt-and-braces. App namespaces deny egress by default
and allow the internet **minus every private range**, so a compromised pod cannot
sweep the Contabo private network it shares with the databases or reach a metadata
endpoint. And `services.loadbalancers: "0"` with `services.nodeports: "0"` in every
namespace closes the hole a NetworkPolicy cannot see — a NodePort arrives as the
node's own traffic, and `type: LoadBalancer` beside PostgreSQL would expose it with
no policy violated. With the quota at zero the API server refuses the Service, which
is asserted directly in `06-verify.sh`.

### 5. Add-ons are pinned Helm charts; metrics-server is asserted, not installed

Every version and checksum lives in `versions.env` and nowhere else. Helm is
installed by the bootstrap because the NGINX Inc. v5 line ships a chart only — the
`deployments/` tree of static manifests is gone upstream — and CLAUDE.md already
specifies Helm for P38 regardless.

k3s bundles metrics-server, so `04-install-addons.sh` **asserts** it rather than
installing a second copy: two would contend for the `metrics.k8s.io` APIService, and
while they fight, `kubectl top` and every HPA see intermittent "no metrics
available", which looks like a broken autoscaler rather than a duplicated add-on.

The k3s installer is fetched from the **tag's** `install.sh`, not from
`https://get.k3s.io`, which serves `master`: a checksum pinned against master fails
on an unrelated upstream commit. Download and execution are separate steps with the
checksum between them, because `curl | sh` as root is the most dangerous line in the
repository.

### 6. `--secrets-encryption`, and `--cluster-init` only at three servers

Secrets are encrypted at rest in etcd. This is not a substitute for Sealed Secrets
(ADR-007) and does not overlap with it: ADR-007 protects the git repository, this
protects a stolen disk or an etcd backup. It cannot be enabled later without
re-encrypting every existing Secret, so it goes on at install time.

Embedded etcd is enabled only with **three or more** servers. With two, etcd loses
quorum when either member stops, which is strictly worse than the single-node SQLite
k3s uses otherwise — so the script warns and stays honest about being one node
rather than pretending to be highly available.

## Consequences

- **PDD §16 stays accurate** with a pointer to this record. The ingress is still
  NGINX with cert-manager, still sticky-session and WebSocket capable, still the
  `Ingress` resource.
- **ADR-006 is superseded in part.** Its k3s decision, its `--disable traefik` and
  its local-path storage note all stand; only "ingress-nginx is installed instead"
  is replaced.
- **P38 must translate the annotations** in the table above. Nothing else in its
  charts changes.
- **P37 inherits `restricted` on the data namespaces.** PostgreSQL, Cassandra, Redis
  and OpenSearch images have to run non-root there, or P37 amends that one label with
  its reason. It was not pre-weakened on a guess.
- **A Gateway API migration is still open.** The `Ingress` resource is not being
  extended upstream, and this controller supports Gateway API as well. Nothing here
  blocks the move; it is simply not P36's to make.
- **Three acceptance criteria are evidenced against a local k3s-in-Docker cluster**
  and the fourth is partial. `kubectl get nodes` Ready, a TLS Ingress serving 200
  with the sticky cookie set and the served certificate fingerprint matching the one
  cert-manager issued, and the NetworkPolicy denial **in both directions** — the
  allow half matters, because a cluster whose CNI ignores NetworkPolicy passes the
  deny half for the wrong reason. Not proven: embedded etcd across three servers,
  any ACME issuance (no public DNS), and UFW on a real host. Those are the P36
  prerequisite `docs/IMPLEMENTATION_PLAN.md` §0.4 already names — "Contabo VPS SSH +
  domain DNS" — and they close in P41.

## References

- `kubernetes/ingress-nginx` README, "Ingress NGINX Retirement"; repository archived,
  `kubernetes-sigs/ingate` archived.
- `nginx/kubernetes-ingress` v5.6.1 — `internal/configs/annotations.go`,
  `internal/configs/parsing_helpers.go`, `internal/configs/version1/nginx.ingress.tmpl`,
  `build/Dockerfile`, `charts/nginx-ingress/values.yaml`.
- `infra/k8s/bootstrap/README.md`, `docs/DNS.md`, `docs/SEALED-SECRETS.md`.
- `infra/k8s/bootstrap/evidence/` — `acceptance.txt`, `pss-hostport.txt`,
  `ufw-status.redacted.txt`.
- PRD §12 questions 184–188.
