# jeiger-ci — the self-hosted CI box (TASK-148)

`ci.yml` runs on this box by default (owner, 2026-10-22, after a ~$300 Actions charge:
≈47.8k Linux minutes in 7 days, Playwright 60%). `deploy.yml` and `operand-images.yml`
stay on GitHub-hosted runners: they hold the cluster's OIDC trust and push images, and
this box must never hold either.

|              |                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Host         | `jeiger-ci`, 109.199.124.54 (Contabo, Germany), Ubuntu 24.04, 12 vCPU, 48 GB, 387 GB                                              |
| Host 2       | `jeiger-ci-b`, 173.212.240.35 (Contabo), the same plan; `CI_HOSTNAME=jeiger-ci-b` on every command                                |
| Runners      | `jeiger-ci-1` … `-4` and `jeiger-ci-b-1` … `-4` (`<CI_HOSTNAME>-<n>`), all label `jeiger-ci` (plus `self-hosted`, `Linux`, `X64`) |
| Per instance | 10 GiB memory cap (`ci-runner-<n>.slice`, MemoryMax only), its own Docker daemon, ~3 vCPU                                         |
| Admin        | `brick` (sudo, keys only); root and password login are off                                                                        |
| Fallback     | repo variable `CI_RUNNER=hosted` sends every `ci.yml` job back to `ubuntu-24.04`                                                  |

## How an instance works

```
ci-runner@<n>.service  (User=runner, docker group)
  ├─ ci-dind-<n>     docker:dind, privileged, its own /var/lib/docker volume,
  │                  listening ONLY on a unix socket in volume ci-dind-<n>-sock
  └─ ci-runner-<n>   jeiger-ci-runner image, --network container:ci-dind-<n>,
                     DOCKER_HOST=unix:///var/run/dind/docker.sock, run.sh --once
both in ci-runner-<n>.slice (MemoryMax 10G), so a job's containers count against it
```

- **One daemon per instance.** `infra/local/docker-compose.yml` uses fixed container
  names and host ports, so two Playwright jobs on one daemon would collide. Each runner
  shares its own daemon's network namespace: a port a job publishes is on the runner's
  `localhost`, as on a hosted runner, and no other instance can see it. The daemon has
  no TCP listener (checked: `netstat` in `ci-dind-1` shows only Docker's DNS on
  127.0.0.11; instance 2's daemon is unreachable from instance 1).
- **One job per container.** Each instance registers once, keeping only its own runner
  credential (`/srv/ci-runner/<n>/.runner`, `.credentials`, `.credentials_rsaparams`,
  mode 600, mounted read-only). The runner runs `run.sh --once` and exits, and systemd
  starts a fresh container. `--disableupdate` is set, so the version is the one in
  `versions.env`.
- **Clean start.** `entrypoint.sh` removes `_work` before the listener starts. The
  job-started hook (`job-started.sh`) removes the previous job's containers, volumes
  and networks from the instance's daemon. It does not wipe `_work`, because by then
  the runner has already downloaded the job's actions there. Images and build cache are
  kept as the cache, until they pass 50 GiB / 20 GiB, and then all of them go. A size
  cap, not an age filter: `--filter until=` goes by an image's creation date.
- **A download cache that outlives the container.** Volume `ci-cache-<n>`, mounted in
  the runner container only, holds setup-node's toolcache (`RUNNER_TOOL_CACHE`) and
  Playwright's browsers (`PLAYWRIGHT_BROWSERS_PATH`), both set in the image. pnpm's store
  (`npm_config_store_dir`) is `_work/.pnpm-store`, on the checkout's own host directory:
  pnpm hard-links from the store only within one filesystem, and on the volume (another
  mount) every install copied every file. `entrypoint.sh`'s wipe keeps it and the hook
  caps it at 15 GiB. Without it every job downloaded Node, restored a whole pnpm
  store from the Actions cache (setup-node: 186 s of a Playwright job on run 39897235154) and fetched its browser again. ci.yml turns setup-node's `cache: pnpm`
  off on jeiger-ci for that reason. Only what a job downloads, never what it builds:
  `_work` and the daemon are still emptied every job. The hook empties the volume
  when it passes 15 GiB.
- **Turbo's cache, the one build output kept (TASK-148b).** `_work/.turbo-cache`,
  kept by `entrypoint.sh`'s wipe beside the store and named by ci.yml's `TURBO_CACHE_DIR`
  on a pull request only (not by the image, so a workflow that predates the rule, main's
  until TASK-148b merged, never finds it warm), so a pull request's job replays a package's lint, typecheck, unit test or build
  that an earlier pull request's job on the same instance ran from the same inputs. Only
  a pull request reads or writes it: ci.yml sets `TURBO_CACHE=local:,remote:` (no cache)
  on every other event, so a push, the nightly run and a dispatched run (the one a tag
  cites) run every task cold. turbo evicts past `TURBO_CACHE_MAX_SIZE` (10GB, the image); the hook
  empties it past 15 GiB. Each instance has its own, and an instance runs one job at a
  time, so nothing writes it concurrently. An entry is whatever an earlier job wrote:
  only people who can push a branch run jobs here (no fork runs), and the worst a
  planted entry can do is turn a pull request green that the cold runs then refuse.
- **Passwordless sudo inside the runner container only**, because the Playwright job
  runs `playwright install --with-deps` as it would on a hosted runner. On the host,
  `runner` has the docker group and nothing else (no sudo, no SSH, `nologin`).
  Docker-group membership is root-equivalent on the host anyway: the VM is the boundary,
  not the user.
- **No token ever stored.** The registration token is used once, from stdin. The
  runner reads `ACTIONS_RUNNER_INPUT_TOKEN` and clears it from its own environment.
  There is no Administration:write credential on the box, which is why instances are
  registered once rather than with `--ephemeral`: an ephemeral runner needs a fresh
  token after every job, and minting one needs exactly that credential.

## What the box is not

No production secret, no kubeconfig, no OIDC trust, no route to `jeiger-1` or the
cluster. Nothing in this directory creates one, and `ci.yml`'s jobs receive none:
`deploy.yml` is the only workflow that reaches the cluster, and it stays GitHub-hosted
(a test in `apps/api/test/infra/workflows.test.ts` fails if it names `jeiger-ci`).
Fork pull requests do not run workflows here (internal repository,
`run_workflows_from_fork_pull_requests: false`).

## Operating it

From the operator's machine. Copy this directory to `/root/ci-runner` first. Git Bash's
ssh has no agent on Windows, so use PowerShell:

```powershell
cd infra; tar -cf $env:TEMP\ci-runner.tar ci-runner
Get-Content -Raw -AsByteStream $env:TEMP\ci-runner.tar |
  ssh brick@109.199.124.54 'sudo rm -rf /root/ci-runner && sudo tar -C /root -xf - && sudo chmod 0755 /root/ci-runner /root/ci-runner/*.sh && sudo chmod 0644 /root/ci-runner/Dockerfile /root/ci-runner/versions.env /root/ci-runner/README.md'
```

Windows `tar` records no execute bit and a world-writable mode (0666 files, a 0777
directory), so the `chmod`s are not optional: without them `sudo ./ci-runner.sh` answers
"command not found" (2026-10-23). After `host` rebuilt the image, an **idle** instance
still runs the old one until its next job; `sudo systemctl restart ci-runner@<n>` swaps it
now, and it shows offline ("A session for this runner already exists") until GitHub
drops the old session, a few minutes.

| Command (on the box, `sudo`, in `/root/ci-runner`)     | What it does                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `ADMIN_SSH_KEYS="$(cat keys.pub)" ./ci-runner.sh host` | everything except sshd and registration; re-runnable, every step skips when already in place |
| `ADMIN_SSH_KEYS="ssh-ed25519 …" ./ci-runner.sh keys`   | add an admin key (never removes one)                                                         |
| `./ci-runner.sh lock-ssh`                              | keys only, no root, no passwords, `AllowUsers brick`; refuses if no key is in place          |
| `./ci-runner.sh register` (token on stdin)             | registers every instance not yet registered and starts it                                    |
| `./ci-runner.sh status`                                | read-only: instances, memory, credential modes, ufw, fail2ban, sshd                          |

- **First build, in this order:** `host` → `keys` for every person's key → each person
  logs in with their own key (`ssh -i … -o IdentitiesOnly=yes`, because a shared agent
  proves nothing) → `lock-ssh` → verify a fresh session before closing the old one →
  `register`.
- **Token:** repo Settings ▸ Actions ▸ Runners ▸ New self-hosted runner ▸ Linux, the
  value after `--token`. It lasts an hour. Pipe it in:
  `'<token>' | ssh brick@… 'sudo /root/ci-runner/ci-runner.sh register'`. Never check
  for it with `sudo grep <token>`: sudo logs every command line to `auth.log`.
- **Upgrading the runner:** bump `RUNNER_VERSION`/`RUNNER_SHA256` in `versions.env` (the
  sha256 from the release notes, cross-checked against the API's asset digest), copy,
  then run `host`. The image is rebuilt when anything that goes into it changes, and each
  instance picks it up after its current job. GitHub stops serving a runner release
  some weeks after its successor, and `--disableupdate` makes keeping up our job.
- **More or fewer instances:** `RUNNERS=<n> ./ci-runner.sh host`. An instance beyond the
  count is disabled and keeps its registration. New ones need `register`.
- **The box is down:** set the repo variable `CI_RUNNER` to `hosted`. Delete it again
  once `status` is healthy.
- **Reboots:** unattended-upgrades applies security updates and may reboot at 06:00
  UTC. The nightly full run starts at 01:30 UTC, and a job killed by a reboot is a rerun.
- **fail2ban** watches `ssh.service`. Ubuntu's shipped filter matches `sshd.service`
  and never sees a failure; `filter.d/sshd.local` fixes that.
