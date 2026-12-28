/**
 * A dashboard section the phone has no screen for — `/b/:businessId/…`
 * (TASK-309 · `BIZ-14`). Expo Router prefers an exact route, so each native
 * screen added beside this file takes its own path from it.
 */

import { useLocalSearchParams } from 'expo-router';

import { DashboardLink } from '@/components/business/DashboardLink';

export default function DashboardLinkScreen() {
  const { path } = useLocalSearchParams<{ path: string[] }>();
  return <DashboardLink path={`/b/${(path ?? []).join('/')}`} />;
}
