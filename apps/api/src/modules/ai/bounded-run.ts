/**
 * One bounded `run()` for a person waiting on a form (TASK-333).
 *
 * The `AiEventDrafter` idiom, written once: the engine is given the bound so
 * the vendor call is abandoned, and the caller races it too so a slow refusal
 * path cannot hold the request. Every failure — no engine, a refusal (the kill
 * switch, a missing prompt, a quota), a timeout — is `null`. A caller that
 * needs to tell them apart calls the engine itself.
 */

import type { AiCallContext, AiEnginePort } from './ai.port.js';

export async function runBounded(
  ai: AiEnginePort | null,
  promptKey: string,
  variables: Readonly<Record<string, string>>,
  context: AiCallContext,
  timeoutMs: number,
): Promise<string | null> {
  if (ai === null) return null;
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const run = ai.run(promptKey, variables, context, { timeoutMs });
  run.catch(() => undefined);
  try {
    return await Promise.race([run.then((answer) => answer.text).catch(() => null), bound]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
