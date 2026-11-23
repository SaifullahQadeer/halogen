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

export interface MotionSheetOptions {
  /** Snapshot overrides at time t (s): vel, crouch, sliding, grounded, ads... */
  pose: (t: number) => Partial<PlayerSnapshot>;
  /** Seconds simulated before the first captured frame. */
  warm?: number;
  frames?: number;
  /** Seconds between captured frames. */
  step?: number;
  /** Camera angle around the operator relative to its facing (0 = front, π/2 = its right side). */
  angle?: number;
  distance?: number;
  yaw?: number;
  cell?: [number, number];
  cols?: number;
}

/**
 * Dev-only: animate one operator through `pose(t)` and paste frames side by side into a contact
 * sheet shown over the page (click it to close). Returns the sheet's data URL.
 */
export const motionSheet = (gfx: GameRenderer, o: MotionSheetOptions) => {
  for (const a of staged) a.dispose();
  staged = [];
  document.getElementById("motion-sheet")?.remove();
  const a = createCombatant("sheet", 0x3fe0d0);
  gfx.scene.add(a.root);
  staged.push(a);
  const pos = new THREE.Vector3(-18, 0.02, 22);
  const yaw = o.yaw ?? 0;
  const frames = o.frames ?? 8;
  const step = o.step ?? 0.1;
  const [cw, ch] = o.cell ?? [240, 300];
  const cols = o.cols ?? Math.min(frames, 8);
  const sheet = document.createElement("canvas");
  sheet.width = cw * cols;
  sheet.height = ch * Math.ceil(frames / cols);
  const g2 = sheet.getContext("2d")!;
  g2.fillStyle = "#222";
  g2.fillRect(0, 0, sheet.width, sheet.height);
  const cam = gfx.camera;
  const src = gfx.renderer.domElement;
  const dt = 1 / 60;
  let t = 0;
  const y0 = pos.y;
  const advance = (until: number) => {
    while (t < until - 1e-6) {
      const q = o.pose(t);
      const s = snap({ ...q, vel: { x: 0, y: 0, z: 0, ...(q.vel ?? {}) } });
      pos.x += s.vel.x * dt;
      pos.z += s.vel.z * dt;
      pos.y = s.grounded ? y0 : pos.y + s.vel.y * dt;
      if (pos.y < y0) pos.y = y0;
      s.pos = { x: pos.x, y: pos.y, z: pos.z };
      a.update(s, pos, yaw, s.pitch, dt);
      t += dt;
    }
  };
  advance(o.warm ?? 0.6);
  // Facing direction of the operator: forward = (-sin yaw, -cos yaw).
  const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  const dir = fwd.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -(o.angle ?? Math.PI / 2));
  gfx.showViewmodel = false;
  for (let i = 0; i < frames; i++) {
    if (i > 0) advance(t + step);
    cam.position.copy(pos).addScaledVector(dir, o.distance ?? 3.2);
    cam.position.y = pos.y + 1.0;
    cam.lookAt(pos.x, pos.y + 0.9, pos.z);
    cam.fov = 40;
    cam.updateProjectionMatrix();
    gfx.render(1);
    const sw = src.width,
      sh = src.height;
    const k = Math.min(sw / cw, sh / ch);
    g2.drawImage(src, (sw - cw * k) / 2, (sh - ch * k) / 2, cw * k, ch * k, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch);
    g2.fillStyle = "#fff";
    g2.font = "13px sans-serif";
    g2.fillText(`t=${t.toFixed(2)}`, (i % cols) * cw + 6, Math.floor(i / cols) * ch + 16);
  }
  sheet.id = "motion-sheet";
  Object.assign(sheet.style, { position: "fixed", left: "0", top: "0", zIndex: "9999", maxWidth: "100vw", maxHeight: "100vh", background: "#222" });
  sheet.onclick = () => sheet.remove();
  document.body.append(sheet);
  return sheet.width + "x" + sheet.height;
};

/** One step of a probe script: snapshot overrides plus the feet height `y` and an optional label. */
export type ProbeStep = Partial<PlayerSnapshot> & { y?: number; tag?: string };

/**
 * Dev-only: drive one operator through `script(t)` at 60 fps and log, every `every` frames, the lower toe,
 * hips and head heights above the feet and the gun's angle off the aim (deg). For checking animations by numbers.
 */
export const probeMotion = (gfx: GameRenderer, script: (t: number) => ProbeStep, frames = 120, every = 3) => {
  const a = createCombatant("probe", 0x3fe0d0);
  gfx.scene.add(a.root);
  const bones: Record<string, THREE.Object3D> = {};
  a.root.traverse((o) => {
    const n = o.name.replace(/.*mixamorig:?/, "");
    if (/^(LeftToeBase|RightToeBase|Hips|Head)$/.test(n) && !bones[n]) bones[n] = o;
  });
  const pos = new THREE.Vector3(-18, 0, 22);
  const wy = (o: THREE.Object3D) => {
    o.updateWorldMatrix(true, false);
    return o.matrixWorld.elements[13];
  };
  const rows: string[] = [];
  // Foot skate: horizontal speed of a toe while it is planted (within 4 cm of the floor), averaged.
  const feet = [bones.LeftToeBase, bones.RightToeBase];
  const last = feet.map(() => new THREE.Vector3(NaN, 0, 0));
  const skates: number[] = [];
  let planted = 0;
  const wv = new THREE.Vector3();
  for (let f = 0; f < frames; f++) {
    const t = f / 60;
    const o = script(t);
    const s = snap({ ...o, vel: { x: 0, y: 0, z: 0, ...(o.vel ?? {}) } });
    pos.x += s.vel.x / 60;
    pos.z += s.vel.z / 60;
    pos.y = o.y ?? 0;
    s.pos = { x: pos.x, y: pos.y, z: pos.z };
    a.update(s, pos, o.yaw ?? 0, o.pitch ?? 0, 1 / 60);
    feet.forEach((b, i) => {
      b.updateWorldMatrix(true, false);
      wv.setFromMatrixPosition(b.matrixWorld);
      const p0 = last[i];
      if (f > 30 && !Number.isNaN(p0.x) && wv.y - pos.y < 0.015 && p0.y - pos.y < 0.015) {
        skates.push(Math.hypot(wv.x - p0.x, wv.z - p0.z) * 60);
        planted++;
      }
      p0.copy(wv);
    });
    if (f % every) continue;
    const toe = Math.min(wy(bones.LeftToeBase), wy(bones.RightToeBase)) - pos.y;
    let gunErr = NaN;
    const fwd = (a as { gunForward?: (v: THREE.Vector3) => THREE.Vector3 | null }).gunForward?.(new THREE.Vector3());
    if (fwd) {
      const yaw = o.yaw ?? 0,
        pitch = o.pitch ?? 0;
      const aim = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
      gunErr = THREE.MathUtils.radToDeg(aim.angleTo(fwd));
    }
    rows.push(`${t.toFixed(2)} ${o.tag ?? ""} toe ${toe.toFixed(2)} hips ${(wy(bones.Hips) - pos.y).toFixed(2)} head ${(wy(bones.Head) - pos.y).toFixed(2)} gun ${gunErr.toFixed(1)}`);
  }
  a.root.removeFromParent();
  a.dispose();
  skates.sort((x, y) => x - y);
  rows.push(`planted-foot skate ${planted ? skates[planted >> 1].toFixed(2) : "-"} m/s over ${planted} foot-frames`);
  return rows.join("\n");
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
