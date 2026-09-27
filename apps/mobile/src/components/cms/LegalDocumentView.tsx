/**
 * One version of a legal document (TASK-094h · `CMS-1`; feature map §35 row 3;
 * the web's `LegalDocumentArticle`, P90b). Shared by `/legal/:kind` and
 * `/legal/:kind/versions/:version`, which differ only in which version they
 * read.
 *
 * The version and the date it took effect are stated first, because a legal
 * text without them cannot be quoted back to anybody. A superseded version
 * says so and links to the current one — it stays readable, since an
 * account's acceptance names it.
 */

import { Pressable, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { legalPath, type LegalDocumentView } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { CmsBlocks } from '@/components/cms/CmsBlocks';
import { CMS_COPY } from '@/lib/cms-copy';

export function LegalDocumentBody({ document }: { readonly document: LegalDocumentView }) {
  const theme = useTheme();
  const effective = new Date(document.publishedAt).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <View
      style={{ gap: theme.space[4] }}
      testID={`legal-document-${document.kind}-v${String(document.version)}`}
    >
      <Text
        style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
        testID="legal-version"
      >
        {`${CMS_COPY.legalVersion(document.version)} · ${CMS_COPY.legalEffective(effective)}`}
      </Text>

      {document.superseded ? (
        <View
          accessibilityRole="summary"
          style={{
            gap: theme.space[1],
            padding: theme.space[3],
            borderRadius: theme.radius.input,
            borderWidth: 1,
            borderColor: theme.colors.warning,
          }}
          testID="legal-superseded"
        >
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {CMS_COPY.legalSuperseded}
          </Text>
          <Pressable
            accessibilityRole="link"
            onPress={() => router.push(legalPath(document.kind) as Href)}
            style={{ alignSelf: 'flex-start' }}
            testID="legal-read-current"
          >
            <Text
              style={{
                ...theme.type.bodySm,
                color: theme.colors.foreground,
                textDecorationLine: 'underline',
              }}
            >
              {CMS_COPY.legalReadCurrent}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {document.changeSummary === null ? null : (
        <View
          style={{
            gap: theme.space[1],
            padding: theme.space[3],
            borderRadius: theme.radius.input,
            backgroundColor: theme.colors.surfaceMuted,
          }}
        >
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.title, color: theme.colors.foreground }}
          >
            {CMS_COPY.legalChanges}
          </Text>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {document.changeSummary}
          </Text>
        </View>
      )}

      <CmsBlocks blocks={document.blocks} testID="legal-blocks" />
    </View>
  );
}
