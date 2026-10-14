import { isScriptMode } from '../script-mode/script-mode.js';

/**
 * Whether BullMQ turns `@Processor()` classes into workers in this process,
 * fixed when this file is evaluated — which is when `QueueModule`'s decorator
 * runs, because `BullModule.forRootAsync` copies its `extraOptions` at that
 * moment. False only in script mode (`../script-mode/script-mode.ts`).
 * `QueueService` compares it with the live flag at construction.
 */
export const REGISTERS_WORKERS = !isScriptMode();
