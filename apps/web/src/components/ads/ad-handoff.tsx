'use client';

/**
 * Hands a sponsored click's unit id on to the listing's own website (q987 ·
 * `ADS-3`; ADR-144 §5).
 *
 * An organization's sponsored link opens the listing with `?jeiger_unit=<id>`.
 * This records that id for the listing in `sessionStorage` — the tabs are real
 * links that drop the query, and the visitor may reach the Website button from
 * any of them — and adds it to every link on the page marked
 * `data-ad-handoff="<businessId>"`, both when the page opens and again at the
 * click, so a link React draws later carries it too. The brand's site reads it
 * and reports it to the Conversion API, which credits only a unit that was
 * really clicked; nothing here is trusted by the server.
 *
 * Renders nothing. Storage that throws (a private window, blocked site data)
 * is a link without the id, never a broken one.
 */

import { useEffect } from 'react';
import { AD_UNIT_PARAM, adUnitParamOf, websiteWithAdUnit } from '@jeiger/contracts';

const storageKey = (businessId: string): string => `jeiger:ad-unit:${businessId}`;

/** The unit this tab's visit to the listing came from, recording a fresh one. */
export function adHandoffFor(businessId: string): string | undefined {
  try {
    const fromLink = adUnitParamOf(
      new URLSearchParams(window.location.search).get(AD_UNIT_PARAM) ?? undefined,
    );
    if (fromLink !== undefined) {
      window.sessionStorage.setItem(storageKey(businessId), fromLink);
      return fromLink;
    }
    return adUnitParamOf(window.sessionStorage.getItem(storageKey(businessId)) ?? undefined);
  } catch {
    return undefined;
  }
}

/**
 * The same unit, read without recording it — for a render-time read
 * (`useSyncExternalStore`) that must not write (TASK-101p's counter code).
 */
export function readAdHandoff(businessId: string): string | undefined {
  try {
    return (
      adUnitParamOf(new URLSearchParams(window.location.search).get(AD_UNIT_PARAM) ?? undefined) ??
      adUnitParamOf(window.sessionStorage.getItem(storageKey(businessId)) ?? undefined)
    );
  } catch {
    return undefined;
  }
}

function handOn(anchor: HTMLAnchorElement): void {
  const businessId = anchor.dataset['adHandoff'];
  const href = anchor.getAttribute('href');
  if (businessId === undefined || href === null) return;
  const unit = adHandoffFor(businessId);
  if (unit !== undefined) anchor.setAttribute('href', websiteWithAdUnit(href, unit));
}

export function AdHandoff({ businessId }: { readonly businessId: string }): null {
  useEffect(() => {
    // Recorded on arrival, whatever the visitor clicks first.
    if (adHandoffFor(businessId) === undefined) return;
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[data-ad-handoff]')) {
      handOn(anchor);
    }
    const onClick = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest('a[data-ad-handoff]');
      if (anchor instanceof HTMLAnchorElement) handOn(anchor);
    };
    // Capture, so the href is right before the browser follows it.
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
    };
  }, [businessId]);
  return null;
}
