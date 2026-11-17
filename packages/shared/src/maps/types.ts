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
  | "railYellow";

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

export interface MapDef {
  id: string;
  name: string;
  tagline: string;
  /** Half-extent of the playable square (used for bounds & shadow camera). */
  halfSize: number;
  boxes: BoxDef[];
  cylinders?: CylinderDef[];
  decals?: DecalDef[];
  spawns: SpawnDef[];
  lamps: LampDef[];
  /** Direction *towards* the sun (normalised). */
  sunDir: Vec3;
  /** Camera path for the main-menu flyover: [position, lookAt] pairs. */
  showcase: { pos: Vec3; look: Vec3 }[];
}
