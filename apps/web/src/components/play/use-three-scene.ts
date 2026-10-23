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
 * two hands — one per seat — each a palm with four three-jointed fingers and a
 * thumb, built from capsules: no model file, no loader, nothing to fetch
 * (TASK-154, PRD §12 q1251). A sealed pick is a translucent cube around the
 * hand.
 *
 * ## How it moves
 *
 * `lib/game/hand-rig.ts` holds every number: the curl of each finger per
 * signal, and the clips — the hands rising out of the floor when the arena
 * opens, the "rock, paper, scissors" pump and the punch toward the other seat
 * when a pick becomes public (one flash, at impact), the winner rising and the
 * loser sinking. This file only picks the clip when the pose changes and
 * applies its frame. Under reduced motion every clip is asked for its rest
 * frame, nothing idles, and the loop renders only when a pose changes.
 *
 * The scene draws; it never decides. Every gesture, colour and raise comes
 * from a `ScenePose`, and the pose comes from the server's outcome.
 */

import {
  AmbientLight,
  BoxGeometry,
  CapsuleGeometry,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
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

import {
  clipFor,
  FINGERS,
  gestureFor,
  mixGesture,
  motionAt,
  REST,
  REVEAL_SECONDS,
  revealOpen,
  type Clip,
  type ClipInput,
  type Finger,
  type Gesture,
  type HandMotion,
} from '@/lib/game/hand-rig';
import type { HandPose, ScenePose } from '@/lib/game/scene-pose';

export interface SceneHandle {
  apply(pose: ScenePose, reducedMotion: boolean): void;
  dispose(): void;
}

const DANGER = '#ef4444';
const DIM = '#3f3f46';
const IDLE_COLOR = '#efe4d8';
const HAND_Y = 1;
const SEAT_X = 2.2;
/** The rig is built at roughly life proportions; the arena wants it larger. */
const HAND_SCALE = 1.5;
/** World units per unit of `HandMotion.forward`: a full punch stops short of the middle. */
const REACH = 0.9;
const SEAL_OPACITY = 0.35;
/** How far each joint bends at a curl of 1, knuckle first (radians). */
const JOINT_BEND = [1.45, 1.65, 1.2] as const;
/** Every finger leans a little apart, so an open hand reads as a hand. */
const REST_SPREAD = 0.06;

interface FingerRig {
  /** One group per joint, knuckle first; each bends about its own X. */
  readonly joints: readonly Group[];
  /** Where the finger leans when nothing spreads it (radians about Z). */
  readonly lean: number;
}

type LastPose = ClipInput & { readonly kind: HandPose['kind']; readonly sealed: boolean };

interface Hand {
  readonly group: Group;
  /** The wrist: turns the hand to face the other seat, and takes the clip's tilt. */
  readonly wrist: Group;
  readonly fingers: Readonly<Record<Finger, FingerRig>>;
  readonly seal: Mesh;
  readonly skin: MeshStandardMaterial;
  /** +1 for the viewer's seat on the left, -1 for the opponent's. */
  readonly toward: 1 | -1;
  readonly seat: 'me' | 'opponent';
  /** What the last pose said, to tell a new pose from the same one again. */
  last: LastPose | null;
  clip: Clip;
  clipStart: number;
  /** Where the hand was when the current clip began (`settle` eases from it). */
  from: HandMotion;
  motion: HandMotion;
  target: Gesture;
  gesture: Gesture;
  glow: string;
  lit: 'win' | 'loss' | 'none';
}

function material(color: string): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color), roughness: 0.45, metalness: 0.2 });
}

/**
 * One finger: a capsule per segment, each hung from a joint at its base with
 * the next joint at its tip. Built pointing up (+Y) from `base`.
 */
function buildFinger(
  parent: Group,
  skin: MeshStandardMaterial,
  base: readonly [number, number],
  lengths: readonly number[],
  radius: number,
  lean: number,
): FingerRig {
  const joints: Group[] = [];
  let attach: Group = parent;
  for (const [index, length] of lengths.entries()) {
    const joint = new Group();
    if (index === 0) {
      joint.position.set(base[0], base[1], 0);
      joint.rotation.z = lean;
    } else {
      joint.position.y = lengths[index - 1] ?? 0;
    }
    // The capsule's straight part is the whole segment, so its rounded ends
    // overlap the joints either side: one finger, not a row of beads.
    const bone = new Mesh(new CapsuleGeometry(radius, length, 6, 12), skin);
    bone.position.y = length / 2;
    joint.add(bone);
    attach.add(joint);
    joints.push(joint);
    attach = joint;
  }
  return { joints, lean };
}

function buildHand(seat: 'me' | 'opponent'): Hand {
  const toward = seat === 'me' ? 1 : -1;
  const group = new Group();
  group.position.set(-toward * SEAT_X, HAND_Y, 0);
  if (seat === 'opponent') group.rotation.y = Math.PI;

  // Fingers point at the other seat, palm to the camera: paper and the
  // scissors' V read face-on from where the camera sits.
  const wrist = new Group();
  wrist.rotation.z = -Math.PI / 2;
  group.add(wrist);

  const skin = material(IDLE_COLOR);
  // A squashed sphere, not a box: from the camera a box palm read as a block.
  const palm = new Mesh(new SphereGeometry(0.5, 24, 16), skin);
  palm.scale.set(0.68, 0.74, 0.34);
  wrist.add(palm);

  const top = 0.31;
  const fingers: Record<Finger, FingerRig> = {
    thumb: buildFinger(wrist, skin, [-0.3, -0.12], [0.24, 0.2], 0.075, 0.75),
    index: buildFinger(wrist, skin, [-0.22, top], [0.25, 0.17, 0.14], 0.066, REST_SPREAD),
    middle: buildFinger(wrist, skin, [-0.075, top], [0.28, 0.18, 0.15], 0.066, REST_SPREAD / 3),
    ring: buildFinger(wrist, skin, [0.075, top], [0.26, 0.17, 0.14], 0.064, -REST_SPREAD / 3),
    pinky: buildFinger(wrist, skin, [0.22, top], [0.2, 0.13, 0.12], 0.058, -REST_SPREAD),
  };

  const seal = new Mesh(
    new BoxGeometry(1.15, 1.15, 1.15),
    new MeshStandardMaterial({
      color: new Color('#ffffff'),
      transparent: true,
      opacity: SEAL_OPACITY,
      roughness: 0.1,
    }),
  );
  seal.visible = false;
  group.add(seal);

  const fist = gestureFor(null);
  return {
    group,
    wrist,
    fingers,
    seal,
    skin,
    toward,
    seat,
    last: null,
    clip: 'intro',
    clipStart: 0,
    from: REST,
    motion: REST,
    target: fist,
    gesture: fist,
    glow: IDLE_COLOR,
    lit: 'none',
  };
}

/** Bend the joints and spread the V for a gesture. */
function shapeHand(hand: Hand, gesture: Gesture): void {
  for (const finger of FINGERS) {
    const rig = hand.fingers[finger];
    const curl = gesture.curls[finger];
    const [knuckle, ...rest] = rig.joints;
    if (!knuckle) continue;
    if (finger === 'thumb') {
      // The thumb folds across the palm rather than down onto it.
      knuckle.rotation.set(curl * 0.7, 0, rig.lean - curl * 1.2);
      for (const joint of rest) joint.rotation.x = curl * 1.1;
      continue;
    }
    for (const [index, joint] of rig.joints.entries()) {
      joint.rotation.x = curl * (JOINT_BEND[index] ?? 1);
    }
    const v = finger === 'index' ? gesture.spread : finger === 'middle' ? -gesture.spread : 0;
    knuckle.rotation.z = rig.lean + v;
  }
}

/**
 * Take a new pose for one hand. A clip starts only when what the pose says
 * about this hand changes — `apply` runs on every tick of the ring, and a
 * restarted clip would replay the punch once a second.
 */
function applyHand(hand: Hand, pose: HandPose, glow: string, now: number): void {
  const kind = pose.shown || (pose.kind !== null && !pose.sealed) ? pose.kind : null;
  const next: LastPose = { shown: pose.shown, lit: pose.lit, kind, sealed: pose.sealed };
  const last = hand.last;
  hand.seal.visible = pose.sealed && !pose.shown;
  hand.glow = glow;
  hand.lit = pose.lit;
  hand.target = gestureFor(kind);
  if (
    last !== null &&
    last.shown === next.shown &&
    last.lit === next.lit &&
    last.kind === next.kind &&
    last.sealed === next.sealed
  ) {
    return;
  }

  const clip = clipFor(last, next);
  // A pick changed or sealed before the reveal just reshapes the hand in
  // place; the hand moves only on the intro, the reveal, the result and the
  // settle after a lit cycle.
  const reshapeOnly = clip === 'settle' && last !== null && last.lit === 'none' && !last.shown;
  if (!reshapeOnly) {
    hand.from = hand.motion;
    hand.clip = clip;
    hand.clipStart = now;
  }
  hand.last = next;
}

/** Colour the skin: lit as a winner, dimmed as a loser, and the impact flash. */
function paintHand(hand: Hand, flash: number): void {
  const { skin } = hand;
  skin.emissive.set(hand.glow);
  switch (hand.lit) {
    case 'win':
      skin.color.set(hand.glow);
      skin.emissiveIntensity = Math.max(0.6, flash * 1.4);
      return;
    case 'loss':
      skin.color.set(DIM);
      skin.emissiveIntensity = flash * 0.8;
      return;
    case 'none':
      skin.color.set(IDLE_COLOR);
      skin.emissiveIntensity = flash * 1.2;
  }
}

/**
 * One frame for one hand: the clip's motion, the gesture (opened by the punch
 * during a reveal, eased toward the target otherwise), the paint.
 */
function stepHand(hand: Hand, now: number, reduced: boolean): void {
  let t = reduced ? Number.POSITIVE_INFINITY : (now - hand.clipStart) / 1000;
  // A reveal that lands lit runs straight on into its result.
  if (hand.clip === 'reveal' && hand.lit !== 'none' && t >= REVEAL_SECONDS && !reduced) {
    hand.from = hand.motion;
    hand.clip = 'result';
    hand.clipStart = now;
    t = 0;
  }
  if (reduced && hand.clip === 'reveal' && hand.lit !== 'none') hand.clip = 'result';

  const motion = motionAt(hand.clip, t, hand.seat, hand.lit, hand.from);
  hand.motion = motion;

  if (hand.clip === 'reveal' && !reduced) {
    hand.gesture = mixGesture(gestureFor(null), hand.target, revealOpen(t));
  } else {
    hand.gesture = reduced ? hand.target : mixGesture(hand.gesture, hand.target, 0.2);
  }
  shapeHand(hand, hand.gesture);

  const bob = reduced || hand.clip === 'reveal' ? 0 : Math.sin(now / 625) * 0.05;
  hand.group.position.x = -hand.toward * SEAT_X + hand.toward * motion.forward * REACH;
  hand.group.position.y = HAND_Y + motion.lift + bob;
  hand.group.scale.setScalar(motion.scale * HAND_SCALE);
  hand.wrist.rotation.z = -Math.PI / 2 + motion.tilt;
  paintHand(hand, motion.flash);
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

  const me = buildHand('me');
  const opponent = buildHand('opponent');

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

  const render = (): void => {
    frame = undefined;
    if (!running) return;
    const now = performance.now();
    const t = (now - start) / 1000;
    stepHand(me, now, reduced);
    stepHand(opponent, now, reduced);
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
      const now = performance.now();
      applyHand(me, pose.me, pose.hands.me, now);
      applyHand(opponent, pose.opponent, pose.hands.opponent, now);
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
