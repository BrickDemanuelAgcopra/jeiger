# infra

Everything needed to run JEIGER outside a developer's editor. Scaffolded empty by **P01 · TASK-001**.

| Path      | Contents                                                                                                                                                                               | Filled in by       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `local/`  | `docker-compose.yml` for PostgreSQL+PostGIS, Cassandra, Redis, OpenSearch, MinIO, Mailpit and the OTel collector, plus `init/` SQL and CQL that create roles, keyspaces and extensions | **P02 · TASK-002** |
| `docker/` | Multi-stage Dockerfiles, one per deployable: `api-core`, `api-worker`, `notification-worker`, `indexer`, `colyseus`, `web-consumer`, `web-business`, `web-admin` (PDD §16)             | **P06 · TASK-006** |
| `k8s/`    | k3s manifests and Helm charts for `staging` and `prod` — Deployments, StatefulSets, HPA, PodDisruptionBudgets, ingress-nginx, cert-manager and Sealed Secrets (ADR-006, ADR-007)       | **P36–P40**        |

No secret material is ever committed here: production secrets are `SealedSecret` manifests (ADR-007); local development uses git-ignored `.env` files.
