import { beforeAll, describe, expect, it } from "vitest";
import { ARENA, INDUSTRIAL, BotManager, Btn, DEFAULT_MATCH, emptyInput, GameWorld, initPhysics, PLAYER_COLORS, TICK_RATE, WAREHOUSE, type GameEvent } from "../src";

beforeAll(async () => {
  await initPhysics();
});

describe("mesh maps", () => {
  for (const map of [ARENA, WAREHOUSE, INDUSTRIAL]) {
    // Inner faces of the model's outer walls (x, z).
    const [bx, bz] = map === ARENA ? [40, 32] : map === WAREHOUSE ? [30, 40] : [31, 28];
    it(`${map.id}: running, jumping and sliding at random never gets a player past the outer walls`, { timeout: 120000 }, () => {
      const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId: map.id, timeLimit: 0, killLimit: 999 }, 3);
      const ps = Array.from({ length: 6 }, (_, i) => w.addPlayer({ id: `p${i}`, name: "p", isBot: false, loadout: { weapon: "vanta" }, color: PLAYER_COLORS[0] }));
      let rng = 12345;
      const R = () => (rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const dirs = ps.map(() => R() * 6.28);
      let escaped = 0;
      for (let t = 0; t < TICK_RATE * 150; t++) {
        const m = new Map();
        ps.forEach((p, i) => {
          if (t % 40 === (i * 7) % 40) dirs[i] += (R() - 0.5) * 3;
          const buttons = (R() < 0.05 ? Btn.Jump : 0) | (R() < 0.02 ? Btn.Slide : 0);
          m.set(p.id, { ...emptyInput(t + 1, dirs[i], 0), moveZ: 1, buttons });
        });
        w.step(m);
        for (const p of ps) if (Math.abs(p.pos.x) > bx || Math.abs(p.pos.z) > bz || p.pos.y < -1) escaped++;
      }
      expect(escaped).toBe(0);
    });

    const make = () => new GameWorld({ ...DEFAULT_MATCH, mapId: map.id, timeLimit: 0, killLimit: 999, botDifficulty: "normal" }, 7);

    it(`${map.id}: every spawn has floor under it and room to stand`, () => {
      const w = make();
      const bad: string[] = [];
      for (const s of map.spawns) {
        const g = w.physics.groundBelow({ x: s.pos.x, y: s.pos.y + 0.6, z: s.pos.z }, 3);
        if (g === null || !w.physics.canStand({ x: s.pos.x, y: g, z: s.pos.z })) bad.push(`${s.pos.x},${s.pos.z} ground ${g}`);
        // Team spawns look into open space, not at a wall.
        const ahead = { x: -Math.sin(s.yaw), y: 0, z: -Math.cos(s.yaw) };
        if (Math.abs(s.pos.z) < 20) {
          const hit = w.physics.castRay({ x: s.pos.x, y: (g ?? 0) + 1.6, z: s.pos.z }, ahead, 6);
          if (hit) bad.push(`${s.pos.x},${s.pos.z} faces a wall at ${hit.toi.toFixed(1)} m`);
        }
      }
      expect(bad).toEqual([]);
    });

    it(`${map.id}: bots reach each other and fight without leaving the map`, { timeout: 90000 }, () => {
      const w = make();
      const bots = new BotManager(w, "hard", 99);
      for (let i = 0; i < 8; i++) bots.addBot(PLAYER_COLORS[i % PLAYER_COLORS.length]);
      expect(bots.nav.nodes.length).toBeGreaterThan(300);
      // Both team ends are connected.
      expect(bots.nav.path(bots.nav.nearest({ x: -22, y: 0, z: 0 }), bots.nav.nearest({ x: 22, y: 0, z: 0 })).length).toBeGreaterThan(5);
      const events: GameEvent[] = [];
      for (let t = 0; t < TICK_RATE * 60; t++) {
        const ev = w.step(bots.think());
        bots.observe(ev);
        events.push(...ev);
      }
      expect(events.some((e) => e.type === "kill")).toBe(true);
      for (const p of w.players.values()) {
        expect(Math.abs(p.pos.x)).toBeLessThan(map.halfSize + 1);
        expect(Math.abs(p.pos.z)).toBeLessThan(map.halfSize + 1);
        expect(p.pos.y).toBeGreaterThan(-2);
      }
    });
  }
});
