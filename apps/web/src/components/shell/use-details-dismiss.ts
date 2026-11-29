'use client';

/**
 * Close a header `<details>` menu the way a menu closes (TASK-117c, shared at
 * TASK-249): on a followed link inside it (the layout survives client
 * navigation, so nothing else would), a press outside it, Escape (focus back
 * on its summary) and the browser's back button. Without JavaScript the
 * `<details>` still opens and closes on its own summary.
 */

import { useEffect, type RefObject } from 'react';

export function useDetailsDismiss(details: RefObject<HTMLDetailsElement | null>): void {
  useEffect(() => {
    function close(): void {
      details.current?.removeAttribute('open');
    }
    function onPointerDown(event: PointerEvent): void {
      const element = details.current;
      if (element?.open === true && !element.contains(event.target as Node)) close();
    }
    function onClick(event: MouseEvent): void {
      const link = (event.target as Element | null)?.closest('a');
      if (link != null && details.current?.contains(link) === true) close();
    }
    function onKeyDown(event: KeyboardEvent): void {
      const element = details.current;
      if (event.key === 'Escape' && element?.open === true) {
        close();
        element.querySelector('summary')?.focus();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', close);
    };
  }, [details]);
}
