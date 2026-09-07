# infra

Everything needed to run JEIGER outside a developer's editor. Scaffolded empty by **P01 · TASK-001**.

| Path      | Contents                                                                                                                                                                                                                                                                                                              | Filled in by              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `local/`  | `docker-compose.yml` for PostgreSQL+PostGIS, Cassandra, Redis, OpenSearch, MinIO, Mailpit, the OTel collector and Jaeger, plus `init/` SQL and CQL that create roles, keyspaces and extensions. Driven by `pnpm infra:up` / `:down` / `:reset` / `:verify` (`scripts/infra.mjs`); documented in `docs/LOCAL_SETUP.md` | **P02 · TASK-002** (done) |
| `docker/` | Multi-stage Dockerfiles for the eight PDD §16 deployables, `images.json` (the manifest CI builds from) and `docker-compose.apps.yml` (the built images run against `local/`). One file per runtime family, one target or build arg per image — ADR-013. See `docker/README.md`                                        | **P06 · TASK-006** (done) |
| `k8s/`    | k3s manifests and Helm charts for `staging` and `prod` — Deployments, StatefulSets, HPA, PodDisruptionBudgets, ingress-nginx, cert-manager and Sealed Secrets (ADR-006, ADR-007)                                                                                                                                      | **P36–P40**               |

No secret material is ever committed here: production secrets are `SealedSecret` manifests (ADR-007); local development uses git-ignored `.env` files.
