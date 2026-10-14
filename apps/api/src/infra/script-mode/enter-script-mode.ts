/**
 * Import this FIRST in a script's entry file (after `reflect-metadata`), before
 * anything that can load `QueueModule` — see `./script-mode.ts`.
 */
import { enterScriptMode } from './script-mode.js';

enterScriptMode();
