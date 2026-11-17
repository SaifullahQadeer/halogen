import RAPIER from "@dimforge/rapier3d-compat";
import { QUERY_MAP_ONLY } from "../constants";
import type { MapDef } from "../maps/types";
import type { Vec3 } from "../math";
import type { PhysicsWorld } from "./PhysicsWorld";

export interface NavNode {
  x: number;
  y: number;
  z: number;
}

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/**
 * Walkable waypoint graph generated from the physics map at load time:
 * layered ray casts find every floor (ground, ramps, roofs, bridges), a
 * clearance test rejects cramped points, and links require line of sight
 * plus continuous ground. Only the largest connected island is kept.
 */
export class NavGraph {
  nodes: NavNode[] = [];
  links: number[][] = [];
  private cells = new Map<string, number[]>();
  private readonly spacing: number;

  constructor(phys: PhysicsWorld, map: MapDef, spacing = 2.5) {
    this.spacing = spacing;
    const probe = new RAPIER.Capsule(0.5, 0.42);
    const raw: NavNode[] = [];
    const rawCell: string[] = [];
    const H = map.halfSize - 0.8;
    for (let gx = -H; gx <= H + 1e-6; gx += spacing) {
      for (let gz = -H; gz <= H + 1e-6; gz += spacing) {
        let y = 14;
        for (let layer = 0; layer < 6; layer++) {
          const hit = phys.castRay({ x: gx, y, z: gz }, { x: 0, y: -1, z: 0 }, y + 2, true);
          if (!hit) break;
          const sy = y - hit.toi;
          if (hit.toi > 1e-3 && hit.normal.y > 0.75 && sy < 6) {
            let blocked = false;
            phys.world.intersectionsWithShape(
              { x: gx, y: sy + 0.42 + 0.5 + 0.12, z: gz },
              IDENTITY,
              probe,
              () => {
                blocked = true;
                return false;
              },
              undefined,
              QUERY_MAP_ONLY,
            );
            if (!blocked) {
              raw.push({ x: gx, y: sy, z: gz });
              rawCell.push(this.key(gx, gz));
            }
          }
          // Continue below this surface: find where the solid ends.
          const exit = phys.castRay({ x: gx, y: sy - 0.02, z: gz }, { x: 0, y: -1, z: 0 }, sy + 2, false);
          if (!exit) break;
          y = sy - 0.02 - exit.toi - 0.02;
          if (y < -0.5) break;
        }
      }
    }

    // Link neighbours.
    const rawCells = new Map<string, number[]>();
    raw.forEach((_, i) => {
      const k = rawCell[i];
      if (!rawCells.has(k)) rawCells.set(k, []);
      rawCells.get(k)!.push(i);
    });
    const rawLinks: number[][] = raw.map(() => []);
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i];
      const [cx, cz] = this.cellOf(a.x, a.z);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = rawCells.get(`${cx + dx},${cz + dz}`);
          if (!list) continue;
          for (const j of list) {
            if (j <= i) continue;
            if (this.walkable(phys, a, raw[j])) {
              rawLinks[i].push(j);
              rawLinks[j].push(i);
            }
          }
        }
      }
    }

    // Keep the largest connected component.
    const comp = new Int32Array(raw.length).fill(-1);
    let bestComp = -1,
      bestSize = 0,
      c = 0;
    for (let i = 0; i < raw.length; i++) {
      if (comp[i] >= 0) continue;
      const stack = [i];
      comp[i] = c;
      let size = 0;
      while (stack.length) {
        const n = stack.pop()!;
        size++;
        for (const m of rawLinks[n]) {
          if (comp[m] < 0) {
            comp[m] = c;
            stack.push(m);
          }
        }
      }
      if (size > bestSize) {
        bestSize = size;
        bestComp = c;
      }
      c++;
    }
    const remap = new Int32Array(raw.length).fill(-1);
    for (let i = 0; i < raw.length; i++) {
      if (comp[i] !== bestComp) continue;
      remap[i] = this.nodes.length;
      this.nodes.push(raw[i]);
    }
    for (let i = 0; i < raw.length; i++) {
      if (remap[i] < 0) continue;
      this.links.push(rawLinks[i].map((j) => remap[j]).filter((j) => j >= 0));
      const k = rawCell[i];
      if (!this.cells.has(k)) this.cells.set(k, []);
      this.cells.get(k)!.push(remap[i]);
    }
  }

  private cellOf(x: number, z: number): [number, number] {
    return [Math.round(x / this.spacing), Math.round(z / this.spacing)];
  }
  private key(x: number, z: number) {
    const [a, b] = this.cellOf(x, z);
    return `${a},${b}`;
  }

  private walkable(phys: PhysicsWorld, a: NavNode, b: NavNode): boolean {
    const horiz = Math.hypot(b.x - a.x, b.z - a.z);
    const dy = b.y - a.y;
    if (Math.abs(dy) > 0.45 + horiz * 0.36) return false;
    for (const h of [0.55, 1.5]) {
      if (!phys.lineClear({ x: a.x, y: a.y + h, z: a.z }, { x: b.x, y: b.y + h, z: b.z })) return false;
    }
    const steps = Math.ceil(horiz / 0.5);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const y = a.y + dy * t;
      const g = phys.groundBelow({ x: a.x + (b.x - a.x) * t, y: y + 0.6, z: a.z + (b.z - a.z) * t }, 1.4);
      if (g === null || g < y - 0.7 || g > y + 0.5) return false;
    }
    return true;
  }

  /** Nearest node, preferring ones on the same level with a clear line. */
  nearest(pos: Vec3, phys?: PhysicsWorld): number {
    const [cx, cz] = this.cellOf(pos.x, pos.z);
    let best = -1,
      bestD = Infinity;
    for (let r = 0; r <= 3 && best < 0; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const list = this.cells.get(`${cx + dx},${cz + dz}`);
          if (!list) continue;
          for (const i of list) {
            const n = this.nodes[i];
            const dyPen = Math.abs(n.y - pos.y) * 3;
            const d = Math.hypot(n.x - pos.x, n.z - pos.z) + dyPen;
            if (d >= bestD) continue;
            if (phys && !phys.lineClear({ x: pos.x, y: pos.y + 0.6, z: pos.z }, { x: n.x, y: n.y + 0.6, z: n.z })) continue;
            best = i;
            bestD = d;
          }
        }
      }
    }
    if (best >= 0) return best;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const d = Math.hypot(n.x - pos.x, n.z - pos.z) + Math.abs(n.y - pos.y) * 3;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  /** A* shortest path between node indices (inclusive). Empty if unreachable. */
  path(from: number, to: number): number[] {
    if (from < 0 || to < 0) return [];
    if (from === to) return [from];
    const n = this.nodes.length;
    const g = new Float64Array(n).fill(Infinity);
    const f = new Float64Array(n).fill(Infinity);
    const came = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const open: number[] = [from];
    const goal = this.nodes[to];
    const h = (i: number) => {
      const a = this.nodes[i];
      return Math.hypot(a.x - goal.x, a.y - goal.y, a.z - goal.z);
    };
    g[from] = 0;
    f[from] = h(from);
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
      const cur = open[bi];
      open[bi] = open[open.length - 1];
      open.pop();
      if (cur === to) {
        const out = [cur];
        let c = cur;
        while (came[c] >= 0) {
          c = came[c];
          out.push(c);
        }
        return out.reverse();
      }
      closed[cur] = 1;
      const a = this.nodes[cur];
      for (const nb of this.links[cur]) {
        if (closed[nb]) continue;
        const b = this.nodes[nb];
        const cost = g[cur] + Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        if (cost < g[nb]) {
          if (g[nb] === Infinity) open.push(nb);
          g[nb] = cost;
          f[nb] = cost + h(nb);
          came[nb] = cur;
        }
      }
    }
    return [];
  }
}
