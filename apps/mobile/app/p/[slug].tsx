/**
 * `/p/:slug` — a CMS page: landing, FAQ, help, about, careers, blog or contact
 * (TASK-094h · `CMS-1`; feature map §35 row 2; the web's P90b page).
 *
 * PRD §12 q734: the phone claimed `/p/*` (iOS' association lists it and
 * Android claims every path) and had no screen for it, so a link to a help
 * page opened the app on its not-found screen. This is that screen. Public —
 * a page is published for everybody — and read on focus, so a publish is on
 * the next open (the phone has no cache to expire, `lib/api/cms.ts`).
 *
 * A slug that is not a slug is "no page" without asking the API; a 404 is the
 * same sentence; anything else offers a retry.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { CmsSlugSchema, type CmsPageView } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { CmsBlocks } from '@/components/cms/CmsBlocks';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { cmsPage } from '@/lib/api/cms';
import { describeError } from '@/lib/api/describe';
import { CMS_COPY } from '@/lib/cms-copy';

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'found'; readonly page: CmsPageView }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly message: string };

export default function CmsPageScreen() {
  const theme = useTheme();
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const [state, setState] = useState<Loaded>({ kind: 'loading' });

  const read = useCallback(async (): Promise<void> => {
    if (!CmsSlugSchema.safeParse(slug).success) {
      setState({ kind: 'missing' });
      return;
    }
    try {
      const page = await cmsPage(slug);
      setState(page === null ? { kind: 'missing' } : { kind: 'found', page });
    } catch (caught) {
      setState({ kind: 'failed', message: describeError(caught) });
    }
  }, [slug]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (state.kind !== 'found') {
    return (
      <Screen testID="cms-page-screen">
        <ScreenHeader title={CMS_COPY.pageTitle} />
        {state.kind === 'loading' ? (
          <Loading />
        ) : state.kind === 'missing' ? (
          // Not an error: nothing is published here, and a retry would not change that.
          <ErrorState message={CMS_COPY.pageNotFound} testID="cms-page-missing" />
        ) : (
          <ErrorState
            message={state.message}
            onRetry={() => void read()}
            testID="cms-page-failed"
          />
        )}
      </Screen>
    );
  }

  const { page } = state;
  return (
    <Screen scroll insetBottom testID="cms-page-screen">
      <ScreenHeader title={page.title} />
      <View
        style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}
        testID={`cms-page-${page.slug}`}
      >
        {page.summary === null ? null : (
          <Text style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}>
            {page.summary}
          </Text>
        )}
        <CmsBlocks blocks={page.blocks} testID="cms-page-blocks" />
      </View>
    </Screen>
  );
}
