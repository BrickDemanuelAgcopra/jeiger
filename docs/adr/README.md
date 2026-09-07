# Architecture Decision Records

Decisions fixed before implementation began, recorded per `docs/IMPLEMENTATION_PLAN.md` §0.3 and created by **P01 · TASK-001**.

| ADR                                 | Decision                                                      | Status   |
| ----------------------------------- | ------------------------------------------------------------- | -------- |
| [ADR-001](ADR-001.md)               | ORM = TypeORM with `@nestjs/typeorm`; `synchronize` forbidden | Accepted |
| [ADR-002](ADR-002.md)               | Cassandra via `cassandra-driver`, prepared statements only    | Accepted |
| [ADR-003](ADR-003.md)               | Domain events on Redis Streams with consumer groups           | Accepted |
| [ADR-004](ADR-004.md)               | Search = OpenSearch with `dense_vector`                       | Accepted |
| [ADR-005](ADR-005.md)               | Object storage = MinIO locally, S3-compatible in production   | Accepted |
| [ADR-006](ADR-006.md)               | Kubernetes distribution on Contabo = k3s                      | Accepted |
| [ADR-007](ADR-007.md)               | Secrets = Sealed Secrets (Vault deferred)                     | Accepted |
| [ADR-008](ADR-008.md)               | Lint = oxlint; formatter = Prettier                           | Accepted |
| [ADR-009](ADR-009.md)               | Defaults for the six PRD §12 open questions                   | Accepted |
| [ADR-010](ADR-010.md)               | Tracing = OpenTelemetry SDK, not `@nestjs/observe`            | Accepted |
| [ADR-012](ADR-012-design-system.md) | `packages/ui` is the single source of design truth            | Accepted |

**Format.** Each record carries Status · Context · Decision · Consequences · References. A superseded decision keeps its file and gains a "Superseded by ADR-0NN" status line rather than being edited away.

**ADR-011 is unassigned.** The TASK-004b prompt names ADR-012 for the design system, so the number is reserved for whichever decision TASK-005 records rather than renumbered — an ADR number that has been cited elsewhere is not worth reusing.
