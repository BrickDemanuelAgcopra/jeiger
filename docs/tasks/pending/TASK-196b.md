- [ ] TASK-196b · the PRD IDs of each route below (verify per route) · **Make the DTO and the zod contract agree on the eight fields TASK-196's sweep found optional in one and required in the other.** The DTO marks each field optional, but the `.strict()` schema requires it (nullable, no default). So a client that omits the field passes the pipe and then gets a 400 from the controller, for plain JSON too, not only for pipe instances.
  - `AdPackagePriceSchema.country`
  - `RsvpSettingsWriteSchema.capacity`
  - `EventWaitlistReorderSchema.position`
  - `AttendanceWriteSchema.status`
  - `ServiceBudgetSchema.minMinor` / `maxMinor`
  - `FeeTierSchema.upTo`
  - `DatedHoursSchema.label`
  - `ApiPlanInputSchema.description`
  - **Per field:** read the PRD/PDD for whether omitting it is meaningful. If it is, make the schema `.optional()` (or give it a default). If not, make the DTO required, so the pipe refuses the request with a field error. Never loosen `.strict()` or `forbidNonWhitelisted`.
  - **Tests:** one case per field through `createValidationPipe()`, then the controller (the `.claude/rules/api-platform.md` recipe). Each case asserts which layer refuses.
  - **Found:** TASK-196 (PR #169), as recorded in `docs/tasks/completed/TASK-196.md`. Scheduling is the prod operator's call.

Part: Part I
