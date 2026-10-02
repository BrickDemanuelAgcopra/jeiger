/**
 * `/businesses/:id` — the path `adDestinationOf` names for a sponsored listing
 * (P79), and one the iOS association already claims — opened as the listing
 * screen (TASK-094h; the web's q839 redirect, on the phone).
 *
 * `/biz/[slug]` reads `GET /businesses/:idOrSlug`, so the id is a slug as far
 * as that screen is concerned and nothing is looked up here. A `<Redirect>`
 * replaces the route before anything is drawn (`app/index.tsx` says why).
 * An organization's sponsored press carries its unit's id (`jeiger_unit`,
 * q987), and the move keeps it for the listing's Website button.
 */

import { Redirect, useLocalSearchParams } from 'expo-router';
import { AD_UNIT_PARAM, adUnitParamOf } from '@jeiger/contracts';

export default function BusinessById() {
  const params = useLocalSearchParams<{ businessId: string; [AD_UNIT_PARAM]?: string }>();
  const unit = adUnitParamOf(params[AD_UNIT_PARAM]);
  return (
    <Redirect
      href={{
        pathname: '/biz/[slug]',
        params: {
          slug: params.businessId,
          ...(unit === undefined ? {} : { [AD_UNIT_PARAM]: unit }),
        },
      }}
    />
  );
}
