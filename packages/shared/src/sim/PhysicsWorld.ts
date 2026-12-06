import RAPIER from "@dimforge/rapier3d-compat";
import { COLLIDE_MAP, COLLIDE_PLAYER, MOVE, PLAYER, QUERY_MAP_ONLY } from "../constants";
import { quatYTo } from "../maps/builders";
import type { MapDef, MaterialId } from "../maps/types";
import type { Vec3 } from "../math";

/** Character-controller skin: the capsule floats this far above whatever it stands on. */
export const KCC_OFFSET = 0.02;

let initPromise: Promise<void> | null = null;

/** Initialise the Rapier WASM module once per process / page. */
export const initPhysics = (): Promise<void> => {
  if (!initPromise) initPromise = RAPIER.init();
  return initPromise;
};

export interface RayHit {
  toi: number;
  normal: Vec3;
}

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/** `atob` exists in browsers and Node; the shared package compiles without the DOM types. */
declare const atob: (data: string) => string;
/** base64 → bytes (browser and Node). */
const bytes = (b64: string) => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

/** Static map geometry + character-controller helpers (shared by every host). */
export class PhysicsWorld {
  readonly world: RAPIER.World;
  readonly controller: RAPIER.KinematicCharacterController;
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  private readonly standProbe: RAPIER.Capsule;
  /** Collider handle → surface material (impact effects, footsteps). */
  private readonly materials = new Map<number, MaterialId>();

  constructor(readonly map: MapDef) {
    this.world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    if (map.mesh) {
      const desc = RAPIER.ColliderDesc.trimesh(new Float32Array(bytes(map.mesh.positions).buffer), new Uint32Array(bytes(map.mesh.indices).buffer))
        .setCollisionGroups(COLLIDE_MAP)
        .setFriction(0);
      this.materials.set(this.world.createCollider(desc).handle, "concrete");
    }
    for (const b of map.boxes) {
      if (b.collide === false || b.plan) continue;
      const desc = RAPIER.ColliderDesc.cuboid(b.size[0] / 2, b.size[1] / 2, b.size[2] / 2)
        .setTranslation(b.pos[0], b.pos[1], b.pos[2])
        .setCollisionGroups(COLLIDE_MAP)
        .setFriction(0);
      if (b.rot) desc.setRotation({ x: b.rot[0], y: b.rot[1], z: b.rot[2], w: b.rot[3] });
      const col = this.world.createCollider(desc);
      this.materials.set(col.handle, b.mat);
    }
    for (const c of map.cylinders ?? []) {
      if (c.collide === false) continue;
      const d: [number, number, number] = [c.to[0] - c.from[0], c.to[1] - c.from[1], c.to[2] - c.from[2]];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len < 1e-4) continue;
      const q = quatYTo([d[0] / len, d[1] / len, d[2] / len]);
      const desc = RAPIER.ColliderDesc.cylinder(len / 2, c.radius)
        .setTranslation((c.from[0] + c.to[0]) / 2, (c.from[1] + c.to[1]) / 2, (c.from[2] + c.to[2]) / 2)
        .setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] })
        .setCollisionGroups(COLLIDE_MAP)
        .setFriction(0);
      const col = this.world.createCollider(desc);
      this.materials.set(col.handle, c.mat);
    }
    const c = this.world.createCharacterController(KCC_OFFSET);
    c.setUp({ x: 0, y: 1, z: 0 });
    c.setSlideEnabled(true);
    c.enableAutostep(MOVE.stepHeight, 0.15, false);
    c.enableSnapToGround(0.35);
    c.setMaxSlopeClimbAngle((MOVE.maxSlopeDeg * Math.PI) / 180);
    c.setMinSlopeSlideAngle(((MOVE.maxSlopeDeg + 5) * Math.PI) / 180);
    c.setApplyImpulsesToDynamicBodies(false);
    this.controller = c;
    const standHalf = PLAYER.standHeight / 2 - PLAYER.radius;
    this.standProbe = new RAPIER.Capsule(standHalf, PLAYER.radius - 0.04);
    // Build the broad-phase so queries work before the first tick.
    this.world.step();
  }

  createPlayerCollider(): RAPIER.Collider {
    const half = PLAYER.standHeight / 2 - PLAYER.radius;
    const desc = RAPIER.ColliderDesc.capsule(half, PLAYER.radius).setCollisionGroups(COLLIDE_PLAYER).setFriction(0);
    return this.world.createCollider(desc);
  }

  removeCollider(c: RAPIER.Collider) {
    this.world.removeCollider(c, false);
  }

  /** Closest map hit along a normalised direction. */
  castRay(origin: Vec3, dir: Vec3, maxDist: number, solid = true): RayHit | null {
    this.ray.origin = origin;
    this.ray.dir = dir;
    const hit = this.world.castRayAndGetNormal(this.ray, maxDist, solid, undefined, QUERY_MAP_ONLY);
    if (!hit) return null;
    return { toi: hit.timeOfImpact, normal: { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z } };
  }

  /** Material of the map surface along a ray (null if nothing hit). */
  materialAt(origin: Vec3, dir: Vec3, maxDist: number): MaterialId | null {
    this.ray.origin = origin;
    this.ray.dir = dir;
    const hit = this.world.castRay(this.ray, maxDist, true, undefined, QUERY_MAP_ONLY);
    return hit ? (this.materials.get(hit.collider.handle) ?? null) : null;
  }

  /** True if nothing in the map blocks the segment a → b. */
  lineClear(a: Vec3, b: Vec3): boolean {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return true;
    return this.castRay(a, { x: dx / len, y: dy / len, z: dz / len }, len) === null;
  }

  /** Can a standing capsule fit with its feet at `feet`? */
  canStand(feet: Vec3): boolean {
    const center = { x: feet.x, y: feet.y + PLAYER.standHeight / 2 + 0.03, z: feet.z };
    let blocked = false;
    this.world.intersectionsWithShape(
      center,
      IDENTITY,
      this.standProbe,
      () => {
        blocked = true;
        return false;
      },
      undefined,
      QUERY_MAP_ONLY,
    );
    return !blocked;
  }

  /** Height of the first walkable surface below `from`, or null. */
  groundBelow(from: Vec3, maxDrop: number): number | null {
    const hit = this.castRay(from, { x: 0, y: -1, z: 0 }, maxDrop);
    if (!hit || hit.normal.y < 0.6) return null;
    return from.y - hit.toi;
  }

  dispose() {
    this.world.free();
  }
}
