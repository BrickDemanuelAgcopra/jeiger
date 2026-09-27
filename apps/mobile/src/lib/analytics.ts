/**
 * The phone half of `POST /analytics/events` (P89 · TASK-089b · `ANA-1`,
 * `HOME-6`; feature map §34).
 *
 * The same `AnalyticsBeaconQueue` the web uses, from `@jeiger/contracts` — a
 * view once per subject per screen visit, every click, nothing the server
 * would refuse, bounded — so the two surfaces cannot count one visit
 * differently. It is sent:
 *
 * - when a counted screen **loses focus** (the person moved on, so what they
 *   did there is complete),
 * - when the app goes to the **background** (the phone's page hide), and
 * - at once when a batch is full.
 *
 * **Anonymous, on purpose.** The call carries no bearer token: the API records
 * nobody (PRD §12 q67), and the platform — the one fact the phone knows that
 * the server cannot see — travels as `x-jeiger-platform`. A send that fails is
 * put back and tried at the next flush, still bounded; the server stamps the
 * time it *received* a batch (q711), so a late send counts in a later hour.
 */

import { AppState, Platform, type AppStateStatus } from 'react-native';
import {
  ANALYTICS_BATCH_MAX,
  AnalyticsBeaconQueue,
  trafficSourceOf,
  type AnalyticsBatch,
  type ClientAnalyticsEvent,
  type TrafficSource,
} from '@jeiger/contracts';

import { clientPlatform } from './platform';

import { fetchVoid } from './api/http';

const queue = new AnalyticsBeaconQueue();
let currentScreen: string | null = null;
let leaving: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | null = null;

/** The platform header's value; a phone is `ios` or `android` (the flag vocabulary). */
export function analyticsPlatform(os: string = Platform.OS): 'ios' | 'android' {
  return clientPlatform(os);
}

async function sendAll(batches: readonly AnalyticsBatch[]): Promise<void> {
  for (const [index, batch] of batches.entries()) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- in order: the first failure keeps the rest.
      await fetchVoid({
        method: 'POST',
        path: '/analytics/events',
        body: batch,
        platform: analyticsPlatform(),
      });
    } catch {
      // Put this batch and every one after it back; the next flush tries again.
      queue.restore(batches.slice(index));
      return;
    }
  }
}

/** Send everything queued. Concurrent calls share one send. */
export async function flushAnalytics(): Promise<void> {
  if (flushing !== null) return flushing;
  if (queue.size === 0) return;
  flushing = sendAll(queue.drain()).finally(() => {
    flushing = null;
  });
  return flushing;
}

export function recordAnalytics(event: ClientAnalyticsEvent): void {
  queue.record(event);
  if (queue.size >= ANALYTICS_BATCH_MAX) void flushAnalytics();
}

/**
 * A counted screen gained focus: a view recorded now counts even if the same
 * subject was viewed on an earlier visit. The cleanup — call it on blur — sends
 * what the visit recorded. The screen is forgotten a tick later rather than at
 * once, so an effect React runs twice in development is still one visit.
 */
export function beginAnalyticsScreen(key: string): () => void {
  if (leaving !== undefined) {
    clearTimeout(leaving);
    leaving = undefined;
  }
  if (currentScreen !== key) {
    queue.resetViews();
    currentScreen = key;
  }
  return () => {
    void flushAnalytics();
    leaving = setTimeout(() => {
      currentScreen = null;
      leaving = undefined;
    }, 0);
  };
}

/**
 * Where this screen was opened from: `via` when a JEIGER link said, else
 * another screen of this app (`other`) or nothing before it — a deep link, a
 * notification, a cold start (`direct`).
 */
export function screenTrafficSource(via: unknown, fromApp: boolean): TrafficSource {
  return trafficSourceOf(via, fromApp);
}

/** Flush when the app leaves the foreground. Returns the unsubscribe. */
export function installAnalyticsFlush(): () => void {
  const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
    if (state === 'background' || state === 'inactive') void flushAnalytics();
  });
  return () => subscription.remove();
}

/** For tests: what is waiting. */
export function pendingAnalytics(): number {
  return queue.size;
}
