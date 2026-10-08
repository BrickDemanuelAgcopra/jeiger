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
 */

import Image from 'next/image';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Wordmark } from '@jeiger/ui';

import { brandAssetSrc } from '@/lib/brand-view';
import { storefront } from '@/lib/server/brand';
import { publicEnv } from '@/lib/server/env';

export async function BrandHomeLink(): Promise<React.JSX.Element> {
  const [shop, t] = await Promise.all([storefront(), getTranslations('app')]);
  const logo = brandAssetSrc(shop.logoUrl, publicEnv().cdnUrl);

  return (
    <Link href="/" aria-label={t('homeLink', { name: shop.siteName })} data-testid="brand-home">
      {logo === null ? (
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
