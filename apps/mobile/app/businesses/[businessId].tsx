/**
 * `/businesses/:id` — the path `adDestinationOf` names for a sponsored listing
 * (P79), and one the iOS association already claims — opened as the listing
 * screen (TASK-094h; the web's q839 redirect, on the phone).
 *
 * `/biz/[slug]` reads `GET /businesses/:idOrSlug`, so the id is a slug as far
 * as that screen is concerned and nothing is looked up here. A `<Redirect>`
 * replaces the route before anything is drawn (`app/index.tsx` says why).
 */

import { Redirect, useLocalSearchParams } from 'expo-router';

export default function BusinessById() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return <Redirect href={{ pathname: '/biz/[slug]', params: { slug: businessId } }} />;
}
