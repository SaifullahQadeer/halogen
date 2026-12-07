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
  | "padRed"
  | "grass"
  | "plaster"
  | "roofTile"
  | "paving"
  | "asphalt"
  | "paintBlue"
  | "stucco"
  | "ribbed"
  | "paintRed"
  | "lawn"
  | "hedge"
  | "cream"
  | "clay"
  | "whiteWood"
  | "woodPale";

/** Oriented box — the only collision primitive used by maps. */
export interface BoxDef {
  /** Centre in world space. */
  pos: [number, number, number];
  /** Full extents. */
  size: [number, number, number];
  /** Rotation quaternion [x, y, z, w]. Identity when omitted. */
  rot?: [number, number, number, number];
  mat: MaterialId;
  /** Minimap / map-plan footprint of a mesh map: never a collider, never drawn. */
  plan?: boolean;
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
  cliff: 0, // namaqualand_cliff_01: wall of stacked granite boulders, 8.3 × 5.0 × 4.4 m source
  boulderA: 1, // namaqualand_boulder_04: rounded granite boulder, 2.5 × 1.9 × 2.5 m
  boulderB: 2, // namaqualand_boulder_03: granite boulder, 2.4 × 1.5 × 3.1 m
  crate: 3, // "Wooden Boxes" (MaX3Dd, CC-BY): square crate, ~1 : 1.03 : 0.95
  drumBlue: 4, // barrel_03: 0.63 × 0.93 m
  drumRed: 5, // Barrel_01: 0.56 × 0.88 m
  crateLong: 6, // "Wooden Boxes" long crate, ~1 : 1.05 : 1.29
  // "Freight shipping container - Rusted" (Sousinho, CC-BY): three parts sharing one box,
  // long axis X. Place all three with the same pos/size/yaw (and a paint `tint`).
  containerFrame: 7,
  containerDoors: 8,
  containerSides: 9,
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
  /** Casts sun shadows (default true). Scenery outside the arena turns it off. */
  shadow?: boolean;
  /** Repaint colour (containers): the scan's colour map is recoloured, keeping its weathering. */
  tint?: number;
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
  /** Collision triangles of a mesh map (base64: Float32 xyz, Uint32 indices). */
  mesh?: { positions: string; indices: string };
  /** Visual model of a mesh map (client public path), rotated +90 degrees about Y like its collision. */
  model?: string;
  /** Where the model sits (world metres, after its +90 degree turn): maps cut out of a bigger model. */
  modelOffset?: [number, number, number];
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
