/* oxlint-disable no-await-in-loop -- one set of pictures is shown at a time, on
   purpose: each waits for the one before it to leave. */
'use client';

/**
 * Product pictures in water around the sign-up and sign-in forms (TASK-306,
 * TASK-307, PRD §12 q1509, q1510).
 *
 * Three at a time, each a different size and a different form of water, in new
 * places every time. A set is whole for three seconds, then gives way to three
 * other products.
 *
 * ## Decoration, and it behaves like it
 *
 * - Hidden from assistive technology and from the pointer, drawn behind the
 *   form, and never under it: `placePictures` keeps clear of the logo, the card
 *   and the "Hide pictures" button, so no words are read over a picture.
 * - A set is shown only once its pictures have loaded, so nobody watches an
 *   empty shape. A picture that fails is dropped for the visit.
 * - "Hide pictures" stops it (WCAG 2.2.2: content that changes by itself for
 *   more than five seconds). Under reduced motion one still set is drawn.
 * - Nothing runs in a tab nobody is looking at.
 *
 * ## The marker
 *
 * The page's card is its own stacking context, so the pictures are drawn into
 * the auth shell around it. The marker this renders in place is in the server's
 * HTML, and the shell reads it (`has-[…]`) to leave room above and below the
 * card on a phone from the first paint rather than after it.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import {
  LIQUID_BOX,
  LIQUID_KINDS,
  LIQUID_SHOW,
  liquidPath,
  pickFresh,
  placePictures,
  type LiquidKind,
  type PicturePlacement,
  type ShowcasePicture,
} from '@jeiger/contracts';

const { count: COUNT, staggerMs: STAGGER_MS } = LIQUID_SHOW;
const PICTURE_MS = LIQUID_SHOW.holdMs + 2 * LIQUID_SHOW.fadeMs;
const FRAME_MS = 33;

const SHELL = '[data-slot="auth-shell"]';
const REDUCED = '(prefers-reduced-motion: reduce)';

interface Shown {
  readonly picture: ShowcasePicture;
  readonly src: string;
  readonly kind: LiquidKind;
  readonly seed: number;
  readonly place: PicturePlacement;
}

interface Scene {
  readonly id: number;
  readonly shell: Element;
  readonly still: boolean;
  readonly shown: readonly Shown[];
}

export function LiquidProducts({
  pictures,
}: {
  readonly pictures: readonly ShowcasePicture[];
}): React.JSX.Element {
  const t = useTranslations('auth.register');
  const [scene, setScene] = useState<Scene | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const shell = document.querySelector(SHELL);
    if (shell === null || hidden) return;

    const stop = new AbortController();
    void play(shell, pictures, setScene, stop.signal);
    return () => stop.abort();
  }, [pictures, hidden]);

  return (
    <>
      <span hidden data-slot="liquid-products" />
      {scene === null
        ? null
        : createPortal(
            <>
              {hidden ? null : (
                <div
                  aria-hidden="true"
                  data-slot="liquid-stage"
                  className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
                >
                  {scene.shown.map((item, index) => (
                    <LiquidPicture
                      key={`${scene.id}:${item.picture.id}`}
                      item={item}
                      delay={index * STAGGER_MS}
                      still={scene.still}
                    />
                  ))}
                </div>
              )}
              {scene.still ? null : (
                <button
                  type="button"
                  className="absolute right-4 bottom-3 rounded-md px-2 py-1 text-xs text-foreground-muted underline underline-offset-2"
                  onClick={() => {
                    setHidden((value) => !value);
                    // Shown again starts with a new set, not the one put away.
                    setScene({ ...scene, shown: [] });
                  }}
                >
                  {hidden ? t('showPictures') : t('hidePictures')}
                </button>
              )}
            </>,
            scene.shell,
          )}
    </>
  );
}

/** Set after set until `signal` aborts; one set only under reduced motion. */
async function play(
  shell: Element,
  pictures: readonly ShowcasePicture[],
  show: (scene: Scene) => void,
  signal: AbortSignal,
): Promise<void> {
  const still = globalThis.matchMedia(REDUCED).matches;
  let usable = pictures;
  let last: readonly ShowcasePicture[] = [];

  for (let id = 1; !signal.aborted && usable.length >= COUNT; id += 1) {
    await visible(signal);

    const places = placesIn(shell);
    const picked = pickFresh(usable, last, places.length, Math.random);
    const kinds = pickFresh(LIQUID_KINDS, [], places.length, Math.random);
    const next = places.flatMap((place, index): Shown[] => {
      const [picture, kind] = [picked[index], kinds[index]];
      if (picture === undefined || kind === undefined) return [];
      const sharp = place.size * globalThis.devicePixelRatio > picture.small.width;
      const src = sharp ? picture.large.url : picture.small.url;
      return [{ picture, src, kind, seed: Math.random(), place }];
    });

    const loaded = await Promise.all(next.map(async (item) => load(item.src)));
    const broken = new Set(
      next.flatMap((item, index) => (loaded[index] === true ? [] : [item.picture.id])),
    );
    usable = usable.filter((picture) => !broken.has(picture.id));
    if (signal.aborted) return;

    const shown = next.filter((item) => !broken.has(item.picture.id));
    last = shown.map((item) => item.picture);
    show({ id, shell, still, shown });
    if (still) return;
    // A page with no room right now (a phone turned sideways) is asked again.
    await wait(PICTURE_MS + STAGGER_MS * (COUNT - 1), signal);
  }
}

/** Free spots around the logo and the card, in the shell's own coordinates. */
function placesIn(shell: Element): readonly PicturePlacement[] {
  const area = shell.getBoundingClientRect();
  const obstacles = [...shell.querySelectorAll(':scope > main, :scope > a')].map((element) => {
    const box = element.getBoundingClientRect();
    return { x: box.x - area.x, y: box.y - area.y, width: box.width, height: box.height };
  });
  // The corner "Hide pictures" sits in; it is not drawn yet when the first set is placed.
  obstacles.push({ x: area.width - 144, y: area.height - 44, width: 144, height: 44 });
  return placePictures({ area, obstacles, count: COUNT, random: Math.random });
}

async function load(src: string): Promise<boolean> {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
    return true;
  } catch {
    return false;
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** Resolves once the tab is being looked at. */
function visible(signal: AbortSignal): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener('visibilitychange', () => resolve(), { once: true, signal });
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

function LiquidPicture({
  item,
  delay,
  still,
}: {
  readonly item: Shown;
  readonly delay: number;
  readonly still: boolean;
}): React.JSX.Element {
  const id = useId();
  const clip = useRef<SVGPathElement>(null);
  const rim = useRef<SVGPathElement>(null);
  const { kind, seed, place, src } = item;
  const first = liquidPath(kind, seed, 0);

  useEffect(() => {
    if (still) return;
    let frame = 0;
    let drawn = 0;
    const began = performance.now();

    const draw = (now: number): void => {
      frame = requestAnimationFrame(draw);
      if (now - drawn < FRAME_MS) return;
      drawn = now;
      const path = liquidPath(kind, seed, (now - began) / 1_000);
      clip.current?.setAttribute('d', path);
      rim.current?.setAttribute('d', path);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [kind, seed, still]);

  return (
    <svg
      viewBox={`0 0 ${LIQUID_BOX} ${LIQUID_BOX}`}
      width={place.size}
      height={place.size}
      data-slot="liquid-picture"
      data-kind={kind}
      className={still ? 'absolute' : 'liquid-picture absolute'}
      style={{
        left: place.x,
        top: place.y,
        animationDuration: `${PICTURE_MS}ms`,
        animationDelay: `${delay}ms`,
      }}
    >
      <defs>
        <clipPath id={id}>
          <path ref={clip} d={first} clipRule="evenodd" />
        </clipPath>
      </defs>
      <image
        href={src}
        width={LIQUID_BOX}
        height={LIQUID_BOX}
        preserveAspectRatio="xMidYMid slice"
        clipPath={`url(#${CSS.escape(id)})`}
      />
      {/* The light water catches at its edge. */}
      <path
        ref={rim}
        d={first}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        className="text-foreground opacity-40"
      />
    </svg>
  );
}
