/**
 * The signed-in shell: five tabs, plus the two things a signed-in app has to do
 * once.
 *
 * ## The guard is a redirect, not an effect
 *
 * A signed-out visitor reaching any tab — by a deep link, by a back stack, or
 * because their refresh-token family was revoked while the app was open — is
 * redirected during render. `session-store.ts` publishes `signed-out` the moment
 * a refresh is refused, so this layout unmounts the tabs on the same tick
 * rather than leaving a screen making 401s.
 *
 * ## Push registration lives here, and nowhere earlier
 *
 * A device row belongs to an account, so it cannot be registered before there
 * is one. Registering here also means the permission sheet appears *after* the
 * user has seen what the app is, which is the difference between a prompt that
 * is granted and one that is denied for ever.
 *
 * `registerDeviceForPush` returns an outcome rather than throwing, and every
 * outcome is a normal state: a denial means the push channel logs `no_address`
 * for this recipient and every other channel is unaffected. So nothing here
 * surfaces an error — the settings screen is where a user can see and change
 * it.
 *
 * ## The inbox badge comes from the inbox
 *
 * `GET /me/notifications` carries `unread`, so the badge needs no second call,
 * and `/ws/notifications` is the nudge that says "re-read it". A missed socket
 * frame costs a stale badge until the next read rather than a lost
 * notification, because the durable list is the source of truth.
 */

import { useEffect, useState } from 'react';
import { Redirect } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlassSurface, Icon, useTheme } from '@jeiger/ui-native';

import { inbox } from '@/lib/api/social';
import { floatingTabBar } from '@/lib/chrome';
import { connectNotifications } from '@/lib/chat-socket';
import { registerDeviceForPush, watchForTokenRotation } from '@/lib/push/register';
import { useSession } from '@/lib/session/use-session';

/*
 * `tabBarIcon` takes a render function, which is React Navigation's documented
 * API — `no-unstable-nested-components` cannot tell one from an accidental
 * component defined in a render body. Disabled for the file rather than five
 * times over, because every occurrence is the same one option.
 */
/* oxlint-disable no-unstable-nested-components */
/**
 * The navigator hands `tabBarIcon` a `ColorValue`; `Icon` takes a `string`.
 *
 * Narrowed rather than cast, because the non-string members of `ColorValue` are
 * platform colour objects (`PlatformColor`, `DynamicColorIOS`) and `String()`-ing
 * one produces `[object Object]` — a silently wrong colour. Falling through to
 * the icon's own default, which is the theme's foreground, is the honest answer.
 */
function iconColor(color: ColorValue): { color?: string } {
  return typeof color === 'string' ? { color } : {};
}

/**
 * The bar's background: one floating glass surface (TASK-117u). A component
 * at module scope, so the navigator gets the same one on every render.
 */
function TabBarGlass() {
  const theme = useTheme();
  return (
    <GlassSurface
      depth="float"
      padding={0}
      radius={floatingTabBar(theme, 0).radius}
      style={StyleSheet.absoluteFill}
    />
  );
}

export default function TabsLayout() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const bar = floatingTabBar(theme, insets.bottom);
  const { status } = useSession();
  const unread = useUnreadCount(status === 'signed-in');

  useEffect(() => {
    if (status !== 'signed-in') return undefined;

    // Fire and forget: every outcome is normal, and none of them should stop
    // the app rendering. See the header.
    void registerDeviceForPush();

    // The other rotation case: the OS issues a new token while the app is
    // running, which a cold-start-only registration would never hear about.
    return watchForTokenRotation();
  }, [status]);

  if (status !== 'signed-in') return <Redirect href="/(auth)/login" />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.brand,
        tabBarInactiveTintColor: theme.colors.foregroundSubtle,
        /*
         * TASK-117u: the bar floats — inset, lifted above the home indicator,
         * glass. Absolutely positioned, so the scenes run to the bottom edge and
         * `Screen` leaves `bar.clearance` for it (src/lib/chrome.ts). The
         * navigator's own fill, hairline and elevation are cleared: the glass
         * surface draws all three.
         */
        tabBarStyle: {
          position: 'absolute',
          // `start`/`end`, not `left`/`right`: the navigator's own bar style
          // pins `start: 0, end: 0`, which outranks `left` and `right`.
          start: bar.side,
          end: bar.side,
          bottom: bar.bottom,
          height: bar.height,
          paddingBottom: 0,
          paddingTop: 0,
          borderRadius: bar.radius,
          borderTopWidth: 0,
          backgroundColor: 'transparent',
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarBackground: TabBarGlass,
        tabBarLabelStyle: { ...theme.type.label },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ color }) => <Icon name="layout-grid" {...iconColor(color)} />,
          tabBarButtonTestID: 'tab-home',
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: 'Search',
          tabBarIcon: ({ color }) => <Icon name="search" {...iconColor(color)} />,
          tabBarButtonTestID: 'tab-search',
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: 'Activity',
          tabBarIcon: ({ color }) => <Icon name="bell" {...iconColor(color)} />,
          // `undefined` rather than `0`: a badge showing a zero is worse than
          // no badge, and React Navigation renders the literal.
          tabBarBadge: unread > 0 ? unread : undefined,
          tabBarButtonTestID: 'tab-notifications',
        }}
      />
      <Tabs.Screen
        name="messages"
        options={{
          title: 'Messages',
          tabBarIcon: ({ color }) => <Icon name="message-circle" {...iconColor(color)} />,
          tabBarButtonTestID: 'tab-messages',
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'You',
          tabBarIcon: ({ color }) => <Icon name="users" {...iconColor(color)} />,
          tabBarButtonTestID: 'tab-profile',
        }}
      />
    </Tabs>
  );
}

/**
 * The unread count, refreshed on a socket nudge.
 *
 * A failed read leaves the previous count rather than zeroing it: a badge that
 * clears itself because the network blinked tells the user they have read
 * something they have not.
 */
function useUnreadCount(enabled: boolean): number {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;

    let cancelled = false;
    let disconnect: (() => void) | undefined;

    const read = (): void => {
      void (async () => {
        try {
          const page = await inbox();
          if (!cancelled) setUnread(page.unread);
        } catch {
          // See the header: a failed read leaves the previous count.
        }
      })();
    };

    read();

    const subscribe = async (): Promise<void> => {
      const close = await connectNotifications(read);
      // Closed immediately if the screen went away while connecting: a socket
      // nobody is listening to is a socket that stays open.
      if (cancelled) close();
      else disconnect = close;
    };

    void subscribe();

    return () => {
      cancelled = true;
      disconnect?.();
    };
  }, [enabled]);

  return unread;
}
