/**
 * A business's inbox — `/b/:businessId/inbox` (TASK-310 · `INB-1`, `BIZ-14`).
 *
 * The API's own list, newest first, filtered by lead status. The status is
 * asked of the API rather than sifted here, which would return a short page.
 */

import { useCallback, useRef, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  BUSINESS_THREAD_STATUSES,
  dashboardPath,
  type BusinessThreadStatus,
  type Conversation,
} from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { LinkRow } from '@/components/business/LinkRow';
import { Chip } from '@/components/restaurant/parts';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { businessInbox } from '@/lib/api/business-desk';
import { describeError } from '@/lib/api/describe';
import { THREAD_STATUS_LABELS, threadSubjectLabel } from '@/lib/business/sections';

export default function BusinessInboxScreen() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'inbox')}
      title="Messages and leads"
      permission="permission.inbox.manage"
    >
      {(business) => <Inbox key={business.id} businessId={business.id} name={business.name} />}
    </BusinessFrame>
  );
}

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly items: readonly Conversation[]; readonly total: number };

function Inbox({ businessId, name }: { readonly businessId: string; readonly name: string }) {
  const theme = useTheme();
  const [status, setStatus] = useState<BusinessThreadStatus | undefined>(undefined);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(false);
  // The newest question asked: an answer to an older one (another filter) is dropped.
  const asked = useRef(0);

  const read = useCallback(async (): Promise<void> => {
    asked.current += 1;
    const turn = asked.current;
    try {
      const page = await businessInbox(businessId, status === undefined ? {} : { status });
      if (turn === asked.current) setLoaded({ kind: 'ready', ...page });
    } catch (caught) {
      if (turn === asked.current) setLoaded({ kind: 'failed', message: describeError(caught) });
    }
  }, [businessId, status]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const readMore = async (items: readonly Conversation[]): Promise<void> => {
    const turn = asked.current;
    setMore(true);
    try {
      const page = await businessInbox(businessId, {
        ...(status === undefined ? {} : { status }),
        offset: items.length,
      });
      if (turn !== asked.current) return;
      // A thread that moved up the list between the two reads arrives twice.
      const known = new Set(items.map((item) => item.id));
      setLoaded({
        kind: 'ready',
        items: [...items, ...page.items.filter((item) => !known.has(item.id))],
        total: page.total,
      });
    } catch (caught) {
      if (turn === asked.current) setLoaded({ kind: 'failed', message: describeError(caught) });
    } finally {
      setMore(false);
    }
  };

  const choose = (next: BusinessThreadStatus | undefined): void => {
    if (next === status) return;
    setLoaded({ kind: 'loading' });
    setStatus(next);
  };

  return (
    <Screen insetBottom testID="business-inbox">
      <ScreenHeader title="Messages and leads" subtitle={name} />
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: theme.space[2],
          paddingHorizontal: theme.space[3],
          paddingBottom: theme.space[2],
        }}
      >
        <Chip
          label="All"
          selected={status === undefined}
          onPress={() => choose(undefined)}
          testID="inbox-filter-all"
        />
        {BUSINESS_THREAD_STATUSES.map((value) => (
          <Chip
            key={value}
            label={THREAD_STATUS_LABELS[value]}
            selected={status === value}
            onPress={() => choose(value)}
            testID={`inbox-filter-${value}`}
          />
        ))}
      </View>

      {loaded.kind === 'loading' ? (
        <Loading />
      ) : loaded.kind === 'failed' ? (
        <ErrorState message={loaded.message} onRetry={() => void read()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[3], gap: theme.space[2] }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void read().finally(() => setRefreshing(false));
              }}
            />
          }
          testID="business-inbox-list"
        >
          {loaded.items.length === 0 ? (
            <EmptyState
              icon="message-circle"
              title="Nothing here"
              message="Messages, quote requests and venue requests arrive here."
              testID="business-inbox-empty"
            />
          ) : (
            loaded.items.map((thread) => (
              <LinkRow
                key={thread.id}
                icon="message-circle"
                label={thread.title ?? threadSubjectLabel(thread.subjectType)}
                detail={[threadSubjectLabel(thread.subjectType), when(thread.lastMessageAt)]
                  .filter((part) => part !== '')
                  .join(' · ')}
                badge={THREAD_STATUS_LABELS[thread.status ?? 'new']}
                onPress={() => router.push(dashboardPath(businessId, 'inbox', thread.id) as never)}
                testID={`thread-${thread.id}`}
              />
            ))
          )}
          {loaded.items.length > 0 && loaded.items.length < loaded.total ? (
            <Button
              variant="secondary"
              loading={more}
              onPress={() => void readMore(loaded.items)}
              testID="inbox-more"
            >
              Show more
            </Button>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

function when(iso: string | null): string {
  return iso === null
    ? ''
    : new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
