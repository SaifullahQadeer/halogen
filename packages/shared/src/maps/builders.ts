import type { BoxDef, CylinderDef, DecalDef, MaterialId } from "./types";

type V3 = [number, number, number];
type Quat = [number, number, number, number];

const quatFromYaw = (yaw: number): Quat => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];

/** Quaternion from an orthonormal basis (columns = local X, Y, Z axes). */
const quatFromBasis = (x: V3, y: V3, z: V3): Quat => {
  const [m00, m10, m20] = x;
  const [m01, m11, m21] = y;
  const [m02, m12, m22] = z;
  const trace = m00 + m11 + m22;
  let qx: number, qy: number, qz: number, qw: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    qw = 0.25 / s;
    qx = (m21 - m12) * s;
    qy = (m02 - m20) * s;
    qz = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  return [qx, qy, qz, qw];
};

export interface BoxOpts {
  yaw?: number;
  collide?: boolean;
  shadow?: boolean;
}

/** Axis-aligned (optionally yawed) box from centre + size. */
export const box = (pos: V3, size: V3, mat: MaterialId, opts: BoxOpts = {}): BoxDef => ({
  pos,
  size,
  mat,
  rot: opts.yaw ? quatFromYaw(opts.yaw) : undefined,
  collide: opts.collide ?? true,
  shadow: opts.shadow ?? true,
});

/** Box resting on a surface at `baseY`, given its footprint centre. */
export const block = (x: number, z: number, size: V3, mat: MaterialId, baseY = 0, opts: BoxOpts = {}) =>
  box([x, baseY + size[1] / 2, z], size, mat, opts);

/**
 * Ramp whose top surface runs from `from` (low edge centre) to `to`
 * (high edge centre).
 */
export const ramp = (from: V3, to: V3, width: number, mat: MaterialId, thickness = 0.6): BoxDef => {
  const d: V3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  const f: V3 = [d[0] / len, d[1] / len, d[2] / len];
  // n = up projected perpendicular to f
  const upDotF = f[1];
  let n: V3 = [-f[0] * upDotF, 1 - f[1] * upDotF, -f[2] * upDotF];
  const nl = Math.hypot(n[0], n[1], n[2]);
  n = [n[0] / nl, n[1] / nl, n[2] / nl];
  // r = n × f
  const r: V3 = [n[1] * f[2] - n[2] * f[1], n[2] * f[0] - n[0] * f[2], n[0] * f[1] - n[1] * f[0]];
  const mid: V3 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2];
  const pos: V3 = [mid[0] - (n[0] * thickness) / 2, mid[1] - (n[1] * thickness) / 2, mid[2] - (n[2] * thickness) / 2];
  return { pos, size: [width, thickness, len], rot: quatFromBasis(r, n, f), mat, collide: true, shadow: true };
};

/** Mirror a box across the X=0 plane. */
export const mirrorX = (b: BoxDef): BoxDef => {
  const rot = b.rot ? ([b.rot[0], -b.rot[1], -b.rot[2], b.rot[3]] as Quat) : undefined;
  return { ...b, pos: [-b.pos[0], b.pos[1], b.pos[2]], rot };
};

/** Rotate a box 180° around the world Y axis (point reflection in XZ). */
export const rotate180 = (b: BoxDef): BoxDef => {
  // q' = qy(π) * q, with qy(π) = (0,1,0,0)
  let rot: Quat | undefined;
  if (b.rot) {
    const [x, y, z, w] = b.rot;
    rot = [z, w, -x, -y];
  } else {
    rot = [0, 1, 0, 0];
  }
  return { ...b, pos: [-b.pos[0], b.pos[1], -b.pos[2]], rot };
};

/** Quaternion rotating +Y onto the normalised direction `d`. */
export const quatYTo = (d: V3): Quat => {
  const w = 1 + d[1];
  if (w < 1e-6) return [1, 0, 0, 0];
  const l = Math.hypot(d[2], d[0], w);
  return [d[2] / l, 0, -d[0] / l, w / l];
};

export interface CylOpts {
  collide?: boolean;
  shadow?: boolean;
}

/** Cylinder between two points. */
export const cyl = (from: V3, to: V3, radius: number, mat: MaterialId, opts: CylOpts = {}): CylinderDef => ({
  from,
  to,
  radius,
  mat,
  collide: opts.collide ?? true,
  shadow: opts.shadow ?? true,
});

/** 200 L drum (0.88 m × Ø0.58 m) standing on `baseY`. */
export const drum = (x: number, z: number, mat: MaterialId, baseY = 0): CylinderDef => cyl([x, baseY, z], [x, baseY + 0.88, z], 0.29, mat);

/** Drum lying on its side, axis along `yaw`. */
export const drumLying = (x: number, z: number, yaw: number, mat: MaterialId, baseY = 0): CylinderDef => {
  const dx = Math.sin(yaw) * 0.44,
    dz = Math.cos(yaw) * 0.44;
  return cyl([x - dx, baseY + 0.29, z - dz], [x + dx, baseY + 0.29, z + dz], 0.29, mat);
};

export const cylMirrorX = (c: CylinderDef): CylinderDef => ({ ...c, from: [-c.from[0], c.from[1], c.from[2]], to: [-c.to[0], c.to[1], c.to[2]] });
export const cylRotate180 = (c: CylinderDef): CylinderDef => ({ ...c, from: [-c.from[0], c.from[1], -c.from[2]], to: [-c.to[0], c.to[1], -c.to[2]] });

/** Floor decal resting on `y`. */
export const decal = (x: number, z: number, size: [number, number], kind: DecalDef["kind"], yaw = 0, y = 0, color?: number): DecalDef => ({
  pos: [x, y + 0.012, z],
  size,
  yaw,
  kind,
  color,
});
/** Wall decal (stencils, grime) at `pos` on a wall facing direction `yaw`. */
export const wallDecal = (pos: [number, number, number], size: [number, number], yaw: number, kind: DecalDef["kind"], color?: number): DecalDef => ({
  pos,
  size,
  yaw,
  kind,
  color,
  vertical: true,
});
export const decalMirrorX = (d: DecalDef): DecalDef => ({ ...d, pos: [-d.pos[0], d.pos[1], d.pos[2]], yaw: -d.yaw });
export const decalRotate180 = (d: DecalDef): DecalDef => ({ ...d, pos: [-d.pos[0], d.pos[1], -d.pos[2]], yaw: d.yaw + Math.PI });
