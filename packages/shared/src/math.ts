/** Minimal allocation-light vector helpers shared by the simulation. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const copyVec = (out: Vec3, a: Vec3): Vec3 => {
  out.x = a.x;
  out.y = a.y;
  out.z = a.z;
  return out;
};
export const setVec = (out: Vec3, x: number, y: number, z: number): Vec3 => {
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
};
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const lengthOf = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const distanceXZ = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z);
export const normalize = (out: Vec3, a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  out.x = a.x / l;
  out.y = a.y / l;
  out.z = a.z / l;
  return out;
};

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const DEG = Math.PI / 180;

/** Shortest signed difference between two angles (radians). */
export const angleDelta = (from: number, to: number): number => {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};

export const lerpAngle = (a: number, b: number, t: number) => a + angleDelta(a, b) * t;

/**
 * Forward direction for a yaw/pitch pair. Yaw 0 looks down -Z (Three.js
 * convention); positive pitch looks up.
 */
export const viewDirection = (yaw: number, pitch: number, out: Vec3 = vec3()): Vec3 => {
  const cp = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * cp;
  return out;
};

/** Stateless 32-bit hash → [0, 1). Deterministic across JS engines. */
export const hash01 = (a: number, b: number, c = 0): number => {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= Math.imul(c + 0x27d4eb2f, 0x165667b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};

/** Small seeded PRNG (mulberry32) for bots and spawn selection. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo: number, hi: number) {
    return lo + (hi - lo) * this.next();
  }
  int(lo: number, hiExclusive: number) {
    return Math.floor(this.range(lo, hiExclusive));
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
}

/** Ray vs sphere. Returns distance along the (normalised) ray or -1. */
export const raySphere = (o: Vec3, d: Vec3, c: Vec3, r: number, maxT: number): number => {
  const ox = o.x - c.x,
    oy = o.y - c.y,
    oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  let t = -b - s;
  if (t < 0) t = -b + s;
  if (t < 0 || t > maxT) return -1;
  return t;
};

/**
 * Ray vs vertical capsule (segment from yBottom to yTop at x/z = c.x/c.z).
 * Returns distance along the normalised ray or -1.
 */
export const rayVerticalCapsule = (
  o: Vec3,
  d: Vec3,
  cx: number,
  cz: number,
  yBottom: number,
  yTop: number,
  r: number,
  maxT: number,
): number => {
  // Infinite cylinder in XZ.
  let best = -1;
  const ox = o.x - cx,
    oz = o.z - cz;
  const a = d.x * d.x + d.z * d.z;
  if (a > 1e-9) {
    const b = ox * d.x + oz * d.z;
    const c = ox * ox + oz * oz - r * r;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      for (const t of [(-b - s) / a, (-b + s) / a]) {
        if (t < 0 || t > maxT) continue;
        const y = o.y + d.y * t;
        if (y >= yBottom && y <= yTop) {
          best = t;
          break;
        }
      }
    }
  }
  // End caps.
  const cap = (y: number) => {
    const t = raySphere(o, d, { x: cx, y, z: cz }, r, maxT);
    if (t >= 0 && (best < 0 || t < best)) best = t;
  };
  cap(yBottom);
  cap(yTop);
  return best;
};
