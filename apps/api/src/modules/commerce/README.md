# `commerce` module

**PRD areas:** `PAY-*` · **Implemented by:** P26 · TASK-026 · **Source of truth:** PDD §4

Stripe/app billing, wallet/ledger, consumables, gifts, settlements, payouts, refunds, fee engine

## Status

Empty. Scaffolded by **P04 · TASK-004** so the module boundary exists before any code does — a module
that appears only when someone needs it is a module that gets folded into its neighbour.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `commerce.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.
