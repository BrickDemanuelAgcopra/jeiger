/**
 * Social ▸ Calls — what the page says about the rules and the figures
 * (`SOC-3`; TASK-104c). Pure, so the test reads it without a server.
 *
 * ## Why the provider gets a sentence, not a badge
 *
 * Calls work only when four things agree, and three of them are not on this
 * page's API: the `calls` flag's countries, `calls.rtc_provider = 'jitsi'`,
 * the Jitsi deployment's domain, app id and `JITSI_APP_SECRET`
 * (`configured`), and the consumer web's `CALLS_JITSI_ORIGIN` (PRD §12 q1069,
 * an environment value no API reads). {@link providerStatus} says which one is
 * missing, in the order an operator would fix them, and names the web's
 * origin so the deploy can be checked against it.
 */

import type { CallEndReason, CallMedia, CallRules, CallStats } from '@jeiger/contracts';

/** The windows the stats route answers (`days` 1–90; 30 by default). */
export const CALL_STATS_WINDOWS = [7, 30, 90] as const;
export type CallStatsWindow = (typeof CALL_STATS_WINDOWS)[number];

/** `?days=` as one of the offered windows; anything else is the default. */
export function callStatsWindowOf(raw: string | string[] | undefined): CallStatsWindow {
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  return (CALL_STATS_WINDOWS as readonly number[]).includes(value)
    ? (value as CallStatsWindow)
    : 30;
}

export const CALL_END_REASON_LABELS = {
  hung_up: 'Hung up after talking',
  declined: 'Declined',
  missed: 'Not answered in time',
  cancelled: 'Cancelled by the caller',
  busy: 'Callee already in a call',
  limit: 'Reached the length limit',
  failed: 'Could not connect',
  reported: 'Ended by a report',
} as const satisfies Record<CallEndReason, string>;

export const CALL_MEDIA_LABELS = {
  audio: 'Voice',
  video: 'Video',
} as const satisfies Record<CallMedia, string>;

export type ProviderStatus =
  | { readonly ready: true; readonly origin: string }
  | { readonly ready: false; readonly missing: string };

/** Whether the provider can carry a call, and if not, the first thing to set. */
export function providerStatus(provider: CallRules['provider']): ProviderStatus {
  if (provider.name === 'none') {
    return { ready: false, missing: 'calls.rtc_provider is none: no call can start anywhere.' };
  }
  if (provider.domain === null) {
    return { ready: false, missing: 'calls.jitsi has no domain: set the deployment’s hostname.' };
  }
  if (!provider.configured) {
    return {
      ready: false,
      missing:
        'The Jitsi app id or the API’s JITSI_APP_SECRET is missing: no room token can be signed.',
    };
  }
  return { ready: true, origin: `https://${provider.domain}` };
}

/** A share as a whole percentage, or an em dash when nothing was measured. */
export function percentOf(share: number | null): string {
  return share === null ? '—' : `${String(Math.round(share * 100))}%`;
}

/** Seconds as `m:ss` (or `h:mm:ss`), or an em dash. */
export function durationOf(seconds: number | null): string {
  if (seconds === null) return '—';
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours > 0
    ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${rest}`
    : `${String(minutes)}:${rest}`;
}

/** A percentile pair as "p50 / p95 unit", or an em dash when nothing was reported. */
export function percentilesOf(pair: CallStats['quality']['rttMs'], unit: string): string {
  if (pair === null) return '—';
  return `${roundFigure(pair.p50)} / ${roundFigure(pair.p95)} ${unit}`;
}

function roundFigure(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
