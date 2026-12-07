import { CROSSFIRE } from "./crossfire";
import { ARENA, WAREHOUSE } from "./meshMaps";
import { TIDE } from "./tide";
import type { MapDef } from "./types";

export * from "./types";
export { ARENA, CROSSFIRE, TIDE, WAREHOUSE };

export const MAPS: Record<string, MapDef> = { [ARENA.id]: ARENA, [WAREHOUSE.id]: WAREHOUSE, [CROSSFIRE.id]: CROSSFIRE, [TIDE.id]: TIDE };
export const getMap = (id: string): MapDef => {
  const m = MAPS[id];
  if (!m) throw new Error(`Unknown map: ${id}`);
  return m;
};
