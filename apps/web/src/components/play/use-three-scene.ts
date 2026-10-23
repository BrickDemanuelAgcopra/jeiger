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
 * A floor and grid in the skin's colours, and a glow ring that is the pick
 * window (its arc bound to the server's `closesAt`, never to a local start
 * time). The hands are not in the scene: since TASK-154 (PRD §12 q1251) they
 * are the cartoon characters of `face-off.tsx`, drawn over this canvas, and
 * this file is the stage they stand on. Under reduced motion nothing idles,
 * and the loop renders only when a pose changes.
 *
 * The scene draws; it never decides. Every colour comes from a `ScenePose`,
 * and the pose comes from the server's outcome.
 */

import {
  AmbientLight,
  Color,
  DirectionalLight,
  GridHelper,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  RingGeometry,
  Scene,
  WebGLRenderer,
  type Material,
  type Object3D,
} from 'three';

import type { ScenePose } from '@/lib/game/scene-pose';

export interface SceneHandle {
  apply(pose: ScenePose, reducedMotion: boolean): void;
  dispose(): void;
}

const DANGER = '#ef4444';

function material(color: string): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color), roughness: 0.45, metalness: 0.2 });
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

  scene.add(
    new AmbientLight('#ffffff', 0.7),
    new DirectionalLight('#ffffff', 1.4).translateY(6).translateZ(4),
    floor,
    grid,
    ring,
  );

  let frame: number | undefined;
  let running = false;

  const resize = (): void => {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    wake();
  };
  const observer =
    typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => resize());
  observer?.observe(canvas);
  resize();

  // Nothing in the scene moves between poses (the characters are DOM), so it
  // renders once per change — a pose, a resize, the tab coming back.
  function render(): void {
    frame = undefined;
    if (running) renderer.render(scene, camera);
  }

  function wake(): void {
    if (running && frame === undefined) frame = requestAnimationFrame(render);
  }

  const onVisibility = (): void => {
    running = !document.hidden;
    wake();
  };
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();

  return {
    apply(pose) {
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
