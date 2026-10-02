'use client';

/**
 * The 3D arena's scene, on `three` directly (PDD §9.3; P62 · TASK-062).
 *
 * ## Why not React Three Fiber
 *
 * PRD RPS-2 and PDD §9.3 name R3F. Its latest stable (9.7.0) caps React at
 * `<19.3` because it ships its own reconciler on `scheduler@0.27`, and this app
 * runs React 19.3 on `scheduler@0.28`; the only R3F that will take 19.3 is an
 * alpha. An override would put two schedulers under one renderer, and
 * CLAUDE.md allows neither an alpha nor an override. So the scene is `three`
 * driven from one hook, with R3F's shape kept on purpose — a pure
 * `poseFor(state)` and a scene that only applies a pose — so that swapping in
 * R3F later touches this file alone. PRD §12 q351, ADR-070.
 *
 * ## What the scene is
 *
 * A floor and grid in the skin's colours, a glow ring that is the pick window
 * (its arc bound to the server's `closesAt`, never to a local start time), and
 * two hands built from primitives — no model file, no loader, nothing to fetch
 * — one per seat. A sealed pick is a translucent cube around the hand; a
 * resolved cycle lights the winning hand and raises it. Under reduced motion
 * nothing tweens or idles: poses snap, and the loop renders only when a pose
 * changes.
 *
 * The scene draws; it never decides. Every colour and every raise comes from
 * a `ScenePose`, and the pose comes from the server's outcome.
 */

import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  RingGeometry,
  Scene,
  SphereGeometry,
  WebGLRenderer,
  type Material,
  type Object3D,
} from 'three';
import type { RpsHandKind } from '@jeiger/contracts';

import type { HandPose, ScenePose } from '@/lib/game/scene-pose';

export interface SceneHandle {
  apply(pose: ScenePose, reducedMotion: boolean): void;
  dispose(): void;
}

const DANGER = '#ef4444';
const DIM = '#3f3f46';
const IDLE_COLOR = '#e4e4e7';
const HAND_Y = 1;
const RAISED_Y = 1.7;
const SEAL_OPACITY = 0.35;

interface Hand {
  readonly group: Group;
  readonly shapes: Record<RpsHandKind | 'fist', Object3D>;
  readonly seal: Mesh;
  readonly materials: readonly MeshStandardMaterial[];
  targetY: number;
  targetScale: number;
}

function material(color: string): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color), roughness: 0.45, metalness: 0.2 });
}

function buildHand(x: number): Hand {
  const group = new Group();
  group.position.set(x, HAND_Y, 0);

  const skin = material(IDLE_COLOR);
  const fist = new Mesh(new SphereGeometry(0.42, 24, 16), skin);
  const rock = new Mesh(new IcosahedronGeometry(0.55, 1), skin);
  const paper = new Mesh(new BoxGeometry(1.1, 0.08, 1.3), skin);
  const scissors = new Group();
  const bladeA = new Mesh(new BoxGeometry(0.18, 1, 0.18), skin);
  const bladeB = new Mesh(new BoxGeometry(0.18, 1, 0.18), skin);
  bladeA.rotation.z = 0.45;
  bladeB.rotation.z = -0.45;
  bladeA.position.x = -0.22;
  bladeB.position.x = 0.22;
  scissors.add(bladeA, bladeB);

  const sealMaterial = new MeshStandardMaterial({
    color: new Color('#ffffff'),
    transparent: true,
    opacity: SEAL_OPACITY,
    roughness: 0.1,
  });
  const seal = new Mesh(new BoxGeometry(1.5, 1.5, 1.5), sealMaterial);
  seal.visible = false;

  group.add(fist, rock, paper, scissors, seal);
  return {
    group,
    shapes: { fist, rock, paper, scissors },
    seal,
    materials: [skin, sealMaterial],
    targetY: HAND_Y,
    targetScale: 1,
  };
}

function showShape(hand: Hand, kind: RpsHandKind | 'fist'): void {
  for (const [name, object] of Object.entries(hand.shapes)) object.visible = name === kind;
}

function applyHand(hand: Hand, pose: HandPose, glow: string): void {
  const kind = pose.shown || (pose.kind !== null && !pose.sealed) ? pose.kind : null;
  showShape(hand, kind ?? 'fist');
  hand.seal.visible = pose.sealed && !pose.shown;

  const skin = hand.materials[0]!;
  switch (pose.lit) {
    case 'win':
      skin.color.set(glow);
      skin.emissive.set(glow);
      skin.emissiveIntensity = 0.6;
      hand.targetY = RAISED_Y;
      hand.targetScale = 1.15;
      break;
    case 'loss':
      skin.color.set(DIM);
      skin.emissive.set('#000000');
      skin.emissiveIntensity = 0;
      hand.targetY = HAND_Y - 0.2;
      hand.targetScale = 0.9;
      break;
    default:
      skin.color.set(IDLE_COLOR);
      skin.emissive.set('#000000');
      skin.emissiveIntensity = 0;
      hand.targetY = HAND_Y;
      hand.targetScale = 1;
  }
}

function disposeObject(object: Object3D): void {
  object.traverse((child) => {
    const mesh = child as Partial<Mesh>;
    mesh.geometry?.dispose();
    const mat = mesh.material as Material | Material[] | undefined;
    if (Array.isArray(mat)) for (const each of mat) each.dispose();
    else mat?.dispose();
  });
}

/**
 * Build the scene on a canvas, or `null` when the device has no WebGL 2 — the
 * caller then draws the 2D arena instead (`rps.render_mode`'s device fallback).
 */
export function createScene(canvas: HTMLCanvasElement): SceneHandle | null {
  let context: WebGL2RenderingContext | null;
  try {
    context = canvas.getContext('webgl2');
  } catch {
    context = null;
  }
  if (context === null) return null;

  const renderer = new WebGLRenderer({ canvas, context, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio ?? 1, 2));

  const scene = new Scene();
  const camera = new PerspectiveCamera(42, 1, 0.1, 50);
  camera.position.set(0, 3.4, 6.8);
  camera.lookAt(0, 0.8, 0);

  const floorMaterial = material('#000000');
  const floor = new Mesh(new PlaneGeometry(16, 16), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  let grid = new GridHelper(16, 24, '#000000', '#000000');
  grid.position.y = 0.01;

  const ringMaterial = material('#000000');
  ringMaterial.emissiveIntensity = 0.8;
  let ring = new Mesh(new RingGeometry(2.3, 2.55, 96, 1, 0, Math.PI * 2), ringMaterial);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;

  const me = buildHand(-1.7);
  const opponent = buildHand(1.7);
  opponent.group.rotation.y = Math.PI;

  scene.add(
    new AmbientLight('#ffffff', 0.7),
    new DirectionalLight('#ffffff', 1.4).translateY(6).translateZ(4),
    floor,
    grid,
    ring,
    me.group,
    opponent.group,
  );

  let reduced = false;
  let frame: number | undefined;
  let running = false;
  let dirty = true;
  let start = performance.now();

  const resize = (): void => {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    dirty = true;
  };
  const observer =
    typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => resize());
  observer?.observe(canvas);
  resize();

  const step = (hand: Hand, t: number): void => {
    const bob = reduced ? 0 : Math.sin(t * 1.6) * 0.06;
    const y = hand.targetY + bob;
    if (reduced) {
      hand.group.position.y = y;
      hand.group.scale.setScalar(hand.targetScale);
      return;
    }
    hand.group.position.y += (y - hand.group.position.y) * 0.12;
    const scale = hand.group.scale.x + (hand.targetScale - hand.group.scale.x) * 0.12;
    hand.group.scale.setScalar(scale);
  };

  const render = (): void => {
    frame = undefined;
    if (!running) return;
    const t = (performance.now() - start) / 1000;
    step(me, t);
    step(opponent, t);
    if (!reduced) {
      me.seal.rotation.y = t * 0.6;
      opponent.seal.rotation.y = -t * 0.6;
    }
    renderer.render(scene, camera);
    dirty = false;
    // Under reduced motion the loop stops after each change; otherwise it idles.
    if (!reduced || dirty) frame = requestAnimationFrame(render);
  };

  const wake = (): void => {
    dirty = true;
    if (running && frame === undefined) frame = requestAnimationFrame(render);
  };

  const onVisibility = (): void => {
    running = !document.hidden;
    if (running) {
      start = performance.now();
      wake();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();

  return {
    apply(pose, reducedMotion) {
      reduced = reducedMotion;
      const { skin } = pose;
      scene.background = new Color(skin.floor);
      floorMaterial.color.set(skin.floor);

      scene.remove(grid);
      grid.dispose();
      grid = new GridHelper(16, 24, skin.grid, skin.grid);
      grid.position.y = 0.01;
      scene.add(grid);

      const fraction = pose.ring ?? (pose.mood === 'waiting' ? 1 : 0);
      ring.geometry.dispose();
      ring.geometry = new RingGeometry(
        2.3,
        2.55,
        96,
        1,
        0,
        Math.max(0.0001, fraction) * Math.PI * 2,
      );
      const ringColor = pose.urgent ? DANGER : pose.mood === 'waiting' ? skin.accent : skin.glow;
      ringMaterial.color.set(ringColor);
      ringMaterial.emissive.set(ringColor);
      ring.visible = fraction > 0;

      // Each hand is lit by its own seat's skin (P102c); the ring by the viewer's.
      applyHand(me, pose.me, pose.hands.me);
      applyHand(opponent, pose.opponent, pose.hands.opponent);
      wake();
    },
    dispose() {
      running = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      disposeObject(scene);
      grid.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
