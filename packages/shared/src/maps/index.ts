import { ARENA, WAREHOUSE } from "./meshMaps";
import type { MapDef } from "./types";

export * from "./types";
export { ARENA, WAREHOUSE };

export const MAPS: Record<string, MapDef> = { [ARENA.id]: ARENA, [WAREHOUSE.id]: WAREHOUSE };
export const getMap = (id: string): MapDef => {
  const m = MAPS[id];
  if (!m) throw new Error(`Unknown map: ${id}`);
  return m;
};
