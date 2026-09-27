/**
 * The platform this phone names itself as (`FLAG_PLATFORMS`' vocabulary).
 *
 * One function for every place the phone states it (TASK-094h): the flag
 * read's `platform` query, the analytics beacon's `x-jeiger-platform`, and
 * the reads whose answer targets a platform — the masonry's and search's
 * sponsored cards, `GET /ads/serve`, a click report, the CMS menu and
 * announcements, and the legal acceptance row (PRD §12 q505: a request that
 * states no platform matches no platform-targeted campaign, and a CMS item
 * naming a platform is hidden from a request that names none).
 *
 * It grants nothing: a platform only ever narrows where something is drawn.
 */

import { Platform } from 'react-native';

export type PhonePlatform = 'ios' | 'android';

export function clientPlatform(os: string = Platform.OS): PhonePlatform {
  return os === 'ios' ? 'ios' : 'android';
}
