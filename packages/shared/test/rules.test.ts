import { beforeAll, describe, expect, it } from "vitest";
import { Btn, DEFAULT_MATCH, DEFAULT_RULE_INDEX, decodeRules, emptyInput, encodeRules, GameWorld, initPhysics, isNormalRules, PLAYER, RULE_DEFS, TICK_RATE, type WeaponId } from "../src";

beforeAll(async () => {
  await initPhysics();
});

const index = (changes: Record<string, number>) => RULE_DEFS.map((d, i) => changes[d.key] ?? DEFAULT_RULE_INDEX[i]);

/** Two players on an open lane, `dist` apart; rules set before the match starts. */
const duel = (changes: Record<string, number>, weapon: WeaponId = "vanta", dist = 10) => {
  const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId: "arena", timeLimit: 0, killLimit: 99 }, 5);
  w.setRules(index(changes));
  w.startMatch();
  const a = w.addPlayer({ id: "a", name: "a", isBot: false, loadout: { weapon }, color: 0x3fe0d0 });
  const b = w.addPlayer({ id: "b", name: "b", isBot: false, loadout: { weapon: "vanta" }, color: 0xe05050 });
  for (const [p, z] of [[a, 24], [b, 24 - dist]] as const) {
    p.pos = { x: -14, y: 0.05, z };
    p.vel = { x: 0, y: 0, z: 0 };
    p.yaw = 0;
  }
  const tick = (c: Partial<ReturnType<typeof emptyInput>> & { n?: number } = {}) => {
    for (let i = 0; i < (c.n ?? 1); i++) w.step(new Map([["a", { ...emptyInput(i + 1), ...c }], ["b", emptyInput(1)]]));
  };
  tick({ n: 40 });
  a.protectedFor = b.protectedFor = 0;
  a.drawTimer = 0;
  return { w, a, b, tick, pitch: (y: number) => Math.atan2(y - PLAYER.standEye, dist) };
};

describe("match rules", () => {
  it("round-trips through the digit string and starts normal", () => {
    expect(isNormalRules(DEFAULT_RULE_INDEX)).toBe(true);
    const idx = index({ damage: 3, gravity: 0, slideDelay: 3 });
    expect(decodeRules(encodeRules(idx))).toEqual(idx);
    expect(decodeRules("not digits")).toEqual(DEFAULT_RULE_INDEX);
    expect(decodeRules("99999999999999")).toEqual(DEFAULT_RULE_INDEX);
  });

  it("One Shot kills with a single body hit; Low damage hurts less", () => {
    const one = duel({ damage: 3 });
    one.tick({ buttons: Btn.Fire, yaw: 0, pitch: one.pitch(1.0) });
    expect(one.b.alive).toBe(false);
    const low = duel({ damage: 0 });
    low.tick({ buttons: Btn.Fire, yaw: 0, pitch: low.pitch(1.0) });
    const normal = duel({});
    normal.tick({ buttons: Btn.Fire, yaw: 0, pitch: normal.pitch(1.0) });
    expect(100 - low.b.health).toBeLessThan(100 - normal.b.health);
  });

  it("Headshots Only ignores body hits and still counts a headshot", () => {
    const body = duel({ headshotsOnly: 1 });
    body.tick({ buttons: Btn.Fire, yaw: 0, pitch: body.pitch(1.0) });
    expect(body.b.health).toBe(100);
    const head = duel({ headshotsOnly: 1 });
    head.tick({ buttons: Btn.Fire, yaw: 0, pitch: head.pitch(1.59) });
    expect(head.b.health).toBeLessThan(100);
  });

  it("Max Health, Heal On Kill and Infinite Ammo", () => {
    const big = duel({ maxHealth: 2 });
    expect(big.a.health).toBe(200);
    const heal = duel({ damage: 3, healOnKill: 2 });
    heal.a.health = 20;
    heal.tick({ buttons: Btn.Fire, yaw: 0, pitch: heal.pitch(1.0) });
    expect(heal.a.health).toBe(100);
    const inf = duel({ infiniteAmmo: 1 });
    const ammo = inf.a.gun.ammo;
    inf.tick({ n: 120, buttons: Btn.Fire, yaw: 0, pitch: inf.pitch(1.0) });
    expect(inf.a.gun.ammo).toBe(ammo);
  });

  it("Fire Rate Very Fast shoots more often", () => {
    const shots = (changes: Record<string, number>) => {
      const d = duel(changes, "vanta", 30);
      d.a.gun.ammo = 999;
      const before = d.a.shotsFired;
      d.tick({ n: TICK_RATE, buttons: Btn.Fire, yaw: 0, pitch: d.pitch(1.0) });
      return d.a.shotsFired - before;
    };
    expect(shots({ fireRate: 2 })).toBeGreaterThan(shots({}) * 1.5);
  });

  it("Move Speed, Gravity and No Sliding change how a player moves", () => {
    const run = (changes: Record<string, number>) => {
      const d = duel(changes);
      d.a.pos = { x: -14, y: 0.05, z: 24 };
      d.tick({ n: TICK_RATE, moveZ: 1, yaw: 0 });
      return Math.abs(d.a.pos.z - 24);
    };
    expect(run({ moveSpeed: 3 })).toBeGreaterThan(run({}) * 1.4);
    const jumpApex = (changes: Record<string, number>) => {
      const d = duel(changes);
      let top = 0;
      d.tick({ buttons: Btn.Jump, yaw: 0 });
      for (let i = 0; i < TICK_RATE; i++) {
        d.tick({ yaw: 0 });
        top = Math.max(top, d.a.pos.y);
      }
      return top;
    };
    expect(jumpApex({ gravity: 0 })).toBeGreaterThan(jumpApex({}) * 1.5);
    const slide = duel({ slideDelay: 3 });
    slide.tick({ n: 5, moveZ: 1, buttons: Btn.Slide, yaw: 0 });
    expect(slide.a.sliding).toBe(false);
  });
});
