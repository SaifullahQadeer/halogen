import { DEPOT } from "./depot";
import { KILN } from "./kiln";
import type { MapDef } from "./types";

export * from "./types";
export { DEPOT, KILN };

export const MAPS: Record<string, MapDef> = { [KILN.id]: KILN, [DEPOT.id]: DEPOT };
export const getMap = (id: string): MapDef => {
  const m = MAPS[id];
  if (!m) throw new Error(`Unknown map: ${id}`);
  return m;
};
