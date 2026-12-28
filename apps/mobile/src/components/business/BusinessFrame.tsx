/**
 * The states every business screen shares before it has a business
 * (TASK-310 · `BIZ-14`): loading, signed out, failed, handed to the web, and a
 * member whose role here does not include this section.
 */

import type { ReactNode } from 'react';
import { router } from 'expo-router';
import type { MyBusiness, PermissionKey } from '@jeiger/contracts';
import { Button } from '@jeiger/ui-native';

import { DashboardLink } from '@/components/business/DashboardLink';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { mayHere } from '@/lib/business/sections';
import { useBusiness, type Businesses } from '@/lib/business/use-business';

/** Loading, signed out or failed: the three with nothing to draw yet. */
export function BusinessNotice({
  state,
  title,
  path,
  retry,
}: {
  readonly state: Extract<Businesses, { kind: 'loading' | 'signedOut' | 'failed' }>;
  readonly title: string;
  /** Where signing in returns to. */
  readonly path: string;
  readonly retry: () => void;
}) {
  return (
    <Screen testID="business-notice">
      <ScreenHeader title={title} />
      {state.kind === 'loading' ? (
        <Loading />
      ) : state.kind === 'signedOut' ? (
        <EmptyState
          icon="building-2"
          title="Sign in to work at your business"
          action={
            <Button
              onPress={() => router.push(`/(auth)/login?next=${encodeURIComponent(path)}` as never)}
              testID="business-sign-in"
            >
              Sign in
            </Button>
          }
        />
      ) : (
        <ErrorState message={state.message} onRetry={retry} />
      )}
    </Screen>
  );
}

export function BusinessFrame({
  businessId,
  path,
  title,
  permission,
  children,
}: {
  readonly businessId: string;
  /** This screen's own path, which is also the dashboard's. */
  readonly path: string;
  readonly title: string;
  readonly permission?: PermissionKey;
  readonly children: (business: MyBusiness, count: number) => ReactNode;
}) {
  const { gate, retry } = useBusiness(businessId);

  if (gate.kind === 'web') return <DashboardLink path={path} />;
  if (gate.kind !== 'ready') {
    return <BusinessNotice state={gate} title={title} path={path} retry={retry} />;
  }
  if (permission !== undefined && !mayHere(gate.business, permission)) {
    return (
      <Screen testID="business-no-permission">
        <ScreenHeader title={title} subtitle={gate.business.name} />
        <EmptyState
          icon="lock"
          title="Not part of your role here"
          message={`Ask whoever manages the team at ${gate.business.name}.`}
        />
      </Screen>
    );
  }
  return children(gate.business, gate.count);
}
