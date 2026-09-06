# `identity` module

**PRD areas:** `AUTH-*` · **Implemented by:** P10 · TASK-010 · **Source of truth:** PDD §4

Registration, OAuth, OTP, sessions, 2FA, passkeys, deletion/recovery, GDPR export, impersonation

## Status

Empty. Scaffolded by **P04 · TASK-004** so the module boundary exists before any code does — a module
that appears only when someone needs it is a module that gets folded into its neighbour.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `identity.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.
