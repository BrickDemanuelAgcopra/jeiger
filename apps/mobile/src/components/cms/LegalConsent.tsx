/**
 * "We have updated our policies" — the consent prompt (TASK-094h · `CMS-1`;
 * the web's `LegalConsent`, P90b; ADR-116 §5).
 *
 * Drawn from `GET /me/legal`'s `needsAcceptance` (`legalDocumentsToAccept`,
 * contracts): a version an editor marked `requiresAcceptance` was published
 * after this account last accepted. It **informs and blocks nothing** (PRD §12
 * q728) — a card at the top of Home, not a modal over the app — because
 * nothing says an account that has not accepted loses access, and a sheet that
 * could not be closed would be exactly that.
 *
 * Each row carries the version the person was shown, read with the document
 * itself (its title, what changed and the language it was served in, which
 * the acceptance records). The API refuses a version that stopped being
 * current in the meantime (409), and the row says so and re-reads rather than
 * recording agreement to a text nobody showed them. The acceptance row records
 * `platform: ios|android` (`lib/platform.ts`).
 *
 * Re-read on every focus, so reading the document and coming back finds the
 * prompt still there, and accepting elsewhere removes it.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useFocusEffect, type Href } from 'expo-router';
import { legalDocumentsToAccept, legalPath, type LegalDocumentKind } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { acceptLegalDocument, isStaleVersion, legalDocument, myLegalStatus } from '@/lib/api/cms';
import { describeError } from '@/lib/api/describe';
import { CMS_COPY, LEGAL_KIND_LABELS } from '@/lib/cms-copy';

export interface LegalConsentItem {
  readonly kind: LegalDocumentKind;
  readonly version: number;
  /** The document's own title, or `null` if it could not be read — the kind's label then. */
  readonly title: string | null;
  readonly changeSummary: string | null;
  /** The language the document was served in, recorded with the acceptance. */
  readonly locale: string | null;
}

/** The rows to ask about: the status, then each document read for its title. */
export async function consentItems(): Promise<readonly LegalConsentItem[]> {
  const wanted = legalDocumentsToAccept(await myLegalStatus());
  return Promise.all(
    wanted.map(async ({ kind, version }) => {
      const document = await legalDocument(kind).catch(() => null);
      // Only a document read at the version being asked about lends its words.
      const same = document !== null && document.version === version ? document : null;
      return {
        kind,
        version,
        title: same?.title ?? null,
        changeSummary: same?.changeSummary ?? null,
        locale: same?.locale ?? null,
      };
    }),
  );
}

export function LegalConsent() {
  const theme = useTheme();
  const [items, setItems] = useState<readonly LegalConsentItem[]>([]);

  const read = useCallback(async (): Promise<void> => {
    try {
      setItems(await consentItems());
    } catch {
      // `/me/legal` informs; one that cannot be read asks nothing.
      setItems([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (items.length === 0) return null;
  return (
    <View
      accessibilityRole="summary"
      style={{
        gap: theme.space[3],
        padding: theme.space[3],
        borderRadius: theme.radius.input,
        borderWidth: 1,
        borderColor: theme.colors.warning,
        // Card-glass colour, the warning kept on the rim (TASK-117u4).
        backgroundColor: theme.colors.glass,
      }}
      testID="legal-consent"
    >
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.title, color: theme.colors.foreground }}
      >
        {CMS_COPY.consentHeading}
      </Text>
      {items.map((item) => (
        <ConsentRow key={item.kind} item={item} onDone={read} />
      ))}
    </View>
  );
}

function ConsentRow({
  item,
  onDone,
}: {
  readonly item: LegalConsentItem;
  readonly onDone: () => Promise<void>;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const title = item.title ?? LEGAL_KIND_LABELS[item.kind];

  const accept = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await acceptLegalDocument({ kind: item.kind, version: item.version, locale: item.locale });
      await onDone();
    } catch (caught) {
      if (isStaleVersion(caught)) {
        setProblem(CMS_COPY.consentStale);
        await onDone();
      } else {
        setProblem(describeError(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID={`legal-consent-${item.kind}`}>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
        {CMS_COPY.consentBody(title)}
      </Text>
      <Pressable
        accessibilityRole="link"
        onPress={() => router.push(legalPath(item.kind) as Href)}
        style={{ alignSelf: 'flex-start' }}
        testID={`legal-consent-read-${item.kind}`}
      >
        <Text
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foreground,
            textDecorationLine: 'underline',
          }}
        >
          {CMS_COPY.consentRead(title)}
        </Text>
      </Pressable>
      {item.changeSummary === null ? null : (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          {item.changeSummary}
        </Text>
      )}
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          testID={`legal-consent-problem-${item.kind}`}
        >
          {problem}
        </Text>
      )}
      <Button
        size="sm"
        onPress={() => void accept()}
        disabled={busy}
        style={{ alignSelf: 'flex-start' }}
        testID={`legal-consent-accept-${item.kind}`}
      >
        {busy ? CMS_COPY.consentPending : CMS_COPY.consentAccept(title)}
      </Button>
    </View>
  );
}
