/**
 * The browser half of `POST /analytics/events` (P89 · TASK-089b · `ANA-1`).
 *
 * One queue per tab — `AnalyticsBeaconQueue` from `@jeiger/contracts`, the
 * same rules the phone applies (a view once per subject per page, every click,
 * nothing the server would refuse, bounded) — flushed with
 * `navigator.sendBeacon` when the page is hidden, which is the one moment a
 * browser still delivers a request from a tab that is going away. A full batch
 * is sent at once so a long session never queues more than the server takes.
 *
 * Nothing here names the visitor: the events carry a business or product id
 * and a closed `TrafficSource`, and the BFF route adds the edge's country. No
 * referrer URL is read beyond the yes/no "was it this site?" (PRD §12 q710).
 */

import {
  ANALYTICS_BATCH_MAX,
  AnalyticsBeaconQueue,
  CLIENT_ANALYTICS_EVENT_TYPES,
  TRAFFIC_SOURCE_PARAM,
  trafficSourceOf,
  type AnalyticsBatch,
  type ClientAnalyticsEvent,
  type ClientAnalyticsEventType,
  type TrafficSource,
} from '@jeiger/contracts';

import { ANALYTICS_ENTITY_ATTRIBUTE, ANALYTICS_EVENT_ATTRIBUTE } from '@/lib/analytics-links';

export const ANALYTICS_BEACON_PATH = '/api/analytics/events';

const queue = new AnalyticsBeaconQueue();
let installed = false;
let currentPage: string | null = null;
let leaving: ReturnType<typeof setTimeout> | undefined;

function send(batches: readonly AnalyticsBatch[]): void {
  for (const batch of batches) {
    const body = JSON.stringify(batch);
    const sent =
      typeof navigator.sendBeacon === 'function' &&
      navigator.sendBeacon(ANALYTICS_BEACON_PATH, new Blob([body], { type: 'application/json' }));
    if (!sent) {
      // `keepalive` is the beacon's fallback: it too survives the page going away.
      void fetch(ANALYTICS_BEACON_PATH, {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => undefined);
    }
  }
}

/** Send everything queued. Called on page hide, and whenever a batch is full. */
export function flushAnalytics(): void {
  if (queue.size === 0) return;
  send(queue.drain());
}

function isEventType(value: string | null): value is ClientAnalyticsEventType {
  return CLIENT_ANALYTICS_EVENT_TYPES.some((type) => type === value);
}

function onClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  const link = target?.closest(`[${ANALYTICS_EVENT_ATTRIBUTE}]`);
  if (link === null || link === undefined) return;
  const type = link.getAttribute(ANALYTICS_EVENT_ATTRIBUTE);
  const entityId = link.getAttribute(ANALYTICS_ENTITY_ATTRIBUTE);
  if (!isEventType(type) || entityId === null) return;
  recordAnalytics({ type, entityId });
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAnalytics();
  });
  // Safari does not always fire `visibilitychange` on unload; `pagehide` covers it.
  window.addEventListener('pagehide', flushAnalytics);
  // Capture, so a link that navigates away is still counted first.
  document.addEventListener('click', onClick, { capture: true });
}

export function recordAnalytics(event: ClientAnalyticsEvent): void {
  install();
  queue.record(event);
  if (queue.size >= ANALYTICS_BATCH_MAX) flushAnalytics();
}

/**
 * Start a page: a view recorded on it counts again even if the same subject
 * was viewed on an earlier page. Returns the cleanup for the effect.
 *
 * The page is forgotten a tick **after** the component unmounts, so React's
 * development double-mount (unmount, then mount again at once) is still one
 * page — while a real navigation away forgets it, and coming back counts.
 */
export function beginAnalyticsPage(page: string): () => void {
  install();
  if (leaving !== undefined) {
    clearTimeout(leaving);
    leaving = undefined;
  }
  if (currentPage !== page) {
    queue.resetViews();
    currentPage = page;
  }
  return () => {
    leaving = setTimeout(() => {
      currentPage = null;
      leaving = undefined;
    }, 0);
  };
}

/** Where this visit came from: `?via=` when a JEIGER link said, else this site or not. */
export function trafficSourceHere(): TrafficSource {
  const param = new URLSearchParams(window.location.search).get(TRAFFIC_SOURCE_PARAM);
  return trafficSourceOf(param, arrivedFromHere());
}

/**
 * Whether the visitor got here from another JEIGER page. A client navigation
 * leaves `document.referrer` at whatever loaded the document, so a page that is
 * not the one the document loaded at was reached from inside the app; the
 * first page asks the referrer, and only whether its origin is this one.
 */
function arrivedFromHere(): boolean {
  try {
    const [loaded] = performance.getEntriesByType('navigation');
    if (loaded !== undefined && new URL(loaded.name).pathname !== window.location.pathname) {
      return true;
    }
    return document.referrer !== '' && new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** For tests: what is waiting. */
export function pendingAnalytics(): number {
  return queue.size;
}
