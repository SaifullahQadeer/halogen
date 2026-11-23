import { DEPOT } from "./depot";
import { HARBOR } from "./harbor";
import { HOMESTEAD } from "./homestead";
import { KILN } from "./kiln";
import { ROCKYARD } from "./rockyard";
import type { MapDef } from "./types";

export * from "./types";
export { DEPOT, HARBOR, HOMESTEAD, KILN, ROCKYARD };

export const MAPS: Record<string, MapDef> = { [KILN.id]: KILN, [DEPOT.id]: DEPOT, [ROCKYARD.id]: ROCKYARD, [HOMESTEAD.id]: HOMESTEAD, [HARBOR.id]: HARBOR };
export const getMap = (id: string): MapDef => {
  const m = MAPS[id];
  if (!m) throw new Error(`Unknown map: ${id}`);
  return m;
};
