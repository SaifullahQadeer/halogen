import * as THREE from "three";
import type { PlayerSnapshot } from "@halogen/shared";
import { createCombatant, type Combatant } from "../render/Combatant";
import type { GameRenderer } from "../render/GameRenderer";

/**
 * Dev-only: stage operators in a sunlit spot and point the camera at them
 * for visual inspection of models, poses and materials. Not bundled in
 * production (imported dynamically behind import.meta.env.DEV).
 */
let staged: Combatant[] = [];

const snap = (over: Partial<PlayerSnapshot>): PlayerSnapshot => ({
  id: "show",
  name: "show",
  color: 0x3fe0d0,
  isBot: true,
  pos: { x: 0, y: 0, z: 0 },
  vel: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  crouch: 0,
  grounded: true,
  sliding: false,
  sprinting: false,
  alive: true,
  health: 100,
  respawnIn: 0,
  protectedFor: 0,
  slot: 0,
  weapon: "vanta",
  loadout: { primary: "vanta", secondary: "sting" },
  ammo: [30, 12],
  fireMode: "auto",
  reload: -1,
  draw: 1,
  ads: 0,
  spread: 0,
  recoilPitch: 0,
  recoilYaw: 0,
  kills: 0,
  deaths: 0,
  assists: 0,
  score: 0,
  streak: 0,
  shotsFired: 0,
  shotsHit: 0,
  headshots: 0,
  lastInputSeq: 0,
  ...over,
});

export interface ShowcaseOptions {
  /** Camera angle around the group (0 = front, π/2 = side). */
  angle?: number;
  distance?: number;
  poses?: Partial<PlayerSnapshot>[];
  /** Simulated seconds of animation before the still. */
  time?: number;
}

export const showcase = (gfx: GameRenderer, o: ShowcaseOptions = {}) => {
  for (const a of staged) a.dispose();
  staged = [];
  const sun = new THREE.Vector3(-0.55, 0, -0.72).normalize();
  const center = new THREE.Vector3(-18, 0.02, 22);
  const right = new THREE.Vector3(-sun.z, 0, sun.x);
  const faceYaw = Math.atan2(-sun.x, -sun.z);
  const poses = o.poses ?? [{}, { weapon: "lance", ads: 1 }, { weapon: "sting" }];
  poses.forEach((pose, i) => {
    const a = createCombatant(`show${i}`, [0x3fe0d0, 0xff6a2b, 0xa78bfa, 0xffd23f][i % 4]);
    gfx.scene.add(a.root);
    const pos = center.clone().addScaledVector(right, (i - (poses.length - 1) / 2) * 1.25);
    const s = snap({ ...pose, pos: { x: pos.x, y: pos.y, z: pos.z } });
    const yaw = faceYaw + (pose.yaw ?? 0);
    const frames = Math.round((o.time ?? 0.7) * 60);
    for (let f = 0; f < frames; f++) {
      if (s.vel.x || s.vel.z) {
        pos.x += s.vel.x / 60;
        pos.z += s.vel.z / 60;
      }
      a.update(s, pos, yaw, s.pitch, 1 / 60);
    }
    staged.push(a);
  });
  const ang = o.angle ?? 0;
  const dir = sun.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), ang);
  const cam = gfx.camera;
  cam.position.copy(center).addScaledVector(dir, o.distance ?? 3.4);
  cam.position.y = 1.35;
  cam.lookAt(center.x, 1.0, center.z);
  cam.fov = 45;
  cam.updateProjectionMatrix();
  gfx.showViewmodel = false;
  gfx.render(1);
  return staged.length;
};

/** Dev-only: render one frame from a fixed camera (app loop must be frozen). */
export const look = (gfx: GameRenderer, from: [number, number, number], at: [number, number, number], fov = 62) => {
  const c = gfx.camera;
  c.position.set(...from);
  c.lookAt(...at);
  c.fov = fov;
  c.updateProjectionMatrix();
  gfx.showViewmodel = false;
  gfx.render(1);
};

/**
 * Dev-only: median CPU+GPU ms per frame for a quality preset (GPU-synced via
 * readPixels) and the draw-call count of one frame.
 */
export const bench = (gfx: GameRenderer, quality: string) => {
  const r = gfx.renderer;
  const gl = r.getContext();
  const px = new Uint8Array(4);
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const run = (n = 40) => {
    for (let i = 0; i < 8; i++) gfx.render(1);
    sync();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) gfx.render(1);
    sync();
    return (performance.now() - t0) / n;
  };
  gfx.setQuality(quality as never, 1, false);
  const s: number[] = [];
  for (let k = 0; k < 5; k++) s.push(run());
  r.info.autoReset = false;
  r.info.reset();
  gfx.render(1);
  const calls = r.info.render.calls;
  r.info.autoReset = true;
  gfx.setQuality("medium" as never, 1, true);
  return { median: +s.sort((a, b) => a - b)[2].toFixed(2), calls };
};
