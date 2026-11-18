import type { Vec3 } from "../math";

/** Surface materials understood by the client renderer. */
export type MaterialId =
  | "floor"
  | "concrete"
  | "concreteDark"
  | "metal"
  | "metalDark"
  | "trim"
  | "hazard"
  | "crate"
  | "containerRust"
  | "containerTeal"
  | "containerSand"
  | "glowOrange"
  | "glowTeal"
  | "rubber"
  | "drumBlue"
  | "drumRust"
  | "drumOlive"
  | "pipe"
  | "paintYellow"
  | "pallet"
  | "grating"
  | "cladding"
  | "glass"
  | "brick"
  | "containerRed"
  | "containerBlue"
  | "containerGreen"
  | "woodCrate"
  | "woodFrame"
  | "ammoCrate"
  | "shutter"
  | "precast"
  | "rustMetal"
  | "railYellow"
  | "dirt"
  | "padBlue"
  | "padRed";

/** Oriented box — the only collision primitive used by maps. */
export interface BoxDef {
  /** Centre in world space. */
  pos: [number, number, number];
  /** Full extents. */
  size: [number, number, number];
  /** Rotation quaternion [x, y, z, w]. Identity when omitted. */
  rot?: [number, number, number, number];
  mat: MaterialId;
  /** Static collider (default true). Decorative trims set false. */
  collide?: boolean;
  /** Shadow casting (default true). */
  shadow?: boolean;
  /** Collider only, never drawn (perimeter walls, hulls inside scanned rocks). */
  hidden?: boolean;
}

/** Solid cylinder between two points (drums, pipes, bollards). */
export interface CylinderDef {
  from: [number, number, number];
  to: [number, number, number];
  radius: number;
  mat: MaterialId;
  /** Static collider (default true). */
  collide?: boolean;
  /** Shadow casting (default true). */
  shadow?: boolean;
  /** Collider only, never drawn (a scanned model provides the visual). */
  hidden?: boolean;
}

export type DecalKind = "oil" | "crack" | "drain" | "line" | "puddle" | "tyre" | "scorch" | "manhole" | "stencilA" | "stencilB" | "arrow" | "grime";

/** Flat, upward-facing surface decal (visual only). */
export interface DecalDef {
  /** Centre on the surface (world). */
  pos: [number, number, number];
  /** Width (local X) × length (local Z), metres. */
  size: [number, number];
  /** Rotation about Y; local +Z points along (sin yaw, cos yaw). */
  yaw: number;
  kind: DecalKind;
  /** Tint (paint colour for lines). Default white. */
  color?: number;
  /** Stand the decal up on a wall facing (sin yaw, 0, cos yaw); `size` = [width, height]. */
  vertical?: boolean;
}

export interface SpawnDef {
  pos: Vec3;
  yaw: number;
}

export interface LampDef {
  pos: Vec3;
  color: number;
  intensity: number;
  range: number;
  /** Visual fixture style. */
  kind: "post" | "hanging" | "core";
  /** Cast real light (dynamic point light). Others are emissive-only, keeping shaders cheap. */
  light?: boolean;
}

/**
 * Scanned model indices (Poly Haven, CC0): order of apps/client/scripts/build-scans.ts.
 * Each model is normalised to a unit box, so `ScanDef.size` is its world size.
 */
export const SCAN = {
  cliffA: 0, // rock_face_01: 4.9 × 3.6 × 3.8 m source
  cliffB: 1, // rock_face_02
  boulder: 2, // rock_07 (elongated, ~1 : 0.86 : 1.9)
  crate: 3, // wooden_crate_02: 0.53 × 0.46 × 1.16 m
  drumBlue: 4, // barrel_03: 0.63 × 0.93 m
  drumRed: 5, // Barrel_01: 0.56 × 0.88 m
} as const;

/**
 * Scanned model placement (client visual, instanced). Its collider is a
 * separate hidden box or cylinder in `boxes`/`cylinders`, added by the map.
 */
export interface ScanDef {
  /** Model index (see `SCAN`). */
  model: number;
  /** Base centre (bottom of the rock), world space. */
  pos: [number, number, number];
  /** Full extents the normalised model is scaled to. */
  size: [number, number, number];
  yaw: number;
}

/** Conifer (client visual, instanced, no collider: placed outside the playable area). */
export interface TreeDef {
  pos: [number, number, number];
  height: number;
}

export interface MapDef {
  id: string;
  name: string;
  tagline: string;
  /** Half-extent of the playable square (used for bounds & shadow camera). */
  halfSize: number;
  boxes: BoxDef[];
  cylinders?: CylinderDef[];
  decals?: DecalDef[];
  scans?: ScanDef[];
  trees?: TreeDef[];
  /** Backdrop: industrial skyline (default) or wild mountains and forest. */
  theme?: "industrial" | "wild";
  /** Which half the red team spawns in (team modes). Default west. */
  redSide?: "west" | "east";
  spawns: SpawnDef[];
  lamps: LampDef[];
  /** Direction *towards* the sun (normalised). */
  sunDir: Vec3;
  /** Camera path for the main-menu flyover: [position, lookAt] pairs. */
  showcase: { pos: Vec3; look: Vec3 }[];
}
