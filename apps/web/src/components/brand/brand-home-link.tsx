/**
 * The storefront's mark, linking home (TASK-107g · `MON-4`): a white-label
 * brand's logo, or its name in the wordmark's type, or JEIGER's own wordmark on
 * the core — whatever `GET /brand` answered for this request's host.
 *
 * The link carries the name (`app.homeLink`), so the logo is `alt=""`: a screen
 * reader hears "Northwind home" once, not the name and then the image's.
 *
 * `unoptimized`: the optimiser refuses an SVG without `dangerouslyAllowSVG`, and
 * a logo is the one image most likely to be one. The address is already held to
 * the CDN's origin (`brandAssetSrc`), which `img-src` admits.
 *
 * On the core under its own name, the mark is JEIGER's handwritten logo
 * (TASK-231, `JeigerLogo`); `animated` traces it over and over, which the
 * sign-in pages ask for and the header does not. A renamed core or a brand
 * with no logo keeps the wordmark in its own name.
 */

import Image from 'next/image';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CORE_STOREFRONT } from '@jeiger/contracts';
import { JeigerLogo, Wordmark } from '@jeiger/ui';

import { brandAssetSrc } from '@/lib/brand-view';
import { storefront } from '@/lib/server/brand';
import { publicEnv } from '@/lib/server/env';

export async function BrandHomeLink({
  animated = false,
}: {
  /** Trace the logo continuously (the sign-in pages); still in the header. */
  animated?: boolean;
} = {}): Promise<React.JSX.Element> {
  const [shop, t] = await Promise.all([storefront(), getTranslations('app')]);
  const logo = brandAssetSrc(shop.logoUrl, publicEnv().cdnUrl);
  const core = shop.brand === null && shop.siteName === CORE_STOREFRONT.siteName;

  // TASK-252b: smaller on phones (~71 px wide below `sm`, ~61 px below 380 px,
  // not ~92), so the header's brand, two icons, List your business and Sign in
  // share one row down to a 360 px phone with room to spare.
  return (
    <Link href="/" aria-label={t('homeLink', { name: shop.siteName })} data-testid="brand-home">
      {logo === null && core ? (
        <JeigerLogo
          animated={animated}
          className={animated ? 'h-20' : 'h-6 min-[380px]:h-7 sm:h-9'}
        />
      ) : logo === null ? (
        <Wordmark name={shop.siteName} />
      ) : (
        <Image
          src={logo}
          alt=""
          width={160}
          height={32}
          unoptimized
          className="h-8 w-auto"
          data-testid="brand-logo"
        />
      )}
    </Link>
  );
}
