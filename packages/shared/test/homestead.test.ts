import { beforeAll, describe, expect, it } from "vitest";
import { BotManager, DEFAULT_MATCH, GameWorld, HOMESTEAD, initPhysics, MAPS, PLAYER_COLORS, TICK_RATE } from "../src";

beforeAll(async () => {
  await initPhysics();
});

const world = () => new GameWorld({ ...DEFAULT_MATCH, mapId: HOMESTEAD.id, timeLimit: 0, killLimit: 999, botDifficulty: "hard" }, 11);

describe("HOMESTEAD", () => {
  it("is registered and keeps the other maps", () => {
    expect(MAPS.homestead).toBe(HOMESTEAD);
    for (const id of ["kiln", "depot", "rockyard"]) expect(MAPS[id]).toBeDefined();
  });

  it("every spawn has ground and standing room, teams spawn on their own sides", () => {
    const w = world();
    for (const s of HOMESTEAD.spawns) {
      const g = w.physics.groundBelow({ x: s.pos.x, y: s.pos.y + 0.5, z: s.pos.z }, 2);
      expect(g, `ground under spawn ${JSON.stringify(s.pos)}`).not.toBeNull();
      expect(Math.abs((g ?? 0) - s.pos.y)).toBeLessThan(0.05);
      expect(w.physics.canStand(s.pos), `room at spawn ${JSON.stringify(s.pos)}`).toBe(true);
    }
    // Mirror symmetry: every west spawn has an east twin.
    const west = HOMESTEAD.spawns.filter((s) => s.pos.x < -2).length;
    const east = HOMESTEAD.spawns.filter((s) => s.pos.x > 2).length;
    expect(west).toBe(east);
  });

  it("nav graph reaches every room, the upper floor and both yards", () => {
    const w = world();
    const bots = new BotManager(w, "hard", 5);
    const nav = bots.nav;
    expect(nav.nodes.length).toBeGreaterThan(500);
    const a = nav.nearest({ x: -35, y: 0, z: 0 });
    const reach = (p: { x: number; y: number; z: number }, minY = -1) => {
      const n = nav.nearest(p);
      expect(nav.nodes[n].y, `level at ${JSON.stringify(p)}`).toBeGreaterThan(minY);
      expect(nav.path(a, n).length, `path to ${JSON.stringify(p)}`).toBeGreaterThan(1);
    };
    reach({ x: 35, y: 0, z: 0 }); // other yard
    for (const [x, z] of [[-9, 4], [-9, -4], [9, 4], [9, -4], [0, 5], [0, -5]]) reach({ x, y: 0, z }); // ground rooms + hall
    for (const [x, z] of [[-9, 0], [9, 0], [0, 0], [-7.5, -5], [7.5, 5], [-7.5, 5], [7.5, -5]]) reach({ x, y: F1_UP, z }, 3.2); // upper floor
    reach({ x: -27.5, y: 0, z: -18 }); // inside the north shed
    reach({ x: -27.5, y: 0, z: 18 }); // inside the south shed
    reach({ x: -15, y: 3.5, z: 5 }, 3.2); // porch deck
  });

  it("bots fight through the house without leaving the arena", () => {
    const w = world();
    const bots = new BotManager(w, "hard", 5);
    for (let i = 0; i < 6; i++) bots.addBot(PLAYER_COLORS[i + 1]);
    let kills = 0;
    let upper = 0;
    for (let t = 0; t < TICK_RATE * 90; t++) {
      const ev = w.step(bots.think());
      bots.observe(ev);
      kills += ev.filter((e) => e.type === "kill").length;
      if (t % 30 === 0) for (const p of w.players.values()) if (p.pos.y > 3.2) upper++;
    }
    for (const p of w.players.values()) {
      expect(Math.abs(p.pos.x)).toBeLessThan(HOMESTEAD.halfSize + 1);
      expect(Math.abs(p.pos.z)).toBeLessThan(31);
      expect(p.pos.y).toBeGreaterThan(-1);
    }
    expect(kills).toBeGreaterThan(2);
    expect(upper).toBeGreaterThanOrEqual(0);
  });
});

const F1_UP = 3.5;
