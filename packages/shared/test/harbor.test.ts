import { beforeAll, describe, expect, it } from "vitest";
import { BotManager, DEFAULT_MATCH, emptyInput, GameWorld, HARBOR, initPhysics, MAPS, PLAYER_COLORS, TICK_RATE } from "../src";

beforeAll(async () => {
  await initPhysics();
});

const world = () => new GameWorld({ ...DEFAULT_MATCH, mapId: HARBOR.id, timeLimit: 0, killLimit: 999, botDifficulty: "hard" }, 11);

describe("HARBOR", () => {
  it("is registered and keeps the other maps", () => {
    expect(MAPS.harbor).toBe(HARBOR);
    for (const id of ["kiln", "depot", "rockyard", "homestead"]) expect(MAPS[id]).toBeDefined();
    expect(HARBOR.redSide).toBe("east");
    expect(HARBOR.lamps.length).toBe(0);
    expect(HARBOR.boxes.length).toBeLessThan(1500);
  });

  it("every spawn has ground and standing room, teams spawn on their own sides", () => {
    const w = world();
    expect(HARBOR.spawns.length).toBeGreaterThanOrEqual(16);
    for (const s of HARBOR.spawns) {
      const g = w.physics.groundBelow({ x: s.pos.x, y: s.pos.y + 0.5, z: s.pos.z }, 2);
      expect(g, `ground under spawn ${JSON.stringify(s.pos)}`).not.toBeNull();
      expect(Math.abs((g ?? 0) - s.pos.y)).toBeLessThan(0.05);
      expect(w.physics.canStand(s.pos), `room at spawn ${JSON.stringify(s.pos)}`).toBe(true);
    }
    // Mirror symmetry: every spawn has a twin at -x, five per team yard.
    const key = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
    const set = new Set(HARBOR.spawns.map((s) => key(s.pos.x, s.pos.z)));
    for (const s of HARBOR.spawns) expect(set.has(key(-s.pos.x, s.pos.z)), `twin of ${JSON.stringify(s.pos)}`).toBe(true);
    expect(HARBOR.spawns.filter((s) => s.pos.x < -30 && Math.abs(s.pos.z) < 9).length).toBe(5);
    expect(HARBOR.spawns.filter((s) => s.pos.x > 30 && Math.abs(s.pos.z) < 9).length).toBe(5);
  });

  it("the collision world is mirror-symmetric (visible boxes and cylinders)", () => {
    const sig = (pos: number[], size: number[], mirror: boolean) => `${(mirror ? -pos[0] : pos[0]).toFixed(2)},${pos[1].toFixed(2)},${pos[2].toFixed(2)}|${size.map((v) => v.toFixed(2)).join(",")}`;
    const solid = HARBOR.boxes.filter((b) => b.collide !== false && b.hidden !== true && Math.abs(b.pos[0]) > 0.01 && !b.rot);
    const have = new Set(solid.map((b) => sig(b.pos, b.size, false)));
    let missing = 0;
    for (const b of solid) if (!have.has(sig(b.pos, b.size, true))) missing++;
    expect(missing).toBe(0);
  });

  it("nav graph reaches yards, warehouses, bays, the loading deck and the lanes", () => {
    const w = world();
    const bots = new BotManager(w, "hard", 5);
    const nav = bots.nav;
    expect(nav.nodes.length).toBeGreaterThan(500);
    const a = nav.nearest({ x: -37, y: 0, z: 0 });
    // Closest graph node on the same level (y within 0.8 of p.y) to the point.
    const reach = (p: { x: number; y: number; z: number }, minY = -1, maxY = 99) => {
      let n = -1;
      let best = 1e9;
      nav.nodes.forEach((node, i) => {
        if (Math.abs(node.y - p.y) > 0.8) return;
        const d = Math.hypot(node.x - p.x, node.z - p.z);
        if (d < best) {
          best = d;
          n = i;
        }
      });
      expect(n, `a node on the level of ${JSON.stringify(p)}`).toBeGreaterThanOrEqual(0);
      const node = nav.nodes[n];
      expect(best, `node near ${JSON.stringify(p)}`).toBeLessThan(2.1);
      expect(node.y, `level at ${JSON.stringify(p)}`).toBeGreaterThan(minY);
      expect(node.y, `level at ${JSON.stringify(p)}`).toBeLessThan(maxY);
      expect(nav.path(a, n).length, `path to ${JSON.stringify(p)}`).toBeGreaterThanOrEqual(n === a ? 1 : 2);
    };
    for (const sx of [-1, 1]) {
      reach({ x: sx * 37, y: 0, z: 0 }, -1, 0.5); // yards
      for (const [x, z] of [[-22.5, -16], [-27.5, -19], [-17.5, -13], [-30, -15], [-15, -15]]) reach({ x: sx * -x, y: 0, z }, -1, 0.5); // warehouse hall, aisle, ends
      for (const [x, z] of [[-27.5, 15], [-17.5, 15], [-25, 18], [-17.5, 19]]) reach({ x: sx * -x, y: 0, z }, -1, 0.5); // deck building bays
      for (const [x, z] of [[-27.5, 14], [-17.5, 18], [-30, 12.5], [-20, 20]]) reach({ x: sx * -x, y: 3.0, z }, 2.8, 3.3); // loading deck
      for (const [x, y] of [[-15, 0.7], [-18, 1.6], [-21, 2.4]]) reach({ x: sx * -x, y, z: 10 }, 0.2, 3.3); // stair ramp
      for (const [x, z] of [[-30, -26], [-20, -24], [-10, -26]]) reach({ x: sx * -x, y: 0, z }, -1, 0.5); // road
      for (const [x, z] of [[-34, 27.5], [-16, 27.5], [-6, 27.5], [-26, 22.5]]) reach({ x: sx * -x, y: 0, z }, -1, 0.5); // south lane
    }
    reach({ x: 0, y: 0, z: 8 }, -1, 0.5);
    reach({ x: 0, y: 0, z: -8 }, -1, 0.5);
    reach({ x: 0, y: 0, z: 19 }, -1, 0.5);
  });

  it("a walking player follows the nav paths up the stair and through doorways (no jamb snags)", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId: HARBOR.id, timeLimit: 0, killLimit: 999 }, 3);
    const nav = new BotManager(w, "hard", 5).nav;
    const p = w.addPlayer({ id: "h", name: "h", isBot: false, loadout: { primary: "vanta", secondary: "sting" }, color: PLAYER_COLORS[0] });
    let seq = 0;
    const goTo = (gx: number, gy: number, gz: number) => {
      let goal = -1;
      let bd = 1e9;
      nav.nodes.forEach((n, i) => {
        const d = Math.hypot(n.x - gx, n.z - gz);
        if (Math.abs(n.y - gy) < 0.8 && d < bd) {
          bd = d;
          goal = i;
        }
      });
      const path = nav.path(nav.nearest(p.pos, w.physics), goal);
      let i = 0;
      let ticks = 0;
      while (i < path.length && ticks < TICK_RATE * 40) {
        const n = nav.nodes[path[i]];
        const dx = n.x - p.pos.x;
        const dz = n.z - p.pos.z;
        if (Math.hypot(dx, dz) < 0.8 && Math.abs(n.y - p.pos.y) < 1.2) {
          i++;
          continue;
        }
        const cmd = emptyInput(++seq, Math.atan2(-dx, -dz), 0);
        cmd.moveZ = 1;
        w.step(new Map([["h", cmd]]));
        ticks++;
      }
      expect(i, `walk to ${gx},${gy},${gz}`).toBe(path.length);
    };
    for (const [x, y, z] of [[-37, 0, 0], [-27.5, 3, 14], [-17.5, 3, 19], [-22.5, 0, 15], [-22.5, 0, -15], [-35, 0, -19], [0, 0, -23], [30, 0, -15], [30, 3, 16], [36, 0, 0]] as const) goTo(x, y, z);
  });

  it("long sight lines are broken up (eye-height corridors along X and Z)", () => {
    const w = world();
    const eye = 1.6;
    // Longest free run (metres) along every line, sampled every 0.25 m. A line counts as free only when rays 0.2 m
    // either side of it are free too (a 0.4 m wide corridor, about a head): hairline gaps between props are not
    // sight lines. The arena is 84 x 60 m, so an open map would be 80 m.
    const longest = (alongX: boolean) => {
      let worst = 0;
      const [lo, hi, step] = alongX ? [-29.9, 29.9, 0.25] : [-41.9, 41.9, 0.25];
      const [a0, a1] = alongX ? [-41, 41] : [-29, 29];
      for (let c = lo; c <= hi; c += step) {
        let run = 0;
        for (let u = a0; u <= a1; u += 0.5) {
          let hit = false;
          for (const o of [-0.2, 0, 0.2]) {
            const origin = alongX ? { x: u, y: eye, z: c + o } : { x: c + o, y: eye, z: u };
            if (w.physics.castRay(origin, alongX ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }, 0.5, true)) hit = true;
          }
          run = hit ? 0 : run + 0.5;
          worst = Math.max(worst, run);
        }
      }
      return worst;
    };
    // Measured 38 m along X and 43.5 m along Z; the strip behind the south-lane containers used to run 82.5 m.
    expect(longest(true)).toBeLessThan(48);
    expect(longest(false)).toBeLessThan(48);
  });

  it("a roaming bot uses the loading deck (the stair is reachable for bots)", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId: HARBOR.id, timeLimit: 0, killLimit: 999, botDifficulty: "hard" }, 7);
    const bots = new BotManager(w, "hard", 7);
    bots.addBot(PLAYER_COLORS[1]);
    let upper = 0;
    for (let t = 0; t < TICK_RATE * 120; t++) {
      bots.observe(w.step(bots.think()));
      if (t % 30 === 0) for (const p of w.players.values()) if (p.pos.y > 2.8) upper++;
    }
    expect(upper).toBeGreaterThan(0);
  });

  it("the stack roof has no pallet stair, and no pallet leaves a bot-sized slot by the office", () => {
    // Two boxes (1.75 m) or even one full box (0.95 m = jump apex 1.31 + the capsule foot 0.34 against the 2.6 m roof
    // edge) let a player climb onto the central stack, which overlooks both spawn yards.
    const near = HARBOR.boxes.filter((b) => b.collide !== false && b.hidden !== true && Math.abs(b.pos[0]) < 4.9 && Math.abs(b.pos[2]) > 4.3 && Math.abs(b.pos[2]) < 5.2 && b.size[1] < 1.0);
    expect(near.length).toBeGreaterThan(0);
    for (const b of near) expect(b.pos[1] + b.size[1] / 2, `top of ${b.mat} at ${b.pos}`).toBeLessThan(0.9);
    // Beside the office (walls at x = +-11.5) a low prop must leave >= 1.0 m: a prop 0.65 m off the wall left a
    // bot-sized slot that wedged bots for 10+ s.
    const w = world();
    for (const sx of [-1, 1])
      for (let z = -4.2; z <= -1.2; z += 0.1) {
        const hit = w.physics.castRay({ x: sx * 11.48, y: 0.3, z }, { x: -sx, y: 0, z: 0 }, 3, true);
        if (hit) expect(hit.toi, `prop beside the office wall at z=${z.toFixed(1)}`).toBeGreaterThan(1.0);
      }
  });

  it("bots fight around the plaza without leaving the arena", () => {
    const w = world();
    const bots = new BotManager(w, "hard", 5);
    for (let i = 0; i < 6; i++) bots.addBot(PLAYER_COLORS[i + 1]);
    let kills = 0;
    let inside = 0;
    for (let t = 0; t < TICK_RATE * 90; t++) {
      const ev = w.step(bots.think());
      bots.observe(ev);
      kills += ev.filter((e) => e.type === "kill").length;
      if (t % 30 === 0)
        for (const p of w.players.values()) {
          if (Math.abs(p.pos.z) < 22 && Math.abs(p.pos.x) < 31.5 && Math.abs(p.pos.x) > 13) inside++;
        }
    }
    for (const p of w.players.values()) {
      expect(Math.abs(p.pos.x)).toBeLessThan(HARBOR.halfSize + 1);
      expect(Math.abs(p.pos.z)).toBeLessThan(31);
      expect(p.pos.y).toBeGreaterThan(-1);
    }
    expect(kills).toBeGreaterThan(2);
    expect(inside).toBeGreaterThan(0);
  });
});
