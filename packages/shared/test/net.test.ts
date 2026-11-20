import { beforeAll, describe, expect, it } from "vitest";
import {
  applySelf,
  Btn,
  DEFAULT_MATCH,
  GameWorld,
  initPhysics,
  packSelf,
  PLAYER,
  PLAYER_COLORS,
  unpackSelf,
  emptyInput,
  type InputCommand,
} from "../src";
import { asPumpGun } from "./pump";

beforeAll(async () => {
  await initPhysics();
});

const settings = { ...DEFAULT_MATCH, timeLimit: 0, killLimit: 999 };
const loadout = { primary: "vanta" as const, secondary: "sting" as const };

/** A scripted input stream exercising run, strafe, jump, crouch, slide, fire, reload, switch. */
const script = (i: number, yaw0: number): InputCommand => {
  const c = emptyInput(i + 1, yaw0 + Math.sin(i / 40) * 0.6, Math.sin(i / 25) * 0.2, 0);
  c.moveZ = i % 200 < 150 ? 1 : -1;
  c.moveX = Math.sin(i / 30) > 0.5 ? 1 : 0;
  if (i % 90 === 10) c.buttons |= Btn.Jump;
  if (i % 120 > 60 && i % 120 < 70) c.buttons |= Btn.Sprint | Btn.Crouch;
  else if (i % 120 < 60) c.buttons |= Btn.Sprint;
  if (i % 150 > 100) c.buttons |= Btn.Fire;
  if (i % 300 === 250) c.buttons |= Btn.Reload;
  c.slot = i % 400 > 340 ? 1 : 0;
  return c;
};

describe("client prediction parity", () => {
  it("a one-player prediction world reproduces the server exactly", () => {
    const server = new GameWorld(settings, 5);
    const client = new GameWorld(settings, 99);
    const sp = server.addPlayer({ id: "p", name: "p", isBot: false, loadout, color: PLAYER_COLORS[0] });
    const cp = client.addPlayer({ id: "p", name: "p", isBot: false, loadout, color: PLAYER_COLORS[0] });
    // Start the client from the server's authoritative state (as on join).
    applySelf(cp, unpackSelf(packSelf(sp, 0, server.tick))!);
    let maxErr = 0;
    let shotsServer = 0,
      shotsClient = 0;
    for (let i = 0; i < 600; i++) {
      const cmd = script(i, sp.yaw);
      shotsServer += server.step(new Map([["p", cmd]])).filter((e) => e.type === "shot").length;
      shotsClient += client.predictTick("p", cmd, true).filter((e) => e.type === "shot").length;
      maxErr = Math.max(maxErr, Math.hypot(sp.pos.x - cp.pos.x, sp.pos.y - cp.pos.y, sp.pos.z - cp.pos.z));
    }
    expect(maxErr).toBeLessThan(0.02);
    expect(shotsClient).toBe(shotsServer);
    expect(cp.weapons[0].ammo).toBe(sp.weapons[0].ammo);
    expect(cp.slot).toBe(sp.slot);
  });

  it("reconciliation (apply acked state + replay pending inputs) converges", () => {
    const server = new GameWorld(settings, 5);
    const client = new GameWorld(settings, 99);
    const sp = server.addPlayer({ id: "p", name: "p", isBot: false, loadout, color: PLAYER_COLORS[0] });
    const cp = client.addPlayer({ id: "p", name: "p", isBot: false, loadout, color: PLAYER_COLORS[0] });
    applySelf(cp, unpackSelf(packSelf(sp, 0, server.tick))!);
    const pending: InputCommand[] = [];
    const LATENCY = 9; // ticks of inputs in flight
    for (let i = 0; i < 400; i++) {
      const cmd = script(i, 0);
      pending.push(cmd);
      client.predictTick("p", cmd, false);
      // Server is LATENCY ticks behind the client.
      if (i >= LATENCY) server.step(new Map([["p", pending.find((c) => c.seq === i + 1 - LATENCY)!]]));
      if (i % 3 === 0 && i >= LATENCY) {
        const self = unpackSelf(packSelf(sp, sp.lastInputSeq, server.tick))!;
        applySelf(cp, self);
        for (const c of pending) if (c.seq > self.ack) client.predictTick("p", c, false);
      }
    }
    // Catch the server up and compare the final state.
    for (let s = 400 - LATENCY + 1; s <= 400; s++) server.step(new Map([["p", pending.find((c) => c.seq === s)!]]));
    expect(Math.hypot(sp.pos.x - cp.pos.x, sp.pos.z - cp.pos.z)).toBeLessThan(0.02);
  });
});

describe("shotgun prediction", () => {
  /** Spam-click (buffered pulls), reload, interrupt the reload by firing, switch. */
  const shotgunScript = (i: number): InputCommand => {
    const c = emptyInput(i + 1, Math.sin(i / 50) * 0.8, 0.3, 0);
    c.moveZ = i % 160 < 100 ? 1 : 0;
    if (i % 11 === 0) c.buttons |= Btn.Fire;
    if (i % 260 === 200) c.buttons |= Btn.Reload;
    c.slot = i % 500 > 470 ? 1 : 0;
    return c;
  };

  it("buffered pulls and shell-by-shell reloads predict exactly, through reconciliation", () => asPumpGun(() => {
    const sg = { primary: "breaker" as const, secondary: "sting" as const };
    const server = new GameWorld(settings, 5);
    const client = new GameWorld(settings, 99);
    const sp = server.addPlayer({ id: "p", name: "p", isBot: false, loadout: sg, color: PLAYER_COLORS[0] });
    const cp = client.addPlayer({ id: "p", name: "p", isBot: false, loadout: sg, color: PLAYER_COLORS[0] });
    applySelf(cp, unpackSelf(packSelf(sp, 0, server.tick))!);
    const pending: InputCommand[] = [];
    const LATENCY = 7;
    let shellsServer = 0,
      interrupts = 0;
    for (let i = 0; i < 900; i++) {
      const cmd = shotgunScript(i);
      pending.push(cmd);
      client.predictTick("p", cmd, false);
      if (i >= LATENCY) {
        const ev = server.step(new Map([["p", pending.find((c) => c.seq === i + 1 - LATENCY)!]]));
        shellsServer += ev.filter((e) => e.type === "shell").length;
        interrupts += ev.filter((e) => e.type === "reloadend" && e.interrupted).length;
      }
      if (i % 3 === 0 && i >= LATENCY) {
        const self = unpackSelf(packSelf(sp, sp.lastInputSeq, server.tick))!;
        expect(self.fireBuffer).toBe(sp.fireBuffer);
        applySelf(cp, self);
        for (const c of pending) if (c.seq > self.ack) client.predictTick("p", c, false);
      }
    }
    for (let s = 900 - LATENCY + 1; s <= 900; s++) server.step(new Map([["p", pending.find((c) => c.seq === s)!]]));
    expect(shellsServer).toBeGreaterThan(0);
    expect(interrupts).toBeGreaterThan(0);
    expect(cp.weapons[0].ammo).toBe(sp.weapons[0].ammo);
    expect(cp.shotIndex).toBe(sp.shotIndex);
    expect(cp.reloadTimer).toBeCloseTo(sp.reloadTimer, 9);
    expect(cp.fireBuffer).toBeCloseTo(sp.fireBuffer, 9);
    expect(cp.cooldown).toBeCloseTo(sp.cooldown, 9);
  }));
});

describe("lag compensation with fractional view ticks", () => {
  it("hits a strafing target at an interpolated past position", () => {
    const w = new GameWorld(settings, 3);
    const a = w.addPlayer({ id: "a", name: "a", isBot: false, loadout: { primary: "lance", secondary: "sting" }, color: 1 });
    const b = w.addPlayer({ id: "b", name: "b", isBot: false, loadout, color: 2 });
    a.pos = { x: -20, y: 0.05, z: 24 };
    b.pos = { x: -20, y: 0.05, z: 14 };
    const idle = () => new Map([["a", { ...emptyInput(w.tick + 1, 0, 0, 0), buttons: Btn.Ads }], ["b", emptyInput(w.tick + 1, 0, 0, 0)]]);
    for (let i = 0; i < 30; i++) w.step(idle());
    a.protectedFor = b.protectedFor = 0;
    // b strafes right; record where b is at a fractional tick.
    const ticks: { tick: number; x: number }[] = [];
    for (let i = 0; i < 20; i++) {
      w.step(new Map([["a", { ...emptyInput(w.tick + 1, 0, 0, 0), buttons: Btn.Ads }], ["b", { ...emptyInput(w.tick + 1, 0, 0, 0), moveX: 1 }]]));
      ticks.push({ tick: w.tick, x: b.pos.x });
    }
    const view = ticks[4].tick + 0.5;
    const viewX = (ticks[4].x + ticks[5].x) / 2;
    // Aim exactly at b's interpolated chest at that view tick.
    const eye = a.eye();
    const dx = viewX - eye.x,
      dz = b.pos.z - eye.z;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(b.pos.y + 1.0 - eye.y, Math.hypot(dx, dz));
    a.cooldown = 0;
    const ev = w.step(new Map([["a", { ...emptyInput(w.tick + 1, yaw, pitch, 0), buttons: Btn.Fire | Btn.Ads, viewTick: view }]]));
    expect(Math.abs(b.pos.x - viewX)).toBeGreaterThan(0.5); // b has moved on
    expect(ev.some((e) => e.type === "damage" && e.victim === "b")).toBe(true);
  });
});

describe("match restart", () => {
  it("resets scores and respawns everyone", () => {
    const w = new GameWorld({ ...settings, killLimit: 1 }, 2);
    const a = w.addPlayer({ id: "a", name: "a", isBot: false, loadout, color: 1 });
    const b = w.addPlayer({ id: "b", name: "b", isBot: false, loadout, color: 2 });
    b.protectedFor = 0;
    w.applyDamage(a, b, 999, false);
    expect(w.phase).toBe("ended");
    expect(a.kills).toBe(1);
    w.restartMatch();
    expect(w.phase).toBe("live");
    expect(a.kills + b.deaths).toBe(0);
    expect(b.alive).toBe(true);
    expect(b.health).toBe(PLAYER.maxHealth);
  });
});
