/**
 * This viewer's resolved flags — `GET /flags/evaluate` with the session (P73).
 *
 * The phone's twin of the web's `myFlagsOf` (P72): a signed-in control gated by
 * a flag is asked with the caller's identity and platform, because an anonymous
 * evaluation resolves every `beta`, `rollout` and targeted flag off. An unknown
 * key, a failed read or an unreachable API is `false` — a flag that cannot be
 * resolved is off (`FlagsService`'s own rule).
 */

import type { FlagKey } from '@jeiger/contracts';
import { Platform } from 'react-native';
import { z } from 'zod';

import { clientPlatform } from '../platform';
import { api, query } from './client';

const EvaluationSchema = z.object({ flags: z.record(z.string(), z.boolean()) }).strict();

/** The platform a flag's `platforms` targeting names; a phone is `ios` or `android`. */
export function flagPlatform(os: string = Platform.OS): 'ios' | 'android' {
  return clientPlatform(os);
}

export async function myFlagsOf<K extends FlagKey>(
  keys: readonly K[],
): Promise<Record<K, boolean>> {
  let flags: Record<string, boolean> = {};
  try {
    ({ flags } = await api(
      { path: `/flags/evaluate${query({ platform: flagPlatform() })}` },
      EvaluationSchema,
    ));
  } catch {
    // Off, every one of them. See the header.
  }
  return Object.fromEntries(keys.map((key) => [key, flags[key] === true])) as Record<K, boolean>;
}
