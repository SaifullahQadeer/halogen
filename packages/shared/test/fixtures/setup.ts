/**
 * The simulation tests run on two fixed box maps (the former KILN and DEPOT), kept as fixtures: their
 * coordinates are written into the tests. The game itself ships the mesh maps.
 */
import { DEFAULT_MATCH, MAPS } from "../../src";
import { DEPOT } from "./depot";
import { KILN } from "./kiln";

MAPS[KILN.id] = KILN;
MAPS[DEPOT.id] = DEPOT;
DEFAULT_MATCH.mapId = KILN.id;
