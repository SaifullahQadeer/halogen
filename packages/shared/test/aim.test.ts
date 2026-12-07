import { beforeAll, describe, expect, it } from "vitest";
import { Btn, DEFAULT_MATCH, emptyInput, GameWorld, initPhysics, LOADOUT_WEAPONS, PLAYER, TICK_RATE, type GameEvent, type WeaponId } from "../src";

beforeAll(async () => {
  await initPhysics();
});

/** One duel on KILN's open west yard: the shooter aims at the target's chest and pulls the trigger once. */
const shoot = (weapon: WeaponId, dist: number, ads: boolean, seed: number) => {
  const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId: "arena", timeLimit: 0, killLimit: 99 }, seed);
  w.startMatch();
  const a = w.addPlayer({ id: "a", name: "a", isBot: false, loadout: { weapon }, color: 0x3fe0d0 });
  const b = w.addPlayer({ id: "b", name: "b", isBot: false, loadout: { weapon: "vanta" }, color: 0xe05050 });
  const put = (p: typeof a, x: number, z: number, yaw: number) => {
    p.pos = { x, y: 0.05, z };
    p.vel = { x: 0, y: 0, z: 0 };
    p.yaw = yaw;
  };
  put(a, -14, 24, 0);
  put(b, -14, 24 - dist, 0);
  a.shotIndex = seed * 7;
  const step = (n: number, cmd: () => ReturnType<typeof emptyInput>) => {
    const ev: GameEvent[] = [];
    for (let i = 0; i < n; i++) {
      const c = cmd();
      w.step(new Map([["a", c], ["b", emptyInput(i + 1)]]));
    }
    return ev;
  };
  // Settle (draw, spawn protection, ADS ramp).
  step(40, () => {
    const c = emptyInput(1);
    c.buttons = ads ? Btn.Ads : 0;
    return c;
  });
  a.protectedFor = b.protectedFor = 0;
  b.health = 100;
  a.drawTimer = 0;
  const pitch = Math.atan2(1.0 - PLAYER.standEye, dist);
  const before = b.health;
  const c = emptyInput(100);
  c.yaw = 0;
  c.pitch = pitch;
  c.buttons = Btn.Fire | (ads ? Btn.Ads : 0);
  w.step(new Map([["a", c], ["b", emptyInput(1)]]));
  return before - b.health;
};

describe("aiming at the chest: first-shot hits", () => {
  const rate = (weapon: WeaponId, dist: number, ads: boolean) => {
    let hits = 0;
    const n = 25;
    for (let k = 1; k <= n; k++) if (shoot(weapon, dist, ads, k) > 0) hits++;
    return hits / n;
  };

  it("prints and checks the hit rate of every gun", { timeout: 120000 }, () => {
    const rows: string[] = [];
    for (const weapon of LOADOUT_WEAPONS) {
      for (const ads of [false, true]) {
        const r = [5, 15, 30, 40].map((d) => `${d}m ${Math.round(rate(weapon, d, ads) * 100)}%`);
        rows.push(`${weapon.padEnd(8)} ${ads ? "ADS" : "hip"}  ${r.join("  ")}`);
      }
    }
    expect(rows.length).toBe(LOADOUT_WEAPONS.length * 2);
    // Aimed down the sights, the first round of every gun lands where the crosshair is (shotgun: within its spread, up close).
    expect(rate("vanta", 30, true)).toBeGreaterThanOrEqual(0.95);
    expect(rate("hornet", 15, true)).toBeGreaterThanOrEqual(0.95);
    expect(rate("mp40", 15, true)).toBeGreaterThanOrEqual(0.95);
    expect(rate("lance", 40, true)).toBe(1);
    expect(rate("lance", 30, true)).toBe(1);
    expect(rate("breaker", 5, true)).toBeGreaterThanOrEqual(0.9);
    // From the hip at close range every gun still hits.
    for (const weapon of LOADOUT_WEAPONS) expect(rate(weapon, 5, false), `${weapon} hip 5 m`).toBeGreaterThanOrEqual(0.9);
  });
});
