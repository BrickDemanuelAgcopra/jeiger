- [ ] TASK-117o · MED-1 · PRD §12 q633 · DEFERRED (prod operator, 2026-10-20, #110 follow-up) · **A sensitive media item can never be published:** a DB constraint (`NOT (published AND sensitive)` beside `media_published_check`) or an integration test over every publish path, so TASK-117m's per-caller checks stop being the only guard. · the constraint refuses the state in the integration suite, or the test fails when `publishRow` ignores `sensitive`.

Part: Part G
