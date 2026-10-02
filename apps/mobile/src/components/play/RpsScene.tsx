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
 * A floor and grid in the skin's colours, a glow ring that is the pick window
 * (its arc bound to the server's `closesAt` through `pose.ring`, never to a
 * local start time), and two hands built from primitives — no model file, no
 * loader, nothing fetched. A sealed pick is a translucent cube around the
 * hand; a resolved cycle lights the winning hand and raises it. Under reduced
 * motion nothing tweens or idles: poses snap and the canvas renders on demand.
 *
 * The scene draws; it never decides. Every colour and every raise comes from
 * a `ScenePose`, and the pose comes from the server's outcome.
 */

import '@/components/play/three-jsx';
import { useFrame, useThree } from '@react-three/fiber/native';
import { useEffect, useRef } from 'react';
import type { Group, Mesh } from 'three';
import type { HandPose, RpsHandKind, ScenePose } from '@jeiger/contracts';

import type { ArenaPalette } from '@/lib/game/cosmetics';

export interface RpsSceneProps {
  readonly pose: ScenePose;
  readonly palette: ArenaPalette;
  readonly reducedMotion: boolean;
}

const HAND_Y = 1;
const RAISED_Y = 1.7;
const LOWERED_Y = HAND_Y - 0.2;
const SEAL_OPACITY = 0.35;
const RING_INNER = 2.3;
const RING_OUTER = 2.55;
const RING_SEGMENTS = 96;
/** How fast a hand eases to its target height and size, per frame. */
const EASE = 0.12;

/** Which shape a hand shows for a pose: the pick when it may be seen, else a fist. */
export function shapeFor(pose: HandPose): RpsHandKind | 'fist' {
  const kind = pose.shown || (pose.kind !== null && !pose.sealed) ? pose.kind : null;
  return kind ?? 'fist';
}

/** Where a hand sits and how big it is, for a pose — the tween's target. */
export function handTarget(pose: HandPose): { y: number; scale: number } {
  switch (pose.lit) {
    case 'win':
      return { y: RAISED_Y, scale: 1.15 };
    case 'loss':
      return { y: LOWERED_Y, scale: 0.9 };
    default:
      return { y: HAND_Y, scale: 1 };
  }
}

/** What a hand is painted with, for a pose. */
export function handPaint(
  pose: HandPose,
  palette: ArenaPalette,
  /** This hand's seat's glow (P102c); the arena's own by default. */
  glow: string = palette.glow,
): { readonly color: string; readonly emissive: string; readonly emissiveIntensity: number } {
  switch (pose.lit) {
    case 'win':
      return { color: glow, emissive: glow, emissiveIntensity: 0.6 };
    case 'loss':
      return { color: palette.dim, emissive: palette.floor, emissiveIntensity: 0 };
    default:
      return { color: palette.hand, emissive: palette.floor, emissiveIntensity: 0 };
  }
}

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

function Skin({ paint }: { paint: ReturnType<typeof handPaint> }) {
  return (
    <meshStandardMaterial
      color={paint.color}
      emissive={paint.emissive}
      emissiveIntensity={paint.emissiveIntensity}
      roughness={0.45}
      metalness={0.2}
    />
  );
}

function Hand({
  pose,
  x,
  facing,
  palette,
  glow,
  reducedMotion,
  seed,
}: {
  pose: HandPose;
  /** The lit colour: this seat's skin. */
  glow: string;
  x: number;
  /** `1` faces the camera; `-1` faces the opponent. */
  facing: 1 | -1;
  palette: ArenaPalette;
  reducedMotion: boolean;
  /** Offsets the idle bob so the two hands do not move in step. */
  seed: number;
}) {
  const group = useRef<Group>(null);
  const seal = useRef<Mesh>(null);
  const shape = shapeFor(pose);
  const target = handTarget(pose);
  const paint = handPaint(pose, palette, glow);

  // Under reduced motion the pose is applied at once: no tween, no idle.
  useEffect(() => {
    if (!reducedMotion || group.current === null) return;
    group.current.position.y = target.y;
    group.current.scale.setScalar(target.scale);
  }, [reducedMotion, target.y, target.scale]);

  useFrame((state) => {
    const node = group.current;
    if (node === null || reducedMotion) return;
    const t = state.clock.getElapsedTime();
    const bob = Math.sin(t * 1.6 + seed) * 0.06;
    node.position.y += (target.y + bob - node.position.y) * EASE;
    const scale = node.scale.x + (target.scale - node.scale.x) * EASE;
    node.scale.setScalar(scale);
    if (seal.current !== null) seal.current.rotation.y = t * 0.6 * facing;
  });

  return (
    <group ref={group} position={[x, HAND_Y, 0]} rotation={[0, facing < 0 ? Math.PI : 0, 0]}>
      <mesh visible={shape === 'fist'}>
        <sphereGeometry args={[0.42, 24, 16]} />
        <Skin paint={paint} />
      </mesh>
      <mesh visible={shape === 'rock'}>
        <icosahedronGeometry args={[0.55, 1]} />
        <Skin paint={paint} />
      </mesh>
      <mesh visible={shape === 'paper'}>
        <boxGeometry args={[1.1, 0.08, 1.3]} />
        <Skin paint={paint} />
      </mesh>
      <group visible={shape === 'scissors'}>
        <mesh position={[-0.22, 0, 0]} rotation={[0, 0, 0.45]}>
          <boxGeometry args={[0.18, 1, 0.18]} />
          <Skin paint={paint} />
        </mesh>
        <mesh position={[0.22, 0, 0]} rotation={[0, 0, -0.45]}>
          <boxGeometry args={[0.18, 1, 0.18]} />
          <Skin paint={paint} />
        </mesh>
      </group>
      <mesh ref={seal} visible={pose.sealed && !pose.shown}>
        <boxGeometry args={[1.5, 1.5, 1.5]} />
        <meshStandardMaterial
          color={palette.hand}
          transparent
          opacity={SEAL_OPACITY}
          roughness={0.1}
        />
      </mesh>
    </group>
  );
}

export function RpsScene({ pose, palette, reducedMotion }: RpsSceneProps) {
  const invalidate = useThree((state) => state.invalidate);
  // On demand under reduced motion: one frame per render — every render of
  // this component is a new pose or palette — and none while idle. Under
  // `frameloop="always"` the call is a no-op.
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

      <Hand
        pose={pose.me}
        x={-1.7}
        facing={1}
        palette={palette}
        glow={palette.hands.me}
        reducedMotion={reducedMotion}
        seed={0}
      />
      <Hand
        pose={pose.opponent}
        x={1.7}
        facing={-1}
        palette={palette}
        glow={palette.hands.opponent}
        reducedMotion={reducedMotion}
        seed={1.3}
      />
    </>
  );
}
