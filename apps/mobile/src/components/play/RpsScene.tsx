/**
 * The 3D arena's scene, on React Three Fiber over `expo-gl` (PDD §9.3;
 * P63 · TASK-063).
 *
 * ## R3F here, `three` alone on the web
 *
 * PRD RPS-2 and PDD §9.3 name React Three Fiber. Its stable release (9.7.0)
 * peers on `react >=19 <19.3` and `scheduler ^0.27`; the web runs React 19.3
 * on scheduler 0.28 and had to drive `three` by hand (ADR-070 §1, PRD §12
 * q351). This app runs React 19.2.3 on scheduler 0.27.0 — the SDK 57 pins —
 * so R3F fits without an override, and its native `Canvas` is the one thing
 * that already knows how to hand a `WebGLRenderer` an `expo-gl` context and
 * call `endFrameEXP` after every frame. Two scene implementations in the repo
 * is the cost; both apply the **same** `ScenePose` from `@jeiger/contracts`,
 * so a difference between them is a difference of geometry, never of meaning.
 *
 * ## What the scene is
 *
 * A floor and grid in the skin's colours, and a glow ring that is the pick
 * window (its arc bound to the server's `closesAt` through `pose.ring`, never
 * to a local start time). The hands are not in the scene: since TASK-155 (PRD
 * §12 q1251) they are the cartoon characters of `FaceOff.tsx`, standing over
 * this canvas, as on the web. The canvas renders on demand.
 *
 * The scene draws; it never decides. Every colour comes from a `ScenePose`,
 * and the pose comes from the server's outcome.
 */

import '@/components/play/three-jsx';
import { useThree } from '@react-three/fiber/native';
import { useEffect } from 'react';
import type { ScenePose } from '@jeiger/contracts';

import type { ArenaPalette } from '@/lib/game/cosmetics';

export interface RpsSceneProps {
  readonly pose: ScenePose;
  readonly palette: ArenaPalette;
}

const RING_INNER = 2.3;
const RING_OUTER = 2.55;
const RING_SEGMENTS = 96;

/** The ring's arc and colour for a pose. */
export function ringFor(
  pose: ScenePose,
  palette: ArenaPalette,
): { readonly arc: number; readonly color: string; readonly visible: boolean } {
  const fraction = pose.ring ?? (pose.mood === 'waiting' ? 1 : 0);
  const color = pose.urgent
    ? palette.danger
    : pose.mood === 'waiting'
      ? palette.accent
      : palette.glow;
  return { arc: Math.max(0.0001, fraction) * Math.PI * 2, color, visible: fraction > 0 };
}

export function RpsScene({ pose, palette }: RpsSceneProps) {
  const invalidate = useThree((state) => state.invalidate);
  // On demand: one frame per render — every render of this component is a new
  // pose or palette — and none while idle.
  useEffect(() => {
    invalidate();
  });

  const ring = ringFor(pose, palette);

  return (
    <>
      <color attach="background" args={[palette.floor]} />
      <ambientLight intensity={0.7} />
      <directionalLight position={[0, 6, 4]} intensity={1.4} />

      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[16, 16]} />
        <meshStandardMaterial color={palette.floor} roughness={0.45} metalness={0.2} />
      </mesh>
      <gridHelper args={[16, 24, palette.grid, palette.grid]} position={[0, 0.01, 0]} />

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} visible={ring.visible}>
        <ringGeometry args={[RING_INNER, RING_OUTER, RING_SEGMENTS, 1, 0, ring.arc]} />
        <meshStandardMaterial
          color={ring.color}
          emissive={ring.color}
          emissiveIntensity={0.8}
          roughness={0.45}
          metalness={0.2}
        />
      </mesh>
    </>
  );
}
