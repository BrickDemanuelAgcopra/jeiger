/**
 * The announcements live now for this viewer (TASK-094h · `CMS-1`; §35 row 6's
 * in-app half; the web's `AnnouncementBanners`, P90b).
 *
 * The API decided which ones this viewer sees — window, visibility rule,
 * platform, language — and they are read on every focus (never cached: they
 * depend on who is asking). This component only remembers which ones the
 * viewer dismissed.
 *
 * ## A dismissal is a convenience, kept on this phone
 *
 * Keyed on the announcement's `key` **and** `version`
 * (`announcementDismissKey`, contracts), so an edited announcement shows again,
 * and kept through the app's one preference store (`lib/game/preferences.ts`,
 * over the keychain) — the web keeps it in `localStorage`. Nothing about it
 * reaches the server: it decides nothing, and a dismissal that followed
 * somebody across devices would be a record of what they had read.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  announcementDismissKey,
  type CmsAnnouncementTone,
  type CmsAnnouncementView,
} from '@jeiger/contracts';
import { Icon, IconButton, iconButtonColor, type Theme, useTheme } from '@jeiger/ui-native';

import { announcements as readAnnouncements } from '@/lib/api/cms';
import { CMS_COPY } from '@/lib/cms-copy';
import { cmsLinkTarget, openCmsLink } from '@/lib/cms-links';
import { definePreference, type BooleanPreference } from '@/lib/game/preferences';

const dismissals = new Map<string, BooleanPreference>();

/** One preference per announcement version, made once so every render shares it. */
export function dismissalOf(key: string, version: number): BooleanPreference {
  const name = announcementDismissKey(key, version);
  let preference = dismissals.get(name);
  if (preference === undefined) {
    preference = definePreference(name);
    dismissals.set(name, preference);
  }
  return preference;
}

function toneColour(theme: Theme, tone: CmsAnnouncementTone): string {
  if (tone === 'warning') return theme.colors.warning;
  if (tone === 'promotion') return theme.colors.brand;
  return theme.colors.border;
}

export function AnnouncementBanners() {
  const theme = useTheme();
  const [items, setItems] = useState<readonly CmsAnnouncementView[]>([]);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void (async () => {
        const next = await readAnnouncements();
        if (live) setItems(next);
      })();
      return () => {
        live = false;
      };
    }, []),
  );

  if (items.length === 0) return null;
  return (
    <View style={{ gap: theme.space[2] }} testID="announcements">
      {items.map((item) => (
        <Banner key={`${item.key}.${String(item.version)}`} item={item} />
      ))}
    </View>
  );
}

function Banner({ item }: { readonly item: CmsAnnouncementView }) {
  const theme = useTheme();
  const dismissal = dismissalOf(item.key, item.version);
  const dismissed = dismissal.use();
  if (item.dismissible && dismissed) return null;

  return (
    <View
      accessibilityRole="summary"
      style={{
        flexDirection: 'row',
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.input,
        borderWidth: 1,
        borderColor: toneColour(theme, item.tone),
        // Card-glass colour, the tone kept on the rim (TASK-117u4).
        backgroundColor: theme.colors.glass,
      }}
      testID={`announcement-${item.key}`}
    >
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>{item.title}</Text>
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{item.body}</Text>
        {item.href === null || cmsLinkTarget(item.href) === null ? null : (
          <Pressable
            accessibilityRole="link"
            accessibilityHint={item.external ? CMS_COPY.opensInBrowser : undefined}
            onPress={() => openCmsLink(item.href)}
            style={{ alignSelf: 'flex-start' }}
            testID={`announcement-link-${item.key}`}
          >
            <Text
              style={{
                ...theme.type.bodySm,
                color: theme.colors.foreground,
                textDecorationLine: 'underline',
              }}
            >
              {item.ctaLabel ?? CMS_COPY.announcementMore}
            </Text>
          </Pressable>
        )}
      </View>
      {item.dismissible ? (
        <IconButton
          variant="ghost"
          size="sm"
          label={CMS_COPY.announcementDismiss(item.title)}
          onPress={() => dismissal.write(true)}
          testID={`announcement-dismiss-${item.key}`}
        >
          <Icon name="x" size={18} color={iconButtonColor(theme, 'ghost')} />
        </IconButton>
      ) : null}
    </View>
  );
}
