import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_MATCH, emptyInput, GameWorld, initPhysics, LOADOUT_WEAPONS, TICK_RATE, WEAPONS } from "../src";

beforeAll(async () => {
  await initPhysics();
});

const setup = () => {
  const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId: "arena", timeLimit: 0, killLimit: 25 }, 5);
  w.startMatch();
  const p = w.addPlayer({ id: "me", name: "me", isBot: false, loadout: { weapon: "vanta" }, color: 0x3fe0d0 });
  return { w, p };
};
const tick = (w: GameWorld, weapon: number | undefined, n = 1) => {
  for (let i = 0; i < n; i++) {
    const c = emptyInput(i + 1);
    if (weapon !== undefined) c.weapon = weapon;
    w.step(new Map([["me", c]]));
  }
};

describe("switching guns (keys 1-5 / wheel)", () => {
  it("takes the wanted gun out and has to draw it", () => {
    const { w, p } = setup();
    const lance = LOADOUT_WEAPONS.indexOf("lance");
    tick(w, lance);
    expect(p.gun.id).toBe("lance");
    expect(p.loadout.weapon).toBe("lance");
    expect(p.drawTimer).toBeGreaterThan(0);
    expect(p.gun.ammo).toBe(WEAPONS.lance.magSize);
  });

  it("keeps the rounds left in the gun put away", () => {
    const { w, p } = setup();
    p.gun.ammo = 7;
    tick(w, LOADOUT_WEAPONS.indexOf("hornet"));
    expect(p.gun.id).toBe("hornet");
    tick(w, LOADOUT_WEAPONS.indexOf("vanta"), TICK_RATE);
    expect(p.gun.id).toBe("vanta");
    expect(p.gun.ammo).toBe(7);
  });

  it("ignores an unknown gun and a dead player", () => {
    const { w, p } = setup();
    tick(w, 99);
    expect(p.gun.id).toBe("vanta");
    p.alive = false;
    tick(w, LOADOUT_WEAPONS.indexOf("lance"));
    expect(p.gun.id).toBe("vanta");
  });

  it("cannot fire while the new gun is being drawn", () => {
    const { w, p } = setup();
    p.protectedFor = 0;
    tick(w, LOADOUT_WEAPONS.indexOf("breaker"));
    expect(p.drawTimer).toBeGreaterThan(0);
    const before = p.gun.ammo;
    const c = emptyInput(50);
    c.buttons = 1;
    w.step(new Map([["me", c]]));
    expect(p.gun.ammo).toBe(before);
  });
});
