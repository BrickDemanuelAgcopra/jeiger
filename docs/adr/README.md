# Architecture Decision Records

Decisions fixed before implementation began, recorded per `docs/IMPLEMENTATION_PLAN.md` §0.3 and created by **P01 · TASK-001**.

| ADR                                                    | Decision                                                                                                                           | Status   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------- |
| [ADR-001](ADR-001.md)                                  | ORM = TypeORM with `@nestjs/typeorm`; `synchronize` forbidden                                                                      | Accepted |
| [ADR-002](ADR-002.md)                                  | Cassandra via `cassandra-driver`, prepared statements only                                                                         | Accepted |
| [ADR-003](ADR-003.md)                                  | Domain events on Redis Streams with consumer groups                                                                                | Accepted |
| [ADR-004](ADR-004.md)                                  | Search = OpenSearch with `dense_vector`                                                                                            | Accepted |
| [ADR-005](ADR-005.md)                                  | Object storage = MinIO locally, S3-compatible in production                                                                        | Accepted |
| [ADR-006](ADR-006.md)                                  | Kubernetes distribution on Contabo = k3s                                                                                           | Accepted |
| [ADR-007](ADR-007.md)                                  | Secrets = Sealed Secrets (Vault deferred)                                                                                          | Accepted |
| [ADR-008](ADR-008.md)                                  | Lint = oxlint; formatter = Prettier                                                                                                | Accepted |
| [ADR-009](ADR-009.md)                                  | Defaults for the six PRD §12 open questions                                                                                        | Accepted |
| [ADR-010](ADR-010.md)                                  | Tracing = OpenTelemetry SDK, not `@nestjs/observe`                                                                                 | Accepted |
| [ADR-012](ADR-012-design-system.md)                    | One token source for web and native design systems                                                                                 | Accepted |
| [ADR-013](ADR-013-container-images-and-ci.md)          | One Dockerfile per runtime family; `images.json` drives the CI matrix                                                              | Accepted |
| [ADR-014](ADR-014-central-settings.md)                 | Central settings: derived key names, working defaults, security floors                                                             | Accepted |
| [ADR-015](ADR-015-feature-flags.md)                    | Feature flags: flag ↔ feature-key mapping, state and targeting rules                                                               | Accepted |
| [ADR-016](ADR-016-notification-engine.md)              | Notifications: transactional bypass, hashed suppression, channel queues                                                            | Accepted |
| [ADR-017](ADR-017-identity-and-sessions.md)            | Identity: blind-indexed PII, refresh-token families, derived `kid`                                                                 | Accepted |
| [ADR-018](ADR-018-phone-oidc-and-modes.md)             | Phone/OTP in Redis, social linking rules, CAPTCHA, and the `mode` step                                                             | Accepted |
| [ADR-019](ADR-019-account-security-and-data-rights.md) | Second factors, deletion and erasure, and the data-rights registry                                                                 | Accepted |
| [ADR-020](ADR-020-rbac-and-impersonation.md)           | RBAC catalogue, derived Read-only Auditor, eligibility rules, impersonation                                                        | Accepted |
| [ADR-021](ADR-021-entitlements-and-quotas.md)          | Plans, an empty-by-design matrix, period-keyed quotas, and the `can()` order                                                       | Accepted |
| [ADR-022](ADR-022-geo-hierarchy-and-providers.md)      | A ranked location hierarchy, credential-free provider defaults, place-scoped availability                                          | Accepted |
| [ADR-023](ADR-023-taxonomy-and-catalogs.md)            | One kinded category tree, a merge that preserves references, category-scoped eligibility, empty catalogues                         | Accepted |
| [ADR-024](ADR-024-media-pipeline-and-moderation.md)    | Magic-byte ingest, re-encode over inspection, publication as a promotion, a moderation seam with no detectors                      | Accepted |
| [ADR-025](ADR-025-profile-privacy-and-completion.md)   | Columns vs catalogue, derived sensitivity, field-level privacy, a completion engine that weighs nothing                            | Accepted |
| [ADR-026](ADR-026-business-listings-and-hours.md)      | An hours engine on `Intl`, one queue for seven flows, empty-by-design vocabularies, erasure that unclaims                          | Accepted |
| [ADR-027](ADR-027-products-and-action-log.md)          | A featured limit that is an entitlement, two Cassandra tables for one log, a roll-up that moves totals by a delta                  | Accepted |
| [ADR-028](ADR-028-search-indexing-and-query.md)        | A document-source registry, opening hours as `date_range`, a reindex that sweeps rather than swaps                                 | Accepted |
| [ADR-029](ADR-029-collections-and-reviews.md)          | One review per person, an aggregate maintained in the write's transaction, three collection visibilities                           | Accepted |
| [ADR-030](ADR-030-masonry-feed-and-drafts.md)          | A cached whole ordering, a featured ratio that is a ceiling, a draft that is not an event, a selector for `@Requires`              | Accepted |
| [ADR-031](ADR-031-social-graph-and-messaging.md)       | A normalised friendship pair, a block that severs and never explains, an entitlement that lifts a cap, a socket that only delivers | Accepted |
| [ADR-032](ADR-032-trust-cases-and-enforcement.md)      | One open case per entity, an audit row that is the record, a restriction at `can()` step 3, role separation by queue               | Accepted |
| [ADR-033](ADR-033-commerce-fees-and-billing.md)        | Fees in integer basis points with the ladder as a config row, an immutable ledger whose erasure pointers are not, `SUBSCRIPTION_WRITER` rather than a second writer on `user_subscriptions`, a webhook claim before dispatch | Accepted |
| [ADR-034](ADR-034-ai-provider-abstraction.md)         | One `AI_ENGINE` port behind four gates, a kill switch that defaults on and fails closed, immutable prompt versions, cost in micro-units outside the ledger, and a call log that holds metadata and never the text | Accepted |
| [ADR-035](ADR-035-web-consumer-shell.md)              | HttpOnly session cookies with `server-only` as the boundary, a signed double-submit CSRF minted in the proxy, `Secure` decided by scheme, a nonce CSP that forces dynamic rendering, and the contracts `can()` SDK bound on both sides | Accepted |

**Format.** Each record carries Status · Context · Decision · Consequences · References. A superseded decision keeps its file and gains a "Superseded by ADR-0NN" status line rather than being edited away.

**ADR-011 is unassigned.** The TASK-004b prompt names ADR-012 for the design system and the implementation plan names ADR-011 for tenant isolation (P86), so the number stays reserved for that rather than being reused — an ADR number cited elsewhere is not worth recycling. TASK-005 recorded no decision of its own; TASK-006 took ADR-013.
