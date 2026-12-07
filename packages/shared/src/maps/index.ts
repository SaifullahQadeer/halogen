import { CROSSFIRE } from "./crossfire";
import { ARENA, INDUSTRIAL, WAREHOUSE } from "./meshMaps";
import { TIDE } from "./tide";
import type { MapDef } from "./types";

export * from "./types";
export { ARENA, CROSSFIRE, INDUSTRIAL, TIDE, WAREHOUSE };

export const MAPS: Record<string, MapDef> = { [ARENA.id]: ARENA, [WAREHOUSE.id]: WAREHOUSE, [CROSSFIRE.id]: CROSSFIRE, [TIDE.id]: TIDE, [INDUSTRIAL.id]: INDUSTRIAL };
export const getMap = (id: string): MapDef => {
  const m = MAPS[id];
  if (!m) throw new Error(`Unknown map: ${id}`);
  return m;
};
