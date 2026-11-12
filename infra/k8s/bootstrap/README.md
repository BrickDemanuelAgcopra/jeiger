# `infra/k8s/bootstrap`

**P36 · TASK-036** · PDD §16 · CLAUDE.md (Kubernetes, VPS UFW) · ADR-006, ADR-007, ADR-043

Bare Contabo VPS hosts to a cluster P37 can put StatefulSets on and P38 can
`helm install` into. Six scripts, run in order, each safe to run again.

Nothing in this directory deploys the application. The deployables in PDD §16 are
P38's Helm charts; the data stores are P37's.

## What it ends up with

|             |                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Hosts       | non-root sudo user, SSH keys only, fail2ban, unattended security upgrades, UFW                                                 |
| Cluster     | k3s `v1.36.4+k3s1`, Traefik and ServiceLB disabled, Secrets encrypted at rest, embedded etcd with ≥3 servers                   |
| Ingress     | NGINX Ingress Controller `5.6.1` (NGINX Inc.), DaemonSet on every node's `:80`/`:443`, WebSocket + sticky cookies for Colyseus |
| TLS         | cert-manager `v1.21.2`, Let's Encrypt HTTP-01, DNS-01 wildcard optional                                                        |
| Secrets     | Sealed Secrets `v0.40.0` + `kubeseal`, and `seal.sh`                                                                           |
| Namespaces  | `prod`, `staging`, `prod-data`, `staging-data`, `prod-restore`, `staging-restore`, `nginx-ingress`, `cert-manager`, `keda`     |
| Guardrails  | default-deny NetworkPolicies, ResourceQuotas, LimitRanges, Pod Security Standards `restricted`                                 |
| Metrics     | k3s's bundled metrics-server, asserted rather than reinstalled                                                                 |
| Autoscaling | KEDA `2.20.2`, with its operator restricted to Secrets in its own namespace (P38, ADR-045)                                     |

Every version and checksum is in **`versions.env`** and nowhere else.

> **The ingress controller is not `ingress-nginx`.** That project is archived and
> past end-of-life — no releases, no bugfixes, no security fixes — and its own
> README says not to deploy it. This installs the maintained NGINX Inc. controller,
> which keeps PDD §16's "NGINX ingress with cert-manager" true and keeps the plain
> `Ingress` resource, so P38 is unaffected beyond the annotation _names_. **ADR-043**
> has the argument, and the annotation translation P38 needs.

## Prerequisites

- Debian 12+ or Ubuntu 24.04+ on each host, reachable as root for the first script.
- An SSH public key, and the CIDR you will administer from.
- Contabo private networking attached, and each host's private address.
- For TLS: the DNS records in [`docs/DNS.md`](docs/DNS.md), resolving publicly.
- `curl`, `tar`, `sha256sum`, `systemctl`. Helm and `kubeseal` are installed for you.

## Run order

```sh
# --- on every host, as root -------------------------------------------------
ADMIN_USER=jeiger \
ADMIN_SSH_KEY="$(cat ~/.ssh/id_ed25519.pub)" \
ADMIN_SSH_CIDR=203.0.113.4/32 \
PRIVATE_CIDR=10.0.0.0/24 \
  sudo -E ./01-harden-vps.sh
# Verify SSH as the new user BEFORE closing your session. The script says how.

# --- the first server -------------------------------------------------------
K3S_ROLE=server-init PRIVATE_IP=10.0.0.11 PUBLIC_IP=203.0.113.11 \
K3S_SERVER_COUNT=3 TLS_SAN=api.jeiger.com \
  sudo -E ./02-install-k3s.sh
# It prints the K3S_URL and where to read K3S_TOKEN.

# --- every other server, then every agent -----------------------------------
K3S_ROLE=server-join PRIVATE_IP=10.0.0.12 PUBLIC_IP=203.0.113.12 \
K3S_SERVER_COUNT=3 K3S_URL=https://10.0.0.11:6443 K3S_TOKEN=… \
  sudo -E ./02-install-k3s.sh

K3S_ROLE=agent PRIVATE_IP=10.0.0.21 PUBLIC_IP=203.0.113.21 \
K3S_URL=https://10.0.0.11:6443 K3S_TOKEN=… \
  sudo -E ./02-install-k3s.sh

# --- once, on the first server ----------------------------------------------
sudo ./03-apply-cluster-config.sh            # namespaces, PSS, quotas, netpols
sudo ./04-install-addons.sh                  # helm, ingress, cert-manager, sealed-secrets, KEDA
sudo ACME_EMAIL=ops@jeiger.com ./05-apply-issuers.sh
sudo ./06-verify.sh | tee evidence/acceptance.txt

# --- once more, when the release pipeline needs to reach this cluster --------
CI_GITHUB_REPOSITORY=<owner>/<repo> sudo -E ./07-ci-access.sh
./07-ci-access.sh --verify
```

`03` before `04` is load-bearing: a namespace Helm creates with
`--create-namespace` arrives with **no** Pod Security labels, and labelling it
afterwards does not re-admit the pods already running in it. `05` after `04` because
a `ClusterIssuer` is a cert-manager CRD. `07` last, because its ClusterRole names
KEDA's `clustertriggerauthentications` and the two environment namespaces have to
exist — and because a cluster nobody can deploy to is still a working cluster,
while the reverse is not. It restarts k3s (the API server reads its
authentication config only at startup), so it is a deliberate step rather than
part of the first pass. `docs/RELEASE.md` — One-time setup — is the rest of it.

### Inventory variables

| Variable               | Used by | Notes                                                                                        |
| ---------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `HOST_MODE`            | 01, 06  | `contabo` (default) or `ec2`: no UFW, no SSH work (01); exactly one node (06).               |
| `EC2_SSH`              | 01      | `1` with `HOST_MODE=ec2`: sections 1–3 (user, sshd, fail2ban) as on Contabo, q1346 fallback. |
| `DATA_VOLUME_ID`       | 00      | The EBS data volume's id (`vol-…`); found by its `by-id` link, never by device name.         |
| `DATA_VOLUME_SIZE_GIB` | 00      | Default 200; how 00 finds the volume when no id is given.                                    |
| `EXPECT_EXTERNAL_IP`   | 06      | With `HOST_MODE=ec2`: the Elastic IP the node must carry as its ExternalIP.                  |
| `ADMIN_USER`           | 01      | The non-root sudo account. Becomes `AllowUsers` in sshd.                                     |
| `ADMIN_SSH_KEY`        | 01      | One public key, verbatim. Added to `authorized_keys` before password auth is turned off.     |
| `ADMIN_SSH_CIDR`       | 01      | The **only** source allowed to reach SSH. See "About UFW" below.                             |
| `PRIVATE_CIDR`         | 01      | The Contabo private network. Scopes every node-to-node rule, and is excluded from fail2ban.  |
| `SSH_PORT`             | 01      | Default 22.                                                                                  |
| `PRIVATE_IP`           | 02      | This host's private address.                                                                 |
| `PUBLIC_IP`            | 02      | Optional; becomes `--node-external-ip` and a TLS SAN (servers advertise `PRIVATE_IP`).       |
| `PRIVATE_IFACE`        | 02      | Derived from `PRIVATE_IP`; set it if detection fails.                                        |
| `K3S_ROLE`             | 02      | `server-init`, `server-join`, `agent`, or `server-single` (EC2: one server, etcd, no token). |
| `K3S_SERVER_COUNT`     | 02      | `--cluster-init` (embedded etcd) only when ≥3.                                               |
| `K3S_URL`, `K3S_TOKEN` | 02      | For joining. The token is a credential — SSH or the provider console, never a commit.        |
| `TLS_SAN`              | 02      | The hostname operators and CI will put in their kubeconfig.                                  |
| `ACME_EMAIL`           | 05      | Let's Encrypt expiry notices go here. No default, deliberately.                              |
| `DNS01_ZONE`           | 05      | Set to add the wildcard DNS-01 issuer. Needs the sealed Cloudflare token first.              |
| `BOOTSTRAP_ASSUME_YES` | 01      | Skips the one confirmation prompt. For automation only.                                      |

## EC2 single server (ADR-178)

One host, `jeiger-prod-1` (`us-east-2`, private `172.31.6.139`, Elastic IP `3.14.206.214`), reached through
Session Manager (`docs/ops/AWS-SETUP.md` step 11), port 22 closed (q1346). No UFW: the security group is the
firewall. No join token: one server, embedded etcd with one member. `/var/lib/rancher` is the 200 GiB data
volume, mounted before k3s exists. Run as root (`sudo -i`), from `main` at a commit that carries this section:

```sh
# --- the repository (internal: a fine-grained token, Contents read-only, as the git password) ---
apt-get update -qq && apt-get install -y -qq git
git clone https://github.com/BrickDemanuelAgcopra/jeiger.git /root/jeiger
cd /root/jeiger/infra/k8s/bootstrap

# --- host ----------------------------------------------------------------------------------------
./00-ec2-data-volume.sh            # finds the one 200 GiB EBS disk; or DATA_VOLUME_ID=vol-... first
HOST_MODE=ec2 ./01-harden-vps.sh

# --- k3s -----------------------------------------------------------------------------------------
K3S_ROLE=server-single PRIVATE_IP=172.31.6.139 PUBLIC_IP=3.14.206.214 TLS_SAN=k8s.jeiger.com ./02-install-k3s.sh
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

# --- cluster -------------------------------------------------------------------------------------
HOST_MODE=ec2 ./03-apply-cluster-config.sh   # CoreDNS at 1 replica, no PDB
./04-install-addons.sh
# The Contabo sealing keys, so every committed SealedSecret decrypts (docs/SEALED-SECRETS.md,
# "Restoring it into a rebuilt cluster"). No SSH reaches this host, so the keys cross as one pasted line:
#   on jeiger-2 (SSH as before):  sudo k3s kubectl -n kube-system get secret \
#     -l sealedsecrets.bitnami.com/sealed-secrets-key -o yaml | gzip -9 | base64 -w0; echo
#   (no `=active`: every rotated key, or older SealedSecrets stay sealed). Copy that one line, then here:
read -r -s KEYS_B64 && printf '%s' "$KEYS_B64" | base64 -d | gunzip > /root/sealed-secrets-key.backup.yaml \
  && unset KEYS_B64 && grep -c 'kind: Secret' /root/sealed-secrets-key.backup.yaml   # paste, Enter; prints the key count
kubectl apply -f /root/sealed-secrets-key.backup.yaml && shred -u /root/sealed-secrets-key.backup.yaml
kubectl -n kube-system rollout restart deployment/sealed-secrets-controller
kubectl -n kube-system rollout status deployment/sealed-secrets-controller
kubectl apply -f ../secrets/cert-manager/cloudflare-api-token.sealedsecret.yaml
ACME_EMAIL=ops@jeiger.com DNS01_ZONE=jeiger.com DNS01_EXTRA_ZONES=brisrania.com ./05-apply-issuers.sh
HOST_MODE=ec2 EXPECT_EXTERNAL_IP=3.14.206.214 ./06-verify.sh | tee evidence/acceptance-ec2.txt
CI_GITHUB_REPOSITORY=BrickDemanuelAgcopra/jeiger CI_GITHUB_REPOSITORY_ID=1412167711 ./07-ci-access.sh
CI_GITHUB_REPOSITORY=BrickDemanuelAgcopra/jeiger ./07-ci-access.sh --verify
```

`08-etcd-metrics.sh` is not needed (02 sets `--etcd-expose-metrics`). `01` without `HOST_MODE=ec2` would
reset and enable UFW and require the SSH variables; `02` refuses `server-single` while `/var/lib/rancher` is
not a mount point, and `00` refuses a volume that carries any signature other than its own `jeiger-data`
ext4 (a re-run, or a volume restored from a snapshot, is mounted as it is).

## Re-running

Every script checks its own end state and prints what it skipped, so a re-run after
editing one file changes only what that file governs. Two behaviours are worth
knowing:

- **`02` leaves an installed k3s alone** at the pinned version. Re-running the
  upstream installer with different flags rewrites the systemd unit and restarts
  the node, which on a server is a control-plane bounce. `K3S_FORCE_REINSTALL=1`
  overrides.
- **`01` validates before it commits.** The sudoers entry goes through `visudo -c`
  and the sshd drop-in through `sshd -t`; a config that does not validate is removed
  and the service is left untouched. It also refuses to disable password
  authentication while `authorized_keys` is empty.

Manifests are applied with server-side apply and a stable field manager, so a second
run is a no-op and a genuine conflict is an error rather than a silent overwrite.

## About "UFW: only 80/443 open"

CLAUDE.md says the VPS firewall opens only 80 and 443. Taken literally that closes
SSH, and a node you cannot reach is a node you cannot operate — the first `kubectl`
needs the kubeconfig off the host. So **SSH is open to `ADMIN_SSH_CIDR` and to
nothing else**: the rule as implemented is "only 80/443 are open _to the internet_",
which is the constraint the sentence protects. `01-harden-vps.sh` refuses to run
without a CIDR rather than quietly opening 22 to the world, and
`ADMIN_SSH_CIDR=0.0.0.0/0` is possible but asks first and says what it costs.
PRD §12 carries the wording question.

The resulting rule set, and why each line is scoped the way it is:

| Port       | Proto | From             | Why                                                       |
| ---------- | ----- | ---------------- | --------------------------------------------------------- |
| 80         | tcp   | anywhere         | The ingress controller. ACME HTTP-01 needs it too.        |
| 443        | tcp   | anywhere         | The ingress controller.                                   |
| `SSH_PORT` | tcp   | `ADMIN_SSH_CIDR` | Operators.                                                |
| `SSH_PORT` | tcp   | anywhere         | **Only with `SSH_FROM_ANYWHERE=1`** (prod fleet), below.  |
| 6443       | tcp   | `PRIVATE_CIDR`   | The Kubernetes API, between nodes.                        |
| 6443       | tcp   | anywhere         | **Added by `07-ci-access.sh`** — see below.               |
| 10250      | tcp   | `PRIVATE_CIDR`   | The kubelet, which can exec into any pod on the node.     |
| 8472       | udp   | `PRIVATE_CIDR`   | Flannel VXLAN — all pod-to-pod traffic between nodes.     |
| 2379–2380  | tcp   | `PRIVATE_CIDR`   | Embedded etcd, which holds every Secret in the cluster.   |
| 9100       | tcp   | `PRIVATE_CIDR`   | node-exporter, for Prometheus on another node (below).    |
| 2381       | tcp   | `PRIVATE_CIDR`   | etcd's metrics listener (`08-etcd-metrics.sh`), likewise. |
| any        | any   | `10.42.0.0/16`   | Pod CIDR.                                                 |
| any        | any   | `10.43.0.0/16`   | Service CIDR.                                             |

**9100 and 2381 are separate from the pod CIDR rule** even though Prometheus is
a pod. A pod's packet to another node's IP is masqueraded by flannel
(`-s 10.42.0.0/16 ! -d 224.0.0.0/4 -j MASQUERADE`), so it arrives from the
scraping node's private address, and the pod-CIDR rule never sees it. Their
absence showed up at the first prod install (TASK-108z) as node-exporter and
etcd DOWN on every node except Prometheus's own, with `[UFW BLOCK] SRC=10.0.0.2
DPT=9100` / `DPT=2381` in `journalctl -k`.

Default `deny incoming`, `deny routed`, `allow outgoing`. The captured output is
[`evidence/ufw-status.redacted.txt`](evidence/ufw-status.redacted.txt) — taken
before `07-ci-access.sh` existed, so it shows 6443 on the private CIDR only.

**SSH from anywhere is the owner's decision, and the production fleet runs it.** It was hand-added on
2026-10-14 and recorded on 2026-10-16 as `SSH_FROM_ANYWHERE=1`, which keeps the `ADMIN_SSH_CIDR` rule and
adds `ufw allow 22/tcp comment 'ssh (anywhere, keys only)'` (v4 and v6). The reason: the owner reaches the
nodes from more than one network, and a home address changes. A node that stops answering SSH can only be
reached through Contabo's web console. What still holds: keys only, no root login, no passwords or
keyboard-interactive (section 2), and fail2ban's sshd jail (section 3). The cost is that every scanner on
the internet reaches sshd, so a pre-auth sshd vulnerability would be exposed; unattended-upgrades is what
answers that. To revert: `ufw delete allow 22/tcp` on each node, after confirming each `ADMIN_SSH_CIDR` rule
is present. The drift the 2026-10-16 capture shows is listed in its header.

**The second 6443 rule is P39's, and it is a real amendment rather than a
clarification.** The release pipeline runs on GitHub-hosted runners, which have
no stable egress addresses: `api.github.com/meta` lists 6 980 CIDRs under
`actions` and rewrites them regularly. That is not an allow-list, it is a
nightly job maintaining seven thousand firewall rules — and the day it lags,
releases fail with a timeout that reads exactly like a broken cluster.

So the control plane **is** on the internet, defended by what defends every
managed Kubernetes public endpoint: anonymous authentication off, an OIDC
authenticator that admits one repository's `deploy.yml` and nothing else,
RBAC that reaches one namespace's workloads, and a pinned k3s. ADR-046 §3 has
the alternative that was considered and rejected (TLS passthrough on 443, which
would have kept the sentence literally true and silently changed the client IP
every rate limit keys on). PRD §12 question 201 keeps the better answer open: a
self-hosted runner inside the cluster, or a WireGuard path, removes the exposure
entirely.

## Files

| Path                                           | What it is                                                                                                                                                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `versions.env`                                 | Every pin and checksum. The only place a version appears.                                                                                                                                                                                                     |
| `lib/common.sh`                                | Logging, `require_*`, checksum verification, `retry`, server-side apply, `helm upgrade --install`.                                                                                                                                                            |
| `00-ec2-data-volume.sh`                        | EC2 only (ADR-178): formats the blank 200 GiB data volume ext4, mounts it at `/var/lib/rancher` by UUID with `nofail`, and makes `k3s.service` require the mount. Before 02.                                                                                  |
| `01-harden-vps.sh`                             | User, SSH, fail2ban, unattended-upgrades, kernel settings, no hourly or daily cron job that drops the page cache or trims the disk (TASK-108z), UFW.                                                                                                          |
| `02-install-k3s.sh`                            | k3s as `server-init` / `server-join` / `agent`.                                                                                                                                                                                                               |
| `03-apply-cluster-config.sh`                   | `manifests/00`–`20`: namespaces, PSS, quotas, NetworkPolicies.                                                                                                                                                                                                |
| `04-install-addons.sh`                         | Helm, the three charts, `kubeseal`, the metrics-server assertion.                                                                                                                                                                                             |
| `05-apply-issuers.sh`                          | `ClusterIssuer`s. `--local` for the local CA instead.                                                                                                                                                                                                         |
| `06-verify.sh`                                 | The acceptance checks. `--cleanup` removes what they created.                                                                                                                                                                                                 |
| `07-ci-access.sh`                              | The release pipeline's identity: the API server's GitHub JWT authenticator and one Role per environment. `--verify` runs the authorisation matrix; `--local` targets the k3s-in-Docker cluster.                                                               |
| `08-etcd-metrics.sh`                           | Embedded etcd's metrics on the node's private address (`etcd-expose-metrics`, a `config.yaml.d` drop-in) for the kubeEtcd scrape, one server at a time; refuses unless all three are Ready and this member has a leader. `--verify` is read-only (TASK-108z). |
| `09-node-patching.sh`                          | Drained, staggered security patching (TASK-232): apt only downloads; `node-patch/jeiger-node-patch.sh` applies on a weekday per server behind a cluster lock, then reboots, uncordons and waits for every StatefulSet. Run once per server with `sudo`.       |
| `seal.sh`                                      | `kubeseal`, wrapped so the three easy mistakes are not available.                                                                                                                                                                                             |
| `manifests/00-namespaces.yaml`                 | Nine namespaces, the `jeiger.com/*` selectors, the PSS labels.                                                                                                                                                                                                |
| `manifests/40-ci-access-cluster.yaml.tmpl`     | What the deployer may do cluster-wide: read a namespace, own KEDA's `ClusterTriggerAuthentication`. Nothing else.                                                                                                                                             |
| `manifests/40-ci-access-namespace.yaml.tmpl`   | Rendered once per environment: one namespace's workloads, plus `get` on exactly two CA Secrets in `<env>-data`.                                                                                                                                               |
| `manifests/41-authentication-config.yaml.tmpl` | The API server's JWT authenticator. Pins repository, owner and repository ids, `deploy.yml`, an Environment.                                                                                                                                                  |
| `manifests/10-quotas.yaml`                     | `LimitRange` then `ResourceQuota` per namespace. Order matters.                                                                                                                                                                                               |
| `manifests/20-network-policies.yaml`           | Default-deny plus named allows. The core of the task.                                                                                                                                                                                                         |
| `manifests/30-cluster-issuers.yaml.tmpl`       | Let's Encrypt staging and production, HTTP-01.                                                                                                                                                                                                                |
| `manifests/31-cluster-issuer-dns01.yaml.tmpl`  | The wildcard DNS-01 issuer. Optional.                                                                                                                                                                                                                         |
| `manifests/90-local-ca-issuer.yaml`            | A local CA. Verification cluster only.                                                                                                                                                                                                                        |
| `manifests/91-test-ingress.yaml`               | The acceptance Ingress, carrying the real Colyseus annotations.                                                                                                                                                                                               |
| `values/*.values.yaml`                         | Helm values for the three charts.                                                                                                                                                                                                                             |
| `local/k3s-up.sh`, `local/k3s-down.sh`         | A k3s cluster in Docker, for verifying without a VPS.                                                                                                                                                                                                         |
| `docs/DNS.md`                                  | Every record, and why staging is a wildcard.                                                                                                                                                                                                                  |
| `docs/SEALED-SECRETS.md`                       | The `kubeseal` workflow, rotation, and the key backup.                                                                                                                                                                                                        |
| `docs/NODE-DOWN.md`                            | A server is down: how to tell, what Kubernetes does not heal (StatefulSet pods, a Redis replica with a cut-off journal), and the patching lock (TASK-232).                                                                                                    |
| `evidence/`                                    | Captured output. See below.                                                                                                                                                                                                                                   |

## How traffic is allowed to move

Everything selects on labels, never on an address. The namespaces carry
`jeiger.com/env` (`prod`/`staging`) and `jeiger.com/tier` (`app`/`data`/`ingress`);
P38's pods carry `jeiger.com/public: "true"` (the three web surfaces, `api-core`,
`colyseus`) and `jeiger.com/data-client: "true"` (`api-core`, `api-worker`,
`notification-worker`, `indexer`, `colyseus`).

- **`prod-data` / `staging-data`** deny ingress _and_ egress. The only way in is from
  `data-client` pods in the app namespace with the **same `env`** — which is what
  stops a `prod` pod reaching `staging-data` without any rule naming either. Out:
  DNS and their own peers. A store has nowhere else to go.
- **`prod` / `staging`** deny ingress; the ingress namespace may reach `public` pods,
  and pods may reach each other. Egress is DNS, the sibling data namespace from
  `data-client` pods, and `443`/`80`/`587`/`465` to the internet **minus every
  private range** — so a compromised pod cannot sweep the Contabo private network it
  shares with the databases, or reach a metadata endpoint.
- **`default`** has no policy, on purpose. It is what the acceptance test uses.
- **`services.loadbalancers: "0"` and `services.nodeports: "0"`** in every namespace
  closes the hole a NetworkPolicy cannot see: a `NodePort` arrives as the node's own
  traffic, and `type: LoadBalancer` next to PostgreSQL would expose it with no
  policy violated. With the quota at zero the API server refuses the Service.

Pod Security Standards enforce `restricted` everywhere **except `nginx-ingress`**.
That one is `privileged`, because `hostPort` is rejected at `baseline` as well as at
`restricted` and PSS cannot exempt a single control. The pod is restricted-compliant
in every other respect and `audit`/`warn` stay at `baseline`, so the deviation keeps
announcing itself — exactly one warning, naming hostPorts 80 and 443. A second
warning is a regression. [`evidence/pss-hostport.txt`](evidence/pss-hostport.txt) is
the measurement, and `00-namespaces.yaml` has the reasoning.

## Verifying without a VPS

```sh
./local/k3s-up.sh                       # real k3s v1.36.4+k3s1, in Docker
export KUBECONFIG=$PWD/local/.kubeconfig
export JEIGER_INGRESS_HTTPS_PORT=18443

./03-apply-cluster-config.sh
./04-install-addons.sh
./05-apply-issuers.sh --local           # a local CA; Let's Encrypt cannot reach here
./06-verify.sh --local | tee evidence/acceptance.txt
./local/k3s-down.sh
```

k3s-in-Docker rather than Docker Desktop's Kubernetes for one reason: k3s ships a
NetworkPolicy controller and Docker Desktop's CNI **ignores NetworkPolicy
completely**. On that cluster every manifest here would apply, report healthy, and
allow the traffic — a green run proving nothing. The local cluster also passes the
same `--disable` and `--secrets-encryption` flags `02-install-k3s.sh` does, so what
is verified is what ships.

## Evidence

| File                               | What it is                                                                                                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evidence/acceptance.txt`          | `06-verify.sh --local`: nodes Ready, PSS and quotas, add-ons, a TLS Ingress serving 200 with the sticky cookie set, the NetworkPolicy denial in both directions. |
| `evidence/pss-hostport.txt`        | The three-level PSS probe behind the `privileged` label on `nginx-ingress`.                                                                                      |
| `evidence/ufw-status.redacted.txt` | `ufw status verbose` for the rule set `01-harden-vps.sh` applies, addresses redacted.                                                                            |

**What is not proven, and is not claimed anywhere:**

- **Embedded etcd across three servers.** The local cluster is one node, so
  `--cluster-init` is reviewed rather than executed.
- **ACME.** Neither HTTP-01 nor DNS-01 has issued, because no public DNS name points
  at the verification cluster. What is exercised is cert-manager → `Secret` → NGINX
  serving it, which is the part the cluster controls.
- **UFW on a real host, and the hostPorts answering from the internet.** The rule
  set was applied and captured in a container with its own network namespace, not on
  a Contabo VPS.

All three are the P36 prerequisite `docs/IMPLEMENTATION_PLAN.md` §0.4 already names —
"Contabo VPS SSH + domain DNS" — and they close in **P41**, the first real staging
release, not here.
