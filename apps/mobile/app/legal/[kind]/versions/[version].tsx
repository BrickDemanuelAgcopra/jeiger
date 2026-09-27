/**
 * `/legal/:kind/versions/:version` — one published version, the text somebody
 * accepted (TASK-094h · `CMS-1`). A superseded one says so and links to the
 * current version. `LegalScreen` explains the rest.
 */

import { useLocalSearchParams } from 'expo-router';

import { LegalScreen } from '@/components/cms/LegalScreen';

export default function LegalDocumentVersion() {
  const { kind, version } = useLocalSearchParams<{ kind: string; version: string }>();
  return <LegalScreen kindSegment={kind} versionSegment={version} />;
}
