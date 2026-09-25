/**
 * Count one view of a business or product screen per visit (P89 · TASK-089b).
 *
 * On focus it begins the visit and records the view with where it came from —
 * `?via=` when the link that opened it said, else whether another screen of
 * this app is behind it — and on blur it sends what the visit recorded. Called
 * unconditionally at the top of a screen (a hook), with `undefined` until the
 * screen knows its subject's id.
 */

import { useCallback } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { ClientAnalyticsEventType } from '@jeiger/contracts';

import { beginAnalyticsScreen, recordAnalytics, screenTrafficSource } from './analytics';

export function useAnalyticsView(
  type: Extract<ClientAnalyticsEventType, 'business.page_view' | 'product.view'>,
  entityId: string | undefined,
): void {
  const { via } = useLocalSearchParams<{ via?: string }>();
  useFocusEffect(
    useCallback(() => {
      if (entityId === undefined) return undefined;
      const end = beginAnalyticsScreen(`${type}:${entityId}`);
      recordAnalytics({ type, entityId, source: screenTrafficSource(via, router.canGoBack()) });
      return end;
    }, [type, entityId, via]),
  );
}
