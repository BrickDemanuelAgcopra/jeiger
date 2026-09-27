/**
 * A legal document's screen (TASK-094h · `CMS-1`; feature map §35 row 3) —
 * `/legal/:kind` reads the current version and `/legal/:kind/versions/:v` the
 * one somebody accepted. One component for both route files, which then
 * export nothing but their screen.
 *
 * Public: a legal text is for everybody, signed in or not. A kind or a version
 * that is not one is "not found" without asking the API; a kind never
 * published is a sentence rather than a not-found (the kind itself is public
 * knowledge, the web's `LegalNotPublished`); anything else offers a retry.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { legalKindOf, legalVersionOf, type LegalDocumentView } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { LegalDocumentBody } from '@/components/cms/LegalDocumentView';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { legalDocument, legalDocumentVersion } from '@/lib/api/cms';
import { describeError } from '@/lib/api/describe';
import { CMS_COPY, LEGAL_KIND_LABELS } from '@/lib/cms-copy';

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'found'; readonly document: LegalDocumentView }
  | { readonly kind: 'unpublished' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'failed'; readonly message: string };

export function LegalScreen({
  kindSegment,
  versionSegment,
}: {
  readonly kindSegment: string | undefined;
  /** Absent for the current version. */
  readonly versionSegment?: string | undefined;
}) {
  const theme = useTheme();
  const [state, setState] = useState<Loaded>({ kind: 'loading' });
  const kind = legalKindOf(kindSegment ?? '');
  const wantsVersion = versionSegment !== undefined;
  const version = wantsVersion ? legalVersionOf(versionSegment) : null;

  const read = useCallback(async (): Promise<void> => {
    if (kind === null || (wantsVersion && version === null)) {
      setState({ kind: 'invalid' });
      return;
    }
    try {
      const document =
        version === null ? await legalDocument(kind) : await legalDocumentVersion(kind, version);
      if (document !== null) setState({ kind: 'found', document });
      // A version that does not exist is not found; a kind nobody published is a sentence.
      else setState(version === null ? { kind: 'unpublished' } : { kind: 'invalid' });
    } catch (caught) {
      setState({ kind: 'failed', message: describeError(caught) });
    }
  }, [kind, version, wantsVersion]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const fallbackTitle = kind === null ? CMS_COPY.legalHeading : LEGAL_KIND_LABELS[kind];

  if (state.kind === 'found') {
    return (
      <Screen scroll insetBottom testID="legal-screen">
        <ScreenHeader title={state.document.title} />
        <View style={{ paddingHorizontal: theme.space[4] }}>
          <LegalDocumentBody document={state.document} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen testID="legal-screen">
      <ScreenHeader title={fallbackTitle} />
      {state.kind === 'loading' ? <Loading /> : null}
      {state.kind === 'unpublished' ? (
        <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[2] }}>
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.h3, color: theme.colors.foreground }}
          >
            {CMS_COPY.legalNotPublishedTitle}
          </Text>
          <Text
            style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}
            testID="legal-not-published"
          >
            {CMS_COPY.legalNotPublished}
          </Text>
        </View>
      ) : null}
      {state.kind === 'invalid' ? (
        <ErrorState message={CMS_COPY.pageNotFound} testID="legal-missing" />
      ) : null}
      {state.kind === 'failed' ? (
        <ErrorState message={state.message} onRetry={() => void read()} />
      ) : null}
    </Screen>
  );
}
