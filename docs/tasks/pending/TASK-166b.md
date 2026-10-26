- [ ] TASK-166b · PDD §16 · after TASK-166's PR is approved: on jeiger-ci and jeiger-ci-b run `ci-runner.sh host` (mirror, WireGuard keys exchanged by hand, turbo cache on 10.251.0.1), set `TURBO_TOKEN` / `TURBO_API=http://10.251.0.1:3300` / `TURBO_TEAM`, check `wg show` handshakes and `/v8/artifacts/status` from jeiger-ci-b, check `ufw show added` matches what `ufw_setup` expects (no reset churn) · acceptance: 5 green PR runs after, each job's queue vs run time and runner-min per run beside TASK-166's 5 before.

Part: Part G
