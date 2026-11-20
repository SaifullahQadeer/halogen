import { beforeAll, describe, expect, it } from "vitest";
import {
  Btn,
  BotManager,
  DEFAULT_MATCH,
  GameWorld,
  initPhysics,
  KILN,
  DEPOT,
  MOVE,
  PENDING_COLOR,
  PLAYER,
  HITBOX,
  PLAYER_COLORS,
  TEAM_COLORS,
  TICK_RATE,
  WEAPONS,
  emptyInput,
  currentSpread,
  TICK_DT,
  isValidLoadout,
  SECONDARY_WEAPONS,
  PRIMARY_WEAPONS,
  type GameEvent,
  type InputCommand,
  type SimPlayer,
  type WeaponId,
} from "../src";
import { asPumpGun } from "./pump";

beforeAll(async () => {
  await initPhysics();
});

const newWorld = () => new GameWorld({ ...DEFAULT_MATCH, timeLimit: 0, killLimit: 999 }, 42);

const addHuman = (w: GameWorld, id: string, primary: WeaponId = "vanta") =>
  w.addPlayer({ id, name: id, isBot: false, loadout: { primary, secondary: "sting" }, color: PLAYER_COLORS[0] });

/** Teleport helper (feet position) that also resets kinematic state. */
const place = (p: SimPlayer, x: number, y: number, z: number, yaw = 0) => {
  p.pos = { x, y, z };
  p.vel = { x: 0, y: 0, z: 0 };
  p.yaw = yaw;
  p.grounded = false;
  p.protectedFor = 0;
  p.drawTimer = 0;
};

const run = (w: GameWorld, ticks: number, cmds: (tick: number) => Record<string, Partial<InputCommand>>) => {
  const events: GameEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    const m = new Map<string, InputCommand>();
    const given = cmds(i);
    for (const p of w.players.values()) {
      m.set(p.id, { ...emptyInput(i + 1, p.yaw, p.pitch, p.slot), ...(given[p.id] ?? {}) });
    }
    events.push(...w.step(m));
  }
  return events;
};

describe("map & physics", () => {
  it("every spawn is above ground and has standing room", () => {
    const w = newWorld();
    for (const s of KILN.spawns) {
      const g = w.physics.groundBelow({ x: s.pos.x, y: s.pos.y + 0.5, z: s.pos.z }, 2);
      expect(g, `ground under spawn ${JSON.stringify(s.pos)}`).not.toBeNull();
      expect(Math.abs((g ?? 0) - s.pos.y)).toBeLessThan(0.05);
      expect(w.physics.canStand(s.pos), `room at spawn ${JSON.stringify(s.pos)}`).toBe(true);
    }
  });

  it("rays are blocked by the Crucible platform", () => {
    const w = newWorld();
    expect(w.physics.lineClear({ x: -10, y: 1.5, z: 0 }, { x: 10, y: 1.5, z: 0 })).toBe(false);
    expect(w.physics.lineClear({ x: -10, y: 8, z: 20 }, { x: 10, y: 8, z: 20 })).toBe(true);
  });
});

describe("movement", () => {
  it("accelerates to walk speed on flat ground and stops quickly", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, -18, 0.05, 20, 0);
    run(w, 10, () => ({}));
    run(w, 40, () => ({ a: { moveZ: 1 } }));
    const speed = Math.hypot(p.vel.x, p.vel.z);
    expect(speed).toBeGreaterThan(MOVE.walkSpeed * 0.93);
    expect(speed).toBeLessThan(MOVE.walkSpeed * 1.05);
    run(w, 20, () => ({ a: {} }));
    expect(Math.hypot(p.vel.x, p.vel.z)).toBeLessThan(0.05);
  });

  it("Shift slide dash: one press from a run glides fast for the whole slide", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, -18, 0.05, 20, 0);
    run(w, 10, () => ({}));
    run(w, 25, () => ({ a: { moveZ: 1 } }));
    const before = Math.hypot(p.vel.x, p.vel.z);
    run(w, 1, () => ({ a: { moveZ: 1, buttons: Btn.Slide } }));
    expect(p.sliding).toBe(true);
    const peak = Math.hypot(p.vel.x, p.vel.z);
    expect(peak).toBeGreaterThan(Math.max(before, MOVE.slideSpeed * 0.9));
    // Released at once: the dash still runs (it is not held like a crouch slide).
    run(w, 20, () => ({ a: { moveZ: 1 } }));
    expect(p.sliding).toBe(true);
    run(w, 60, () => ({ a: { moveZ: 1 } }));
    expect(p.sliding).toBe(false);
    // Cooldown: an immediate second press does nothing.
    run(w, 1, () => ({ a: { moveZ: 1, buttons: Btn.Slide } }));
    run(w, 1, () => ({ a: { moveZ: 1 } }));
    expect(p.sliding).toBe(p.slideCooldown <= 0);
  });

  it("sprint is faster than walking", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, -18, 0.05, 20, 0);
    run(w, 10, () => ({}));
    run(w, 60, () => ({ a: { moveZ: 1, buttons: Btn.Sprint } }));
    expect(Math.hypot(p.vel.x, p.vel.z)).toBeGreaterThan(MOVE.sprintSpeed * 0.92);
  });

  it("jumps to roughly 1.3 m and lands", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, -18, 0.05, 20);
    run(w, 15, () => ({}));
    expect(p.grounded).toBe(true);
    const base = p.pos.y;
    let peak = base;
    const ev: GameEvent[] = [];
    for (let i = 0; i < 70; i++) {
      ev.push(...run(w, 1, () => ({ a: { buttons: i < 2 ? Btn.Jump : 0 } })));
      peak = Math.max(peak, p.pos.y);
    }
    expect(peak - base).toBeGreaterThan(1.15);
    expect(peak - base).toBeLessThan(1.5);
    expect(p.grounded).toBe(true);
    expect(ev.some((e) => e.type === "jump")).toBe(true);
  });

  it("is blocked by walls", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    // West face of the Crucible is x = -6; walk +x into it.
    place(p, -9, 0.05, -2, -Math.PI / 2);
    run(w, 120, () => ({ a: { moveZ: 1, yaw: -Math.PI / 2 } }));
    expect(p.pos.x).toBeLessThan(-6 - PLAYER.radius + 0.05);
    expect(p.pos.x).toBeGreaterThan(-6.6);
  });

  it("climbs the north ramp onto the Crucible", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, 0, 0.05, -19, Math.PI); // yaw π faces +z
    run(w, 5, () => ({}));
    run(w, 240, () => ({ a: { moveZ: 1, yaw: Math.PI } }));
    expect(p.pos.y).toBeGreaterThan(2.9);
    expect(p.pos.z).toBeGreaterThan(-6);
  });

  it("crouching lowers the eye and slows movement", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, -18, 0.05, 20);
    run(w, 10, () => ({}));
    run(w, 60, () => ({ a: { moveZ: 1, buttons: Btn.Crouch } }));
    expect(p.crouch).toBe(1);
    expect(p.eyeHeight()).toBeCloseTo(PLAYER.crouchEye, 2);
    expect(Math.hypot(p.vel.x, p.vel.z)).toBeLessThan(MOVE.crouchSpeed * 1.08);
  });

  it("slides when crouching out of a sprint", () => {
    const w = newWorld();
    const p = addHuman(w, "a");
    place(p, -17, 0.05, -7, Math.PI); // yaw π → forward +z
    run(w, 5, () => ({}));
    run(w, 40, () => ({ a: { moveZ: 1, buttons: Btn.Sprint, yaw: Math.PI } }));
    const ev = run(w, 3, () => ({ a: { moveZ: 1, buttons: Btn.Sprint | Btn.Crouch, yaw: Math.PI } }));
    expect(ev.some((e) => e.type === "slide")).toBe(true);
    expect(p.sliding).toBe(true);
    expect(Math.hypot(p.vel.x, p.vel.z)).toBeGreaterThan(10);
  });
});

describe("combat", () => {
  const duel = (shooterWeapon: WeaponId = "vanta") => {
    const w = newWorld();
    const a = addHuman(w, "a", shooterWeapon);
    const b = addHuman(w, "b");
    // Open ground south-west; a looks down -z at b.
    place(a, -20, 0.05, 24, 0);
    place(b, -20, 0.05, 14, 0);
    run(w, 10, () => ({}));
    a.protectedFor = b.protectedFor = 0;
    a.drawTimer = b.drawTimer = 0;
    return { w, a, b };
  };

  it("hitscan body shot deals weapon damage", () => {
    const { w, b } = duel();
    // Aim at chest: eye 1.62 → chest 1.0 over 10 m.
    const pitch = Math.atan2(1.0 - PLAYER.standEye, 10);
    const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire, pitch, yaw: 0 } }));
    const dmg = ev.find((e) => e.type === "damage");
    expect(dmg).toBeDefined();
    if (dmg?.type !== "damage") return;
    expect(dmg.victim).toBe("b");
    expect(dmg.headshot).toBe(false);
    expect(dmg.amount).toBe(WEAPONS.vanta.damage);
    expect(b.health).toBe(100 - WEAPONS.vanta.damage);
  });

  it("headshots apply the head multiplier", () => {
    const { w, a } = duel();
    a.ads = 1;
    const pitch = Math.atan2(HITBOX.headOffsetStand - PLAYER.standEye, 10);
    const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire | Btn.Ads, pitch, yaw: 0 } }));
    const dmg = ev.find((e) => e.type === "damage");
    expect(dmg?.type === "damage" && dmg.headshot).toBe(true);
    if (dmg?.type === "damage") expect(dmg.amount).toBe(Math.round(WEAPONS.vanta.damage * WEAPONS.vanta.headMultiplier));
  });

  it("walls stop bullets", () => {
    const w = newWorld();
    const a = addHuman(w, "a");
    const b = addHuman(w, "b");
    // Crucible between them along x.
    place(a, -10, 0.05, 0, -Math.PI / 2);
    place(b, 10, 0.05, 0);
    run(w, 10, () => ({}));
    a.protectedFor = b.protectedFor = 0;
    a.drawTimer = 0;
    const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire, yaw: -Math.PI / 2, pitch: -0.05 } }));
    expect(ev.find((e) => e.type === "shot")).toBeDefined();
    expect(ev.find((e) => e.type === "damage")).toBeUndefined();
  });

  it("kills, credits the killer and respawns the victim", () => {
    const { w, a, b } = duel("lance");
    const pitch = Math.atan2(HITBOX.headOffsetStand - PLAYER.standEye, 10);
    a.ads = 1;
    const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire | Btn.Ads, pitch, yaw: 0 } }));
    const kill = ev.find((e) => e.type === "kill");
    expect(kill?.type === "kill" && kill.killer === "a" && kill.headshot).toBe(true);
    expect(b.alive).toBe(false);
    expect(a.kills).toBe(1);
    expect(b.deaths).toBe(1);
    const later = run(w, Math.ceil(PLAYER.respawnTime * TICK_RATE) + 2, () => ({}));
    expect(later.some((e) => e.type === "spawn" && e.player === "b")).toBe(true);
    expect(b.alive).toBe(true);
    expect(b.health).toBe(PLAYER.maxHealth);
  });

  it("same-tick trades: both shooters land their shot and both die, whatever the join order", () => {
    for (const order of [["a", "b"], ["b", "a"]]) {
      const w = newWorld();
      for (const id of order) addHuman(w, id, "lance");
      const a = w.players.get("a")!;
      const b = w.players.get("b")!;
      place(a, -20, 0.05, 24, 0);
      place(b, -20, 0.05, 14, Math.PI);
      run(w, 10, () => ({}));
      a.protectedFor = b.protectedFor = 0;
      a.drawTimer = b.drawTimer = 0;
      a.ads = b.ads = 1;
      const pitch = Math.atan2(HITBOX.headOffsetStand - PLAYER.standEye, 10);
      const ev = run(w, 1, () => ({
        a: { buttons: Btn.Fire | Btn.Ads, pitch, yaw: 0 },
        b: { buttons: Btn.Fire | Btn.Ads, pitch, yaw: Math.PI },
      }));
      expect(ev.filter((e) => e.type === "shot").length).toBe(2);
      expect(ev.filter((e) => e.type === "kill").length).toBe(2);
      expect(a.alive).toBe(false);
      expect(b.alive).toBe(false);
      expect(a.kills).toBe(1);
      expect(b.kills).toBe(1);
    }
  });

  it("air spread uses a short grounded coyote window (no flicker on steps), jumps count at once", () => {
    const { a } = duel();
    const w = WEAPONS.vanta;
    a.vel = { x: 0, y: 0, z: 0 };
    a.bloom = 0;
    a.grounded = true;
    a.airTime = 0;
    const base = currentSpread(a, w);
    // A one- or two-tick grounded flicker (stairs, ramp lip) leaves the spread alone.
    a.grounded = false;
    for (const ticks of [1, 2, 4]) {
      a.airTime = ticks * TICK_DT;
      expect(currentSpread(a, w)).toBeCloseTo(base, 10);
    }
    // Properly airborne: the air penalty applies.
    a.airTime = 6 * TICK_DT;
    expect(currentSpread(a, w)).toBeCloseTo(base + w.spread.air, 10);
    // A jump sets airTime past the coyote window immediately.
    a.airTime = MOVE.coyoteTime + 1;
    expect(currentSpread(a, w)).toBeCloseTo(base + w.spread.air, 10);
  });

  it("automatic fire empties the magazine then reloads", () => {
    const { w, a } = duel();
    const ticks = Math.ceil(WEAPONS.vanta.magSize * WEAPONS.vanta.fireInterval * TICK_RATE) + 10;
    const ev = run(w, ticks, () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0 } }));
    expect(ev.filter((e) => e.type === "shot").length).toBe(WEAPONS.vanta.magSize);
    expect(ev.some((e) => e.type === "reload")).toBe(true);
    run(w, Math.ceil(WEAPONS.vanta.reloadTime * TICK_RATE) + 2, () => ({}));
    expect(a.weapons[0].ammo).toBe(WEAPONS.vanta.magSize);
  });

  it("fire selector cycles auto → burst → semi and each mode fires correctly", () => {
    const { w, a } = duel();
    const shots = (ev: GameEvent[]) => ev.filter((e) => e.type === "shot").length;
    const hold = () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0.4 } });
    // Auto: holding fires continuously.
    expect(shots(run(w, 30, hold))).toBeGreaterThan(4);
    run(w, 40, () => ({}));
    // Switch to burst: one pull (held) fires exactly three rounds.
    const sw = run(w, 2, (t) => ({ a: { buttons: t === 0 ? Btn.FireMode : 0 } }));
    expect(sw.find((e) => e.type === "firemode")).toMatchObject({ mode: "burst" });
    expect(shots(run(w, 40, hold))).toBe(3);
    run(w, 40, () => ({}));
    // Semi: one pull, one round, however long it is held.
    run(w, 2, (t) => ({ a: { buttons: t === 0 ? Btn.FireMode : 0 } }));
    expect(a.weapons[0].mode).toBe(2);
    expect(shots(run(w, 40, hold))).toBe(1);
    // Wraps back to auto.
    run(w, 2, (t) => ({ a: { buttons: t === 0 ? Btn.FireMode : 0 } }));
    expect(a.weapons[0].mode).toBe(0);
  });

  it("full-auto cadence is perfectly even (whole-tick fire intervals)", () => {
    const { w } = duel();
    const shotTicks: number[] = [];
    for (let t = 0; t < 90; t++) {
      const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0.4 } }));
      if (ev.some((e) => e.type === "shot")) shotTicks.push(t);
    }
    const gaps = shotTicks.slice(1).map((t, i) => t - shotTicks[i]);
    expect(gaps.length).toBeGreaterThan(10);
    expect(new Set(gaps)).toEqual(new Set([Math.round(WEAPONS.vanta.fireInterval * TICK_RATE)]));
  });

  it("recoil follows the weapon's pattern and the first round after a pause is tighter", () => {
    const { w, a } = duel();
    const spray = () => {
      run(w, 40, () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0.4 } }));
      return a.recoilYaw;
    };
    const first = spray();
    run(w, 120, () => ({})); // full recovery, spray resets
    expect(Math.abs(a.recoilYaw)).toBeLessThan(1e-3);
    expect(a.sprayIndex).toBe(0);
    a.weapons[0].ammo = WEAPONS.vanta.magSize;
    const second = spray();
    // Same pattern both times (only a small random part differs).
    expect(Math.abs(first - second)).toBeLessThan(WEAPONS.vanta.recoil.yaw * 1.5);
    // Sustained fire settles: the climb stays well under the cap.
    expect(a.recoilPitch).toBeLessThan(WEAPONS.vanta.recoil.max * 0.8);
  });

  it("switching weapons enforces draw time", () => {
    const { w, a } = duel();
    run(w, 1, () => ({ a: { slot: 1 } }));
    expect(a.slot).toBe(1);
    const early = run(w, 3, (t) => ({ a: { slot: 1, buttons: t === 1 ? Btn.Fire : 0, yaw: Math.PI } }));
    expect(early.some((e) => e.type === "shot")).toBe(false);
    run(w, Math.ceil(WEAPONS.sting.drawTime * TICK_RATE), () => ({ a: { slot: 1 } }));
    const ev = run(w, 2, (t) => ({ a: { slot: 1, buttons: t === 0 ? Btn.Fire : 0, yaw: Math.PI } }));
    expect(ev.filter((e) => e.type === "shot").length).toBe(1);
  });

  it("regenerates health after the regen delay", () => {
    const { w, b } = duel();
    b.health = 40;
    b.lastDamageAt = w.time;
    run(w, Math.ceil((PLAYER.regenDelay + 3) * TICK_RATE), () => ({}));
    expect(b.health).toBe(PLAYER.maxHealth);
  });

  it("lag compensation rewinds hitboxes to the viewed tick", () => {
    const { w, a, b } = duel();
    a.ads = 1;
    const viewTick = w.tick;
    // Move b out of the line of fire, then shoot where b *was*.
    const pitch = Math.atan2(1.0 - PLAYER.standEye, 10);
    run(w, 20, () => ({ a: { buttons: Btn.Ads }, b: { moveX: 1, yaw: 0 } }));
    expect(Math.abs(b.pos.x - -20)).toBeGreaterThan(0.8);
    const miss = run(w, 1, () => ({ a: { buttons: Btn.Fire | Btn.Ads, pitch, yaw: 0 } }));
    expect(miss.find((e) => e.type === "damage")).toBeUndefined();
    run(w, 1, () => ({ a: { buttons: Btn.Ads } }));
    a.cooldown = 0;
    const hit = run(w, 1, () => ({ a: { buttons: Btn.Fire | Btn.Ads, pitch, yaw: 0, viewTick } }));
    expect(hit.find((e) => e.type === "damage")).toBeDefined();
  });
});

describe("bots", () => {
  it("nav graph covers ground, ramps and roofs", () => {
    const w = newWorld();
    const bots = new BotManager(w, "normal");
    const nav = bots.nav;
    expect(nav.nodes.length).toBeGreaterThan(400);
    const ground = nav.nearest({ x: -30, y: 0, z: -28 });
    const crucible = nav.nearest({ x: 2, y: 3, z: 2 });
    const roof = nav.nearest({ x: 34, y: 3, z: -5 });
    expect(nav.nodes[crucible].y).toBeGreaterThan(2.9);
    expect(nav.nodes[roof].y).toBeGreaterThan(2.9);
    expect(nav.path(ground, crucible).length).toBeGreaterThan(3);
    expect(nav.path(ground, roof).length).toBeGreaterThan(3);
  });

  it("DEPOT: spawns have standing room, nav connects both yards, bots fight", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mapId: DEPOT.id, timeLimit: 0, killLimit: 999, botDifficulty: "hard" }, 11);
    for (const s of DEPOT.spawns) {
      const g = w.physics.groundBelow({ x: s.pos.x, y: s.pos.y + 0.5, z: s.pos.z }, 2);
      expect(g, `ground under spawn ${JSON.stringify(s.pos)}`).not.toBeNull();
      expect(w.physics.canStand(s.pos), `room at spawn ${JSON.stringify(s.pos)}`).toBe(true);
    }
    const bots = new BotManager(w, "hard", 5);
    const nav = bots.nav;
    expect(nav.nodes.length).toBeGreaterThan(500);
    const a = nav.nearest({ x: -44, y: 0, z: 0 });
    const b = nav.nearest({ x: 44, y: 0, z: 0 });
    expect(nav.path(a, b).length).toBeGreaterThan(10);
    // North lane, south route and the warehouse passages are all reachable.
    for (const p of [{ x: -26, y: 0, z: 27 }, { x: -20, y: 0, z: -27 }, { x: -23.5, y: 0, z: 16.5 }, { x: -27.5, y: 0, z: -16.5 }]) {
      expect(nav.path(a, nav.nearest(p)).length, `path to ${JSON.stringify(p)}`).toBeGreaterThan(2);
    }
    for (let i = 0; i < 6; i++) bots.addBot(PLAYER_COLORS[i + 1]);
    let kills = 0;
    for (let t = 0; t < TICK_RATE * 90; t++) {
      const ev = w.step(bots.think());
      bots.observe(ev);
      kills += ev.filter((e) => e.type === "kill").length;
    }
    for (const p of w.players.values()) {
      expect(Math.abs(p.pos.x)).toBeLessThan(DEPOT.halfSize + 1);
      expect(p.pos.y).toBeGreaterThan(-1);
    }
    expect(kills).toBeGreaterThan(2);
  });

  it("a bot match produces kills and keeps everyone in bounds", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, timeLimit: 0, killLimit: 999, botDifficulty: "hard" }, 7);
    const bots = new BotManager(w, "hard", 99);
    for (let i = 0; i < 6; i++) bots.addBot(PLAYER_COLORS[i + 1]);
    let kills = 0;
    let shots = 0;
    for (let t = 0; t < TICK_RATE * 90; t++) {
      const ev = w.step(bots.think());
      bots.observe(ev);
      for (const e of ev) {
        if (e.type === "kill") kills++;
        if (e.type === "shot") shots++;
      }
    }
    for (const p of w.players.values()) {
      expect(Number.isFinite(p.pos.x + p.pos.y + p.pos.z)).toBe(true);
      expect(p.pos.y).toBeGreaterThan(-1);
      expect(Math.abs(p.pos.x)).toBeLessThan(41);
      expect(Math.abs(p.pos.z)).toBeLessThan(41);
    }
    expect(shots).toBeGreaterThan(20);
    expect(kills).toBeGreaterThan(2);
  });
});

describe("team deathmatch", () => {
  it("balances teams, blocks friendly fire and ends on the team kill total", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "tdm", timeLimit: 0, killLimit: 2 }, 5);
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => addHuman(w, id));
    // Joined alternately: a, c red; b, d blue.
    expect([a, b, c, d].map((p) => w.teamOf(p))).toEqual([0, 1, 0, 1]);
    for (const p of [a, b, c, d]) p.protectedFor = 0;
    w.applyDamage(a, c, 500, false);
    expect(c.alive).toBe(true); // same team: no damage
    w.applyDamage(a, b, 500, false);
    expect(b.alive).toBe(false);
    expect(w.teamKills).toEqual([1, 0]);
    expect(w.phase).toBe("live");
    w.applyDamage(c, d, 500, false);
    expect(w.teamKills).toEqual([2, 0]);
    expect(w.phase).toBe("ended");
    const snap = w.snapshot();
    expect(snap.mode).toBe("tdm");
    expect(snap.teamScores).toEqual([2, 0]);
    expect(w.teamOf(w.players.get(snap.winnerId!)!)).toBe(0);
  });

  it("free-for-all keeps every colour and allows all damage", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 99 }, 5);
    const a = addHuman(w, "a");
    const b = addHuman(w, "b");
    a.protectedFor = b.protectedFor = 0;
    expect(a.color).toBe(PLAYER_COLORS[0]);
    w.applyDamage(a, b, 500, false);
    expect(b.alive).toBe(false);
  });
});

describe("pre-match lobby (phase waiting)", () => {
  const lobbyWorld = () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "tdm", timeLimit: 60, killLimit: 5 }, 9);
    w.enterWaiting();
    return w;
  };
  /** KILN: red holds the west half (x < -2), blue the east (x > 2). */
  const onHomeSide = (w: GameWorld, p: SimPlayer) => (w.teamOf(p) === 0 ? p.pos.x < -2 : p.pos.x > 2);

  it("nobody can fire or take damage, the clock is frozen, players spawn on their side", () => {
    const w = lobbyWorld();
    const a = addHuman(w, "a");
    const b = addHuman(w, "b");
    expect(w.phase).toBe("waiting");
    expect([w.teamOf(a), w.teamOf(b)]).toEqual([0, 1]);
    expect(onHomeSide(w, a) && onHomeSide(w, b)).toBe(true);
    place(a, -2, 0.1, 0, 0);
    place(b, -2, 0.1, -6, 0);
    const ev = run(w, 90, () => ({ a: { buttons: Btn.Fire }, b: { buttons: Btn.Fire, moveZ: 1 } }));
    expect(ev.some((e) => e.type === "shot" || e.type === "damage" || e.type === "dryfire")).toBe(false);
    expect(a.weapons[0].ammo).toBe(WEAPONS.vanta.magSize);
    expect(a.shotsFired).toBe(0);
    expect(w.timeLeft).toBe(60);
    b.protectedFor = 0;
    w.applyDamage(a, b, 500, false);
    expect(b.alive).toBe(true);
    expect(b.health).toBe(PLAYER.maxHealth);
    expect(w.phase).toBe("waiting");
  });

  it("falling off the map respawns without counting a death", () => {
    const w = lobbyWorld();
    const a = addHuman(w, "a");
    place(a, 0, -30, 0);
    run(w, 2, () => ({}));
    expect(a.alive).toBe(false);
    expect(a.deaths).toBe(0);
    run(w, Math.ceil(PLAYER.respawnTime * TICK_RATE) + 2, () => ({}));
    expect(a.alive).toBe(true);
    expect(onHomeSide(w, a)).toBe(true);
  });

  it("setTeam recolours and moves the player to the new side (team modes only)", () => {
    const w = lobbyWorld();
    const a = addHuman(w, "a");
    expect(w.teamOf(a)).toBe(0);
    expect(w.setTeam("a", 1)).toBe(true);
    expect(a.color).toBe(TEAM_COLORS[1]);
    expect(w.teamOf(a)).toBe(1);
    expect(onHomeSide(w, a)).toBe(true);
    expect(w.setTeam("a", 1)).toBe(false); // already there
    expect(w.setTeam("a", 2)).toBe(false);
    expect(w.setTeam("nobody", 0)).toBe(false);
    const f = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 99 }, 9);
    f.enterWaiting();
    addHuman(f, "x");
    expect(f.setTeam("x", 0)).toBe(false);
    expect(f.players.get("x")!.color).toBe(PLAYER_COLORS[0]);
  });

  it("setMode re-deals colours: tdm → ffa identity colours, ffa → tdm balanced teams", () => {
    const w = lobbyWorld();
    const ps = ["a", "b", "c"].map((id) => addHuman(w, id));
    w.setTeam("b", 0); // a, b, red; c blue
    w.setMode("ffa", [PLAYER_COLORS[1], PLAYER_COLORS[2], PLAYER_COLORS[3]]);
    expect(ps.map((p) => p.color)).toEqual([PLAYER_COLORS[1], PLAYER_COLORS[2], PLAYER_COLORS[3]]);
    expect(ps.every((p) => w.teamOf(p) === -1)).toBe(true);
    w.setMode("tdm", PLAYER_COLORS);
    expect(ps.map((p) => w.teamOf(p))).toEqual([0, 1, 0]);
    expect(ps.every((p) => onHomeSide(w, p))).toBe(true);
  });

  it("startMatch resets scores, respawns everyone on their side and goes live; enterWaiting keeps teams", () => {
    const w = lobbyWorld();
    const [a, b, c] = ["a", "b", "c"].map((id) => addHuman(w, id));
    w.setTeam("c", 1); // a red; b, c blue
    a.kills = 4;
    a.score = 400;
    b.deaths = 3;
    w.teamKills = [4, 0];
    run(w, 1, () => ({})); // drain lobby events
    w.startMatch();
    expect(w.phase).toBe("live");
    expect(w.teamKills).toEqual([0, 0]);
    expect([a.kills, a.score, b.deaths]).toEqual([0, 0, 0]);
    expect([a, b, c].every((p) => p.alive && onHomeSide(w, p))).toBe(true);
    const ev = run(w, 30, () => ({}));
    expect(ev.some((e) => e.type === "match" && e.phase === "live")).toBe(true);
    expect(w.timeLeft).toBeLessThan(60);
    // Live: damage works again.
    b.protectedFor = 0;
    w.applyDamage(a, b, 500, false);
    expect(b.alive).toBe(false);
    expect(w.teamKills).toEqual([1, 0]);
    // Back to the lobby: same teams, last scores still visible, clock reset and frozen.
    w.enterWaiting();
    expect(w.phase).toBe("waiting");
    expect([a, b, c].map((p) => w.teamOf(p))).toEqual([0, 1, 1]);
    expect(a.kills).toBe(1);
    expect(b.alive).toBe(true);
    run(w, 30, () => ({}));
    expect(w.timeLeft).toBe(60);
  });

  it("offline worlds still start live", () => {
    expect(newWorld().phase).toBe("live");
  });
});

describe("pending players (joined a live match, picking a team)", () => {
  const tdmWorld = () => new GameWorld({ ...DEFAULT_MATCH, mode: "tdm", timeLimit: 0, killLimit: 99 }, 13);
  const addPending = (w: GameWorld, id: string) =>
    w.addPlayer({ id, name: id, isBot: false, loadout: { primary: "vanta", secondary: "sting" }, color: PLAYER_COLORS[2], pending: true });
  /** KILN: red holds the west half (x < -2), blue the east (x > 2). */
  const onHomeSide = (w: GameWorld, p: SimPlayer) => (w.teamOf(p) === 0 ? p.pos.x < -2 : p.pos.x > 2);

  it("are listed but never spawn, respawn or count for a team", () => {
    const w = tdmWorld();
    const a = addHuman(w, "a");
    const b = addHuman(w, "b");
    const p = addPending(w, "p");
    expect([w.teamOf(a), w.teamOf(b)]).toEqual([0, 1]);
    expect(p.pending && !p.alive).toBe(true);
    expect(p.color).toBe(PENDING_COLOR);
    expect(w.teamOf(p)).toBe(-1);
    expect(w.activeCount()).toBe(2);
    // A pending player is not counted when the next joiner picks the smaller team.
    const c = addHuman(w, "c");
    expect(w.teamOf(c)).toBe(0);
    const ev = run(w, Math.ceil(PLAYER.respawnTime * TICK_RATE) * 2, (i) => ({ p: { seq: i + 1, buttons: Btn.Fire, moveZ: -1 } }));
    expect(ev.some((e) => (e.type === "spawn" && e.player === "p") || (e.type === "shot" && e.shooter === "p"))).toBe(false);
    expect(p.alive).toBe(false);
    expect(p.lastInputSeq).toBeGreaterThan(0); // commands are still acknowledged
    const snap = w.snapshot().players.find((s) => s.id === "p")!;
    expect(snap.pending).toBe(true);
    expect(snap.name).toBe("p");
    expect(snap.alive).toBe(false);
    expect(snap.respawnIn).toBe(0);
    expect(w.snapshot().players.find((s) => s.id === "a")!.pending).toBe(false);
  });

  it("can't be hit or damaged and never lead the match", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 99 }, 13);
    const a = addHuman(w, "a");
    const p = addPending(w, "p");
    expect(p.color).toBe(PLAYER_COLORS[2]); // free-for-all keeps the identity colour
    place(a, -20, 0.05, 24, 0);
    run(w, 10, () => ({}));
    // Even standing right in the line of fire (it is parked below the map otherwise).
    p.pos = { x: -20, y: 0.05, z: 14 };
    a.protectedFor = 0;
    a.drawTimer = 0;
    const pitch = Math.atan2(1.0 - PLAYER.standEye, 10);
    const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire, pitch, yaw: 0 } }));
    expect(ev.some((e) => e.type === "shot")).toBe(true);
    expect(ev.some((e) => e.type === "damage")).toBe(false);
    w.applyDamage(a, p, 500, false);
    expect(p.health).toBe(PLAYER.maxHealth);
    expect(p.deaths).toBe(0);
    p.kills = 50; // even with a (stale) score, a pending player is never the winner
    expect(w.leader()?.id).toBe("a");
  });

  it("deploy spawns on the chosen side with spawn protection", () => {
    const w = tdmWorld();
    addHuman(w, "a");
    addHuman(w, "b");
    const p = addPending(w, "p");
    run(w, 5, () => ({}));
    const ev: GameEvent[] = [];
    expect(w.deploy("p", 1)).toBe(true);
    ev.push(...run(w, 1, () => ({})));
    expect(ev.some((e) => e.type === "spawn" && e.player === "p")).toBe(true);
    expect(p.pending).toBe(false);
    expect(p.alive).toBe(true);
    expect(p.color).toBe(TEAM_COLORS[1]);
    expect(onHomeSide(w, p)).toBe(true);
    expect(p.protectedFor).toBeGreaterThan(PLAYER.spawnProtection - 0.1);
    expect(w.activeCount()).toBe(3);
    expect(w.deploy("p", 0)).toBe(false); // only once
    expect(w.deploy("nobody", 0)).toBe(false);
    expect(p.color).toBe(TEAM_COLORS[1]);
    // Now a regular player: damage works after the protection runs out.
    p.protectedFor = 0;
    w.applyDamage(w.players.get("a")!, p, 500, false);
    expect(p.alive).toBe(false);
    expect(w.teamKills).toEqual([1, 0]);
  });

  it("an invalid or missing team goes to the smaller team", () => {
    const w = tdmWorld();
    ["a", "b", "c"].forEach((id) => addHuman(w, id)); // red, blue, red
    const q = addPending(w, "q");
    const r = addPending(w, "r");
    expect(w.deploy("q", 7)).toBe(true);
    expect(w.teamOf(q)).toBe(1); // blue had fewer
    expect(onHomeSide(w, q)).toBe(true);
    expect(w.deploy("r")).toBe(true);
    expect(w.teamOf(r)).toBe(0); // 2 v 2 → red (ties go red)
    const f = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 99 }, 13);
    const x = addPending(f, "x");
    expect(f.deploy("x", 1)).toBe(true);
    expect(x.color).toBe(PLAYER_COLORS[2]);
    expect(x.alive).toBe(true);
  });

  it("stay pending through a restart; the pre-match lobby takes them onto a team", () => {
    const w = tdmWorld();
    const a = addHuman(w, "a");
    const p = addPending(w, "p");
    const q = addPending(w, "q");
    w.restartMatch();
    expect(p.pending && !p.alive && a.alive).toBe(true);
    expect(w.setTeam("p", 1)).toBe(false);
    w.enterWaiting();
    expect(p.pending || q.pending).toBe(false);
    expect(p.alive && q.alive).toBe(true);
    // a red → p blue → q red (dealt one by one onto the smaller team).
    expect([w.teamOf(a), w.teamOf(p), w.teamOf(q)]).toEqual([0, 1, 0]);
    expect([a, p, q].every((s) => onHomeSide(w, s))).toBe(true);
  });

  it("bots ignore pending players and are dealt onto teams without them", () => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "tdm", timeLimit: 0, killLimit: 999, botDifficulty: "hard" }, 21);
    const bots = new BotManager(w, "hard", 3);
    addPending(w, "p");
    addPending(w, "q");
    for (let i = 0; i < 4; i++) bots.addBot(PLAYER_COLORS[i]);
    const n = [0, 0];
    for (const b of w.players.values()) if (b.isBot) n[w.teamOf(b)]++;
    expect(n).toEqual([2, 2]);
    for (let i = 0; i < 600; i++) {
      const inputs = new Map(bots.think());
      bots.observe(w.step(inputs));
    }
    const p = w.players.get("p")!;
    expect(p.pending && !p.alive && p.health === PLAYER.maxHealth).toBe(true);
  });
});

describe("running smoothness", () => {
  it("never snags to a stop on open floor (no wall contact)", () => {
    let spurious = 0;
    for (const mapId of [KILN.id, DEPOT.id]) {
      const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", mapId, timeLimit: 0, killLimit: 999, botCount: 0 }, 3);
      const c = (w as unknown as { physics: { controller: { numComputedCollisions(): number; computedCollision(i: number): { normal1: { y: number } } } } }).physics.controller;
      const p = addHuman(w, "runner");
      for (let run = 0; run < 12; run++) {
        (w as unknown as { spawn(p: SimPlayer): void }).spawn(p);
        const yaw = (run / 12) * Math.PI * 2;
        let prev = 0;
        for (let t = 0; t < 150; t++) {
          w.step(new Map([["runner", { ...emptyInput(), seq: t + 1, moveZ: 1, yaw, pitch: 0, buttons: run % 2 ? Btn.Sprint : 0 }]]) as never);
          const sp = Math.hypot(p.vel.x, p.vel.z);
          if (t > 20 && p.grounded && prev > MOVE.walkSpeed * 0.9 && sp < prev * 0.75) {
            let wall = false;
            for (let i = 0; i < c.numComputedCollisions(); i++) if (Math.abs(c.computedCollision(i).normal1.y) < 0.7) wall = true;
            if (!wall) spurious++;
          }
          prev = sp;
        }
      }
    }
    expect(spurious).toBeLessThanOrEqual(2);
  });
});

describe("weapon lineup", () => {
  it("small guns and big guns: consistent capacities and valid loadouts", () => {
    // Magazine capacity by class: double-barrel 2, sniper 10, combat shotgun 16, pistol 20, SMGs 40, rifle 50.
    expect(WEAPONS.breaker.magSize).toBe(2);
    expect(WEAPONS.lance.magSize).toBe(10);
    expect(WEAPONS.ravager.magSize).toBe(16);
    expect(WEAPONS.sting.magSize).toBe(20);
    expect(WEAPONS.hornet.magSize).toBe(40);
    expect(WEAPONS.mp40.magSize).toBe(40);
    expect(WEAPONS.vanta.magSize).toBe(50);
    // Small guns sit in the sidearm slot and are smaller magazines than the rifle; big guns are primaries.
    for (const id of SECONDARY_WEAPONS) expect(WEAPONS[id].slot).toBe(1);
    for (const id of PRIMARY_WEAPONS) expect(WEAPONS[id].slot).toBe(0);
    expect(SECONDARY_WEAPONS).toEqual(["sting", "hornet", "mp40"]);
    for (const primary of PRIMARY_WEAPONS) for (const secondary of SECONDARY_WEAPONS) expect(isValidLoadout({ primary, secondary })).toBe(true);
    // Wire index = key order: new guns are only ever appended.
    expect(Object.keys(WEAPONS)).toEqual(["vanta", "breaker", "lance", "sting", "ravager", "hornet", "mp40"]);
    // The SMG shoots faster than the pistol and the rifle, but each round is weaker than the rifle's.
    expect(WEAPONS.hornet.fireInterval).toBeLessThan(WEAPONS.vanta.fireInterval);
    expect(WEAPONS.hornet.damage).toBeLessThan(WEAPONS.vanta.damage);
    expect(WEAPONS.hornet.damage).toBeLessThan(WEAPONS.sting.damage);
  });

  it("damage tiers: the SMGs trade rate for punch and every gun kills in a sensible number of body shots", () => {
    const body = (id: WeaponId) => Math.ceil(PLAYER.maxHealth / (WEAPONS[id].damage * WEAPONS[id].pellets));
    // Time to kill (s) with body shots at point blank = (shots - 1) x fire interval.
    const ttk = (id: WeaponId) => (body(id) - 1) * WEAPONS[id].fireInterval;
    expect(body("vanta")).toBe(3);
    expect(body("hornet")).toBe(5);
    expect(body("mp40")).toBe(4);
    expect(body("sting")).toBe(4);
    expect(body("lance")).toBe(1);
    // The MP40 hits harder per round than the Hornet, fires slower, and keeps its damage further out.
    expect(WEAPONS.mp40.damage).toBeGreaterThan(WEAPONS.hornet.damage);
    expect(WEAPONS.mp40.fireInterval).toBeGreaterThan(WEAPONS.hornet.fireInterval);
    expect(WEAPONS.mp40.minDamageScale).toBeGreaterThan(WEAPONS.hornet.minDamageScale);
    // Sidearm tiers: the Hornet kills fastest up close, then the MP40, then the pistol; the rifle beats them all.
    expect(ttk("hornet")).toBeLessThan(ttk("mp40"));
    expect(ttk("mp40")).toBeLessThan(ttk("sting"));
    expect(ttk("vanta")).toBeLessThan(ttk("hornet"));
  });
});

describe("shotguns", () => {
  const T = (s: number) => Math.round(s * TICK_RATE);
  const shots = (ev: GameEvent[]) => ev.filter((e) => e.type === "shot").length;
  /** One shooter on open floor, aiming at the sky (no targets). */
  const range = (weapon: WeaponId) => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 999 }, 42);
    const a = addHuman(w, "a", weapon);
    place(a, -14, 0.05, 24, 0);
    run(w, 40, () => ({}));
    a.drawTimer = 0;
    return { w, a };
  };
  /** Click (one-tick press) every `period` ticks; returns shot ticks until the first reload. */
  const spam = (w: GameWorld, period: number, ticks: number) => {
    const shotTicks: number[] = [];
    let reloadAt = -1;
    for (let t = 0; t < ticks; t++) {
      const ev = run(w, 1, () => ({ a: { buttons: t % period === 0 ? Btn.Fire : 0, yaw: Math.PI, pitch: 0.5 } }));
      if (reloadAt < 0 && ev.some((e) => e.type === "shot")) shotTicks.push(t);
      if (reloadAt < 0 && ev.some((e) => e.type === "reload")) reloadAt = t;
    }
    return { shotTicks, reloadAt };
  };

  it("every weapon fires exactly magSize rounds per magazine, however fast you click", () => {
    for (const id of ["breaker", "ravager", "vanta", "lance"] as WeaponId[]) {
      for (const period of [5, 13, 30]) {
        const { w, a } = range(id);
        const semi = WEAPONS[id].fireModes.indexOf("semi");
        a.weapons[0].mode = semi;
        const ticks = WEAPONS[id].magSize * (T(WEAPONS[id].fireInterval) + period) + 30;
        const { shotTicks, reloadAt } = spam(w, period, ticks);
        expect(shotTicks.length, `${id} clicking every ${period} ticks`).toBe(WEAPONS[id].magSize);
        expect(reloadAt, `${id} auto-reloads when empty`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("small guns in the sidearm slot fire exactly magSize rounds per magazine", () => {
    for (const id of ["sting", "hornet", "mp40"] as WeaponId[]) {
      for (const period of [5, 13, 30]) {
        const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 999 }, 42);
        const a = w.addPlayer({ id: "a", name: "a", isBot: false, loadout: { primary: "vanta", secondary: id }, color: PLAYER_COLORS[0] });
        expect(a.weapons[1].id).toBe(id);
        place(a, -14, 0.05, 24, 0);
        let seq = 0;
        const step = (buttons: number) => w.step(new Map([["a", { ...emptyInput(++seq, Math.PI, 0.5, 0), slot: 1, buttons }]]));
        for (let t = 0; t < 60; t++) step(0);
        a.drawTimer = 0;
        a.weapons[1].mode = WEAPONS[id].fireModes.indexOf("semi");
        let fired = 0;
        let reloaded = false;
        const ticks = WEAPONS[id].magSize * (Math.round(WEAPONS[id].fireInterval * TICK_RATE) + period) + 30;
        for (let t = 0; t < ticks && !reloaded; t++) {
          const ev = step(t % period === 0 ? Btn.Fire : 0);
          fired += shots(ev);
          reloaded = ev.some((e) => e.type === "reload");
        }
        expect(a.slot).toBe(1);
        expect(fired, `${id} clicking every ${period} ticks`).toBe(WEAPONS[id].magSize);
        expect(reloaded, `${id} auto-reloads when empty`).toBe(true);
      }
    }
  });

  it("a pull made during the pump cycle is buffered, not dropped", () => asPumpGun(() => {
    const cycle = T(WEAPONS.breaker.fireInterval);
    // Clicking every 0.25 s used to fire only one click in four (each early click was lost).
    const { w } = range("breaker");
    const { shotTicks } = spam(w, 15, cycle * 6);
    const gaps = shotTicks.slice(1).map((t, i) => t - shotTicks[i]);
    expect(gaps.length).toBeGreaterThanOrEqual(4);
    for (const g of gaps) expect(g).toBeLessThan(cycle + 15);
    // A pull 5 ticks before the cycle ends fires on the first ready tick.
    const { w: w2 } = range("breaker");
    expect(shots(run(w2, 1, () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0.5 } })))).toBe(1);
    run(w2, cycle - 6, () => ({}));
    let firedAt = -1;
    for (let t = 0; t < 20; t++) {
      const ev = run(w2, 1, () => ({ a: { buttons: t === 0 ? Btn.Fire : 0, yaw: Math.PI, pitch: 0.5 } }));
      if (shots(ev) && firedAt < 0) firedAt = t;
    }
    expect(firedAt).toBe(5);
    // A pull far too early (well before the buffer window) is still ignored.
    const { w: w3 } = range("breaker");
    run(w3, 1, () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0.5 } }));
    const early = run(w3, cycle + 10, (t) => ({ a: { buttons: t === 5 ? Btn.Fire : 0, yaw: Math.PI, pitch: 0.5 } }));
    expect(shots(early)).toBe(0);
  }));

  it("a tube-fed gun reloads shell by shell and the trigger interrupts the reload", () => asPumpGun(() => {
    const sr = WEAPONS.breaker.shellReload!;
    expect(sr).toBeDefined();
    const mag = WEAPONS.breaker.magSize;
    const { w, a } = range("breaker");
    const rt = a.weapons[0];
    rt.ammo = 2;
    // Full reload from 2/7: one shell per step, then ready.
    const ev = run(w, 1, () => ({ a: { buttons: Btn.Reload } }));
    expect(ev.find((e) => e.type === "reload")).toMatchObject({ shells: mag - 2 });
    const load = run(w, T(sr.start) + (mag - 2) * T(sr.perShell) + 2, () => ({}));
    expect(load.filter((e) => e.type === "shell").length).toBe(mag - 2);
    expect(rt.ammo).toBe(mag);
    expect(a.reloadTimer).toBe(-1);
    expect(load.some((e) => e.type === "reloadend" && !e.interrupted)).toBe(true);

    // Interrupt: down to 1, reload, let two shells in, then pull the trigger once.
    run(w, T(sr.end) + 2, () => ({}));
    rt.ammo = 1;
    run(w, 1, () => ({ a: { buttons: Btn.Reload } }));
    run(w, T(sr.start) + 2 * T(sr.perShell) + 1, () => ({}));
    expect(rt.ammo).toBe(3);
    expect(a.reloadTimer).toBeGreaterThan(0);
    let shotAt = -1;
    let ended: GameEvent | undefined;
    for (let t = 0; t < T(sr.interrupt) + 10; t++) {
      const e = run(w, 1, () => ({ a: { buttons: t === 0 ? Btn.Fire : 0, yaw: Math.PI, pitch: 0.5 } }));
      ended ??= e.find((x) => x.type === "reloadend");
      if (shots(e) && shotAt < 0) shotAt = t;
    }
    expect(ended).toMatchObject({ interrupted: true });
    // The single pull both stops the reload and fires once the gun is back up.
    expect(shotAt).toBe(T(sr.interrupt));
    expect(rt.ammo).toBe(2);
    expect(a.reloadTimer).toBe(-1);

    // Reload pressed right after a shot, then a pull while the pump is still cycling:
    // the pull is held until the gun is ready, so the reload is not cut for nothing.
    run(w, 60, () => ({}));
    rt.ammo = 4;
    const cycle = T(WEAPONS.breaker.fireInterval);
    expect(shots(run(w, 1, () => ({ a: { buttons: Btn.Fire, yaw: Math.PI, pitch: 0.5 } })))).toBe(1);
    run(w, 1, () => ({ a: { buttons: Btn.Reload } }));
    let pumpShot = -1;
    for (let t = 0; t < cycle; t++) {
      const e = run(w, 1, () => ({ a: { buttons: t === 2 ? Btn.Fire : 0, yaw: Math.PI, pitch: 0.5 } }));
      if (shots(e) && pumpShot < 0) pumpShot = t;
    }
    // Shot on tick S, reload on S+1, loop tick 0 is S+2: the pump finishes on S+cycle.
    expect(pumpShot).toBe(cycle - 2);
    expect(rt.ammo).toBe(2);

    // Pulling the trigger with an empty tube does not cancel the reload.
    run(w, 60, () => ({}));
    rt.ammo = 0;
    run(w, 1, () => ({ a: { buttons: Btn.Reload } }));
    const dry = run(w, 5, (t) => ({ a: { buttons: t % 2 === 0 ? Btn.Fire : 0 } }));
    expect(dry.some((e) => e.type === "reloadend" || e.type === "shot")).toBe(false);
    expect(a.reloadTimer).toBeGreaterThan(0);
  }));

  it("pellets follow a fixed pattern (one slot per pellet, inside the cone)", () => {
    for (const id of ["breaker", "ravager"] as WeaponId[]) {
      const def = WEAPONS[id];
      expect(def.pelletPattern?.length, id).toBe(def.pellets);
      for (const [x, y] of def.pelletPattern!) expect(Math.hypot(x, y)).toBeLessThanOrEqual(1);
    }
  });

  /** Damage of one shot aimed at the chest from distance d, over several pattern rotations. */
  const shotDamage = (weapon: WeaponId, d: number, ads: boolean, samples = 6) => {
    let total = 0,
      max = 0;
    for (let k = 0; k < samples; k++) {
      const w = new GameWorld({ ...DEFAULT_MATCH, mode: "ffa", timeLimit: 0, killLimit: 999 }, 42);
      const a = addHuman(w, "a", weapon);
      const b = addHuman(w, "b");
      // A clear 24 m lane on KILN's west yard.
      place(a, -14, 0.05, 24, 0);
      place(b, -14, 0.05, 24 - d, 0);
      a.shotIndex = k * 7;
      run(w, 40, () => ({ a: { buttons: ads ? Btn.Ads : 0 } }));
      a.protectedFor = b.protectedFor = 0;
      a.drawTimer = 0;
      const pitch = Math.atan2(1.0 - PLAYER.standEye, d);
      const ev = run(w, 1, () => ({ a: { buttons: Btn.Fire | (ads ? Btn.Ads : 0), yaw: 0, pitch } }));
      let s = 0;
      for (const e of ev) if (e.type === "damage") s += e.amount;
      total += s;
      max = Math.max(max, s);
    }
    return { avg: total / samples, max };
  };

  it("damage per shot at 2 m / 8 m / 20 m: strong up close, sharp falloff, no long one-shots", { timeout: 60000 }, () => {
    const hp = PLAYER.maxHealth;
    // Breaker: a shell hurts (most of a player's health up close) but never kills alone, at any range;
    // both barrels kill up close, and at 20 m a shell is a poke.
    const brk2 = shotDamage("breaker", 2, false);
    expect(brk2.max, "breaker 2 m never a one-shot").toBeLessThan(hp);
    expect(brk2.avg, "breaker 2 m takes most of the health").toBeGreaterThanOrEqual(hp * 0.6);
    expect(brk2.avg * 2, "breaker 2 m both barrels").toBeGreaterThanOrEqual(hp);
    for (const ads of [false, true]) {
      expect(shotDamage("breaker", 5, ads).max, `breaker 5 m ads=${ads}`).toBeLessThan(hp);
      expect(shotDamage("breaker", 8, ads).max, `breaker 8 m ads=${ads}`).toBeLessThan(hp);
      expect(shotDamage("breaker", 20, ads).max, `breaker 20 m ads=${ads}`).toBeLessThan(15);
    }
    // Ravager: weaker per shot (never a one-shot, three shots up close) but a faster, bigger magazine.
    const rav2 = shotDamage("ravager", 2, false);
    expect(rav2.max).toBeLessThan(hp);
    expect(rav2.avg * 2).toBeLessThan(hp);
    expect(rav2.avg * 3).toBeGreaterThanOrEqual(hp);
    expect(shotDamage("ravager", 8, false).avg).toBeLessThan(shotDamage("breaker", 8, false).avg);
    expect(shotDamage("ravager", 20, false).max).toBeLessThan(10);
    // The Ravager trades per-shot power for capacity: more rounds, softer each.
    expect(WEAPONS.ravager.magSize).toBeGreaterThan(WEAPONS.breaker.magSize);
    expect(WEAPONS.ravager.damage * WEAPONS.ravager.pellets).toBeLessThan(WEAPONS.breaker.damage * WEAPONS.breaker.pellets);
    // The rifle's damage is flat across all of these ranges.
    expect(shotDamage("vanta", 2, false, 1).avg).toBe(WEAPONS.vanta.damage);
    expect(shotDamage("vanta", 20, false, 1).avg).toBe(WEAPONS.vanta.damage);
  });
});
