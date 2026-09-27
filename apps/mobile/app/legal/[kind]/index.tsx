/**
 * `/legal/:kind` — the current version of a legal document (TASK-094h ·
 * `CMS-1`). Where the consent prompt's "Read the …" and Settings ▸ Legal lead.
 * `LegalScreen` explains the rest.
 */

import { useLocalSearchParams } from 'expo-router';

import { LegalScreen } from '@/components/cms/LegalScreen';

export default function CurrentLegalDocument() {
  const { kind } = useLocalSearchParams<{ kind: string }>();
  return <LegalScreen kindSegment={kind} />;
}
