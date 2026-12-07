import { beforeAll, describe, expect, it } from "vitest";
import { BotManager, Btn, TIDE, DEFAULT_MATCH, emptyInput, GameWorld, initPhysics, PLAYER_COLORS, TICK_RATE, type GameEvent } from "../src";

beforeAll(async () => {
  await initPhysics();
});

const make = (mode: "tdm" | "ffa" = "tdm") => new GameWorld({ ...DEFAULT_MATCH, mode, mapId: "tide", timeLimit: 0, killLimit: 999 }, 7);

describe("TIDE", () => {
  it("every spawn has floor under it, room to stand and open ground ahead", () => {
    const w = make();
    const bad: string[] = [];
    for (const s of TIDE.spawns) {
      const g = w.physics.groundBelow({ x: s.pos.x, y: s.pos.y + 0.6, z: s.pos.z }, 3);
      if (g === null || !w.physics.canStand({ x: s.pos.x, y: g, z: s.pos.z })) bad.push(`${s.pos.x},${s.pos.z} ground ${g}`);
      const ahead = { x: -Math.sin(s.yaw), y: 0, z: -Math.cos(s.yaw) };
      const hit = Math.abs(s.pos.x) < 14 ? w.physics.castRay({ x: s.pos.x, y: (g ?? 0) + 1.6, z: s.pos.z }, ahead, 4) : null;
      if (hit) bad.push(`${s.pos.x},${s.pos.z} faces a wall at ${hit.toi.toFixed(1)} m`);
    }
    expect(bad).toEqual([]);
  });

  it("is mirrored: the same cover stands on every side of the middle", () => {
    const w = make();
    // A ray across each lane meets the same distance mirrored east-west and north-south.
    const cast = (x: number, z: number, dx: number, dz: number) => w.physics.castRay({ x, y: 0.7, z }, { x: dx, y: 0, z: dz }, 60)?.toi ?? -1;
    for (const z of [-11, -6, -2, 3, 9]) expect(cast(-20, z, 1, 0)).toBeCloseTo(cast(20, -z, -1, 0), 1);
    for (const x of [-18, -8, 5, 12]) expect(cast(x, -13, 0, 1)).toBeCloseTo(cast(-x, 13, 0, -1), 1);
  });

  it("running, jumping and sliding at random never gets a player out of the walls", { timeout: 120000 }, () => {
    const w = make("ffa");
    const ps = Array.from({ length: 6 }, (_, i) => w.addPlayer({ id: `p${i}`, name: "p", isBot: false, loadout: { weapon: "vanta" }, color: PLAYER_COLORS[0] }));
    let rng = 4242;
    const R = () => (rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const dirs = ps.map(() => R() * 6.28);
    let escaped = 0;
    for (let t = 0; t < TICK_RATE * 120; t++) {
      const m = new Map();
      ps.forEach((p, i) => {
        if (t % 40 === (i * 7) % 40) dirs[i] += (R() - 0.5) * 3;
        const buttons = (R() < 0.05 ? Btn.Jump : 0) | (R() < 0.02 ? Btn.Slide : 0);
        m.set(p.id, { ...emptyInput(t + 1, dirs[i], 0), moveZ: 1, buttons });
      });
      w.step(m);
      for (const p of ps) if (Math.abs(p.pos.x) > 22.2 || Math.abs(p.pos.z) > 15.2 || p.pos.y < -1 || p.pos.y > 8) escaped++;
    }
    expect(escaped).toBe(0);
  });

  it("bots reach each other across the middle and fight without leaving the map", { timeout: 90000 }, () => {
    const w = make();
    const bots = new BotManager(w, "hard", 99);
    for (let i = 0; i < 8; i++) bots.addBot(PLAYER_COLORS[i % PLAYER_COLORS.length]);
    expect(bots.nav.nodes.length).toBeGreaterThan(120);
    expect(bots.nav.path(bots.nav.nearest({ x: -18, y: 0, z: 0 }), bots.nav.nearest({ x: 18, y: 0, z: 0 })).length).toBeGreaterThan(4);
    const events: GameEvent[] = [];
    for (let t = 0; t < TICK_RATE * 60; t++) {
      const ev = w.step(bots.think());
      bots.observe(ev);
      events.push(...ev);
    }
    expect(events.some((e) => e.type === "kill")).toBe(true);
    for (const p of w.players.values()) {
      expect(Math.abs(p.pos.x)).toBeLessThan(23);
      expect(Math.abs(p.pos.z)).toBeLessThan(16);
      expect(p.pos.y).toBeGreaterThan(-2);
    }
  });
});
