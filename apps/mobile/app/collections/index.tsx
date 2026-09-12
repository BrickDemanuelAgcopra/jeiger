/**
 * Collections and the wishlist (`COL-1`).
 *
 * The two defaults — "Want to go" and the Wishlist — are created at
 * registration by `apps/api`, so this list is never empty for a real account
 * and no screen has to create one before it can render. That is why there is no
 * "create your first collection" empty state: reaching one would mean the
 * registration side had failed, and an empty state that cannot happen is copy
 * nobody maintains.
 *
 * A `kind` of `want_to_go` or `wishlist` is marked, because those two are the
 * ones the card actions write into and a user should be able to tell them from
 * the ones they made themselves.
 */

import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { Collection } from '@jeiger/contracts';
import { Badge, Button, Icon, Input, Sheet, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { createCollection, myCollections } from '@/lib/api/content';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';

export default function CollectionsScreen() {
  const theme = useTheme();
  const [items, setItems] = useState<readonly Collection[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      setItems(await myCollections());
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const header = (
    <ScreenHeader
      title="Collections"
      right={
        <Button size="sm" onPress={() => setCreating(true)} testID="new-collection">
          New
        </Button>
      }
    />
  );

  if (phase === 'loading') {
    return (
      <Screen testID="collections-screen">
        {header}
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="collections-screen">
        {header}
        <ErrorState
          message={error ?? 'Could not load your collections.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="collections-screen">
      {header}

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void read().finally(() => setRefreshing(false));
            }}
          />
        }
        testID="collection-list"
      >
        {items.length === 0 ? (
          <EmptyState
            icon="bookmark"
            title="No collections"
            message="Saving a product from the feed creates one."
            testID="collections-empty"
          />
        ) : (
          items.map((collection) => (
            <Pressable
              key={collection.id}
              accessibilityRole="button"
              accessibilityLabel={collection.name}
              onPress={() => router.push(`/collections/${collection.id}`)}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                minHeight: theme.control.lg,
                paddingHorizontal: theme.space[4],
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
              testID={`collection-${collection.id}`}
            >
              <Icon
                name={collection.kind === 'wishlist' ? 'gift' : 'bookmark'}
                size={18}
                color={theme.colors.foregroundMuted}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                  {collection.name}
                </Text>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {`${String(collection.itemCount)} item${collection.itemCount === 1 ? '' : 's'}`}
                </Text>
              </View>
              {/* The two the platform made, so a user can tell them from their
                  own. `COL-1` says these are created at registration. */}
              {collection.kind === 'custom' ? null : <Badge size="sm">Default</Badge>}
              {collection.visibility === 'public' ? (
                <Badge size="sm" tone="uv">
                  Public
                </Badge>
              ) : null}
            </Pressable>
          ))
        )}
      </ScrollView>

      <NewCollection
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={() => {
          setCreating(false);
          void read();
        }}
      />
    </Screen>
  );
}

function NewCollection({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const theme = useTheme();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setFields({});

    try {
      /*
       * No `kind`. `CollectionCreate` does not take one, and that is the API's
       * answer to the same question this comment was going to ask: the two
       * defaults are the platform's, and a client that could create a second
       * `wishlist` would give the card actions two places to write to. Anything
       * created here is `custom` because nothing else is creatable.
       */
      await createCollection({ name: name.trim(), visibility: 'private' });
      setName('');
      onCreated();
    } catch (caught) {
      setError(describeError(caught));
      setFields(fieldErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New collection"
      footer={
        <Button
          fullWidth
          loading={busy}
          disabled={name.trim() === ''}
          onPress={() => void save()}
          testID="create-collection"
        >
          Create
        </Button>
      }
      testID="new-collection-sheet"
    >
      <View style={{ gap: theme.space[3] }}>
        <Input
          label="Name"
          value={name}
          onChangeText={setName}
          {...(fields['name'] === undefined ? {} : { error: fields['name'] })}
          testID="collection-name"
        />
        {error === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...theme.type.bodySm, color: theme.colors.stateExpired }}
          >
            {error}
          </Text>
        )}
      </View>
    </Sheet>
  );
}
