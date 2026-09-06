# `restaurant` module

**PRD areas:** `RST-*` · **Implemented by:** P81 · TASK-081 · **Source of truth:** PDD §4

Reservations, waitlist, Guest Manager, kiosk, menus, venue bookings

## Status

Empty. Scaffolded by **P04 · TASK-004** so the module boundary exists before any code does — a module
that appears only when someone needs it is a module that gets folded into its neighbour.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `restaurant.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.
