/**
 * The skip link — WCAG 2.1 AA, 2.4.1 Bypass Blocks.
 *
 * The first focusable thing in the document, so a keyboard or screen-reader
 * user can jump past the header's navigation instead of tabbing through it on
 * every page. It is visually hidden until focused, which is what
 * `.jg-skip-link` in `@jeiger/ui/styles.css` implements — clipped rather than
 * `display: none`, because a `display: none` element cannot receive focus and
 * the link would never appear.
 *
 * `#main-content` is the id `(consumer)/layout.tsx` and `(auth)/layout.tsx` put
 * on their `<main>`. A skip link pointing at an id that does not exist is worse
 * than no skip link — it announces a bypass that does nothing — so
 * `test/a11y/landmarks.test.tsx` asserts the pair.
 */

import { useTranslations } from 'next-intl';

/** The single anchor every layout's `<main>` carries. */
export const MAIN_CONTENT_ID = 'main-content';

export function SkipLink(): React.JSX.Element {
  const t = useTranslations('app');

  return (
    <a href={`#${MAIN_CONTENT_ID}`} className="jg-skip-link">
      {t('skipToContent')}
    </a>
  );
}
