# `game` module

**PRD areas:** `RPS-*` · **Implemented by:** P58 · TASK-058 · **Source of truth:** PDD §4

RPS lifecycle, Colyseus integration, cycle timers, forfeits, result binding to cost-share, virtual goods

## Status

Empty. Scaffolded by **P04 · TASK-004** so the module boundary exists before any code does — a module
that appears only when someone needs it is a module that gets folded into its neighbour.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `game.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.

## The challenge lifecycle (P61)

`challenge/rps-challenge.listener.ts` turns an accepted RPS Challenge into a game. It handles
`event.participant.responded` and re-asks everything: the answer is `Accepted`, `RPS_BINDING.awaitsGame`
holds, the event is a Date Event in `PartiallyAccepted`, and one accepted invitee and the organizer are both
accounts. It then calls the idempotent `GameService.create`. It **rethrows** a failure so the event bus
redelivers it, because a lost game is an event that can never confirm. It is a subscription, not a call,
because cost share cannot import this module (ADR-069 §1, PRD §12 q349). PRD §7.1 steps 1–6 are
`test/integration/rps-challenge.integration.test.ts`.
