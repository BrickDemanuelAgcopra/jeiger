/**
 * The phone arena page's body (TASK-302), drawn once at build time by
 * `scripts/build-phone-arena.mjs`: the same layers, in the same order, as
 * `face-off.tsx`. `arena-page.ts` finds each by its `data-arena`.
 */
import { RPS_HANDS } from '@jeiger/contracts';
import { RpsCharacter } from '@jeiger/ui';

import { COIN_PX, SEAT_PX } from '@/components/play/face-off-motion';
import { SignalCoin } from '@/components/play/signal-coin';

const COINS = Array.from({ length: 6 }, (_, i) => ({
  id: `coin-${i}`,
  kind: RPS_HANDS[i % 3] ?? 'rock',
}));

export function ArenaMarkup() {
  return (
    <div data-arena="stage" aria-hidden>
      <canvas data-arena="back" />
      <span data-arena="probe" hidden />
      {(['me', 'opponent'] as const).map((side) => (
        <div
          key={side}
          data-arena={side}
          data-seat=""
          style={{ width: SEAT_PX.width, visibility: 'hidden' }}
        >
          <RpsCharacter
            kind="rock"
            style={{
              display: 'block',
              width: '100%',
              height: 'auto',
              aspectRatio: '240 / 290',
              transform: side === 'opponent' ? 'scaleX(-1)' : undefined,
            }}
          />
        </div>
      ))}
      <canvas data-arena="front" />
      <div data-arena="ring">
        {COINS.map(({ id, kind }) => (
          <SignalCoin
            key={id}
            kind={kind}
            data-ring-coin=""
            className="absolute"
            style={{
              left: 0,
              top: 0,
              width: COIN_PX,
              height: COIN_PX,
              margin: `${-COIN_PX / 2}px 0 0 ${-COIN_PX / 2}px`,
              opacity: 0,
              fontSize: '12px',
              willChange: 'transform, filter',
            }}
          />
        ))}
      </div>
      <div data-arena="says">
        <span data-arena="call" />
      </div>
    </div>
  );
}
