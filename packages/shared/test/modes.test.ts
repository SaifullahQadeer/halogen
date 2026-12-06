import { beforeAll, describe, expect, it } from "vitest";
import { BotManager, botsToFill, DEFAULT_MATCH, emptyInput, GameWorld, initPhysics, isTeamMode, MODES, MODE_LIST, PLAYER_COLORS, TEAM_COLORS, TICK_RATE, WAREHOUSE, ARENA, type GameEvent, type MatchMode, type SimPlayer } from "../src";

beforeAll(async () => {
  await initPhysics();
});

const world = (mode: MatchMode, mapId = "arena", killLimit = 25) => {
  const w = new GameWorld({ ...DEFAULT_MATCH, mode, mapId, timeLimit: 0, killLimit }, 5);
  w.startMatch();
  return w;
};

const add = (w: GameWorld, id: string, team: 0 | 1 | -1) =>
  w.addPlayer({ id, name: id, isBot: false, loadout: { weapon: "vanta" }, color: team === 0 || team === 1 ? TEAM_COLORS[team] : PLAYER_COLORS[id.length % PLAYER_COLORS.length] });

const put = (p: SimPlayer, x: number, y: number, z: number) => {
  p.pos = { x, y, z };
  p.vel = { x: 0, y: 0, z: 0 };
  p.protectedFor = 0;
};

const run = (w: GameWorld, seconds: number) => {
  const events: GameEvent[] = [];
  for (let i = 0; i < Math.round(seconds * TICK_RATE); i++) {
    const m = new Map<string, ReturnType<typeof emptyInput>>();
    for (const p of w.players.values()) m.set(p.id, emptyInput(i + 1, p.yaw, p.pitch));
    events.push(...w.step(m));
  }
  return events;
};

/** `victim` dies at its feet, killed by `killer`. */
const slay = (w: GameWorld, victim: SimPlayer, killer: SimPlayer) => {
  victim.protectedFor = 0;
  victim.health = 1;
  killer.protectedFor = 0;
  w.applyDamage(killer, victim, 50, false);
};

describe("mode list", () => {
  it("knows every mode: team flag, size and limit", () => {
    expect(MODE_LIST.map((m) => m.id)).toEqual(["ffa", "tdm", "2v2", "kc", "tkc", "dom", "ctf"]);
    expect(isTeamMode("ffa")).toBe(false);
    expect(isTeamMode("kc")).toBe(false);
    for (const id of ["tdm", "2v2", "tkc", "dom", "ctf"] as const) expect(isTeamMode(id)).toBe(true);
    expect(MODES["2v2"].size).toBe(4);
    expect(botsToFill("2v2", 1)).toBe(3);
    expect(botsToFill("dom", 1)).toBe(7);
    expect(MODES.ctf.limit(25)).toBe(3);
    expect(MODES.kc.limit(25)).toBe(500);
  });

  it("2v2 is a team match where kills win", () => {
    const w = world("2v2", "arena", 3);
    const a = add(w, "a", 0);
    const b = add(w, "b", 1);
    for (let i = 0; i < 3; i++) {
      put(a, -20, 0, 0);
      put(b, 20, 0, 0);
      slay(w, b, a);
      b.respawnTimer = 0;
      run(w, 0.1);
    }
    expect(w.teamKills[0]).toBe(3);
    expect(w.phase).toBe("ended");
  });
});

describe("kill confirmed (team)", () => {
  it("drops a tag where a player dies; an enemy collecting it confirms (20), a teammate denies (10)", () => {
    const w = world("tkc");
    const a = add(w, "a", 0);
    const a2 = add(w, "a2", 0);
    const b = add(w, "b", 1);
    put(a, -20, 0, 0);
    put(a2, -30, 0, 10);
    put(b, 20, 0, 0);
    slay(w, b, a);
    run(w, 0.1);
    let tags = w.snapshot().objectives.filter((o) => o.kind === "tag");
    expect(tags.length).toBe(1);
    expect(tags[0].team).toBe(1);
    // The killer walks onto the blue player's tag: confirmed.
    put(a, tags[0].x, 0, tags[0].z);
    const ev = run(w, 0.2);
    expect(ev.some((e) => e.type === "objective" && e.action === "confirm" && e.player === "a")).toBe(true);
    expect(w.teamKills[0]).toBe(20);
    expect(a.points).toBe(20);
    expect(w.snapshot().objectives.filter((o) => o.kind === "tag").length).toBe(0);
    // A red player dies; a red teammate takes the tag: denied (10).
    put(a2, -30, 0, 10);
    slay(w, a2, b);
    run(w, 0.1);
    tags = w.snapshot().objectives.filter((o) => o.kind === "tag");
    expect(tags[0].team).toBe(0);
    put(a, tags[0].x, 0, tags[0].z);
    run(w, 0.2);
    expect(w.teamKills[0]).toBe(30);
  });

  it("a tag expires, and the confirm limit ends the match", () => {
    const w = world("tkc", "arena", 1); // 20 points
    const a = add(w, "a", 0);
    const b = add(w, "b", 1);
    put(a, -20, 0, 0);
    put(b, 20, 0, 0);
    slay(w, b, a);
    run(w, 26);
    expect(w.snapshot().objectives.length).toBe(0);
    expect(w.phase).toBe("live");
    b.respawnTimer = 0;
    put(b, 20, 0, 0);
    run(w, 0.1);
    put(a, -20, 0, 0);
    slay(w, b, a);
    run(w, 0.1);
    const tag = w.snapshot().objectives[0];
    put(a, tag.x, 0, tag.z);
    run(w, 0.2);
    expect(w.teamKills[0]).toBe(20);
    expect(w.phase).toBe("ended");
  });
});

describe("kill confirmed (free for all)", () => {
  it("anyone but the victim can claim the tag for 20 points; kills alone don't end the match", () => {
    const w = world("kc", "arena", 999);
    const a = add(w, "a", -1);
    const b = add(w, "b", -1);
    const c = add(w, "c", -1);
    put(a, -20, 0, 0);
    put(b, 20, 0, 0);
    put(c, 0, 0, 20);
    slay(w, b, a);
    run(w, 0.1);
    const tag = w.snapshot().objectives[0];
    expect(tag.team).toBe(-1);
    put(c, tag.x, 0, tag.z);
    run(w, 0.2);
    expect(c.points).toBe(20);
    expect(a.points).toBe(0);
    expect(a.kills).toBe(1);
  });
});

describe("domination", () => {
  it("has three points on open floor; standing on one takes it, both teams on it freezes it, held points pay", () => {
    const w = world("dom", "arena", 25);
    const a = add(w, "a", 0);
    const b = add(w, "b", 1);
    const points = w.snapshot().objectives.filter((o) => o.kind === "point");
    expect(points.map((p) => p.label)).toEqual(["A", "B", "C"]);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(Math.hypot(points[i].x - points[j].x, points[i].z - points[j].z)).toBeGreaterThan(8);
    put(b, 30, 0, 30);
    put(a, points[0].x, 0, points[0].z);
    run(w, 3);
    const mid = w.snapshot().objectives[0];
    expect(mid.team).toBe(0);
    expect(mid.progress).toBeGreaterThan(0.2);
    expect(mid.held).toBe(false);
    // Contested: the enemy steps on it too, nothing moves.
    put(b, points[0].x + 1, 0, points[0].z);
    const before = w.snapshot().objectives[0].progress;
    run(w, 2);
    expect(w.snapshot().objectives[0].progress).toBeCloseTo(before, 3);
    // The enemy leaves: it is taken and starts paying.
    put(b, 30, 0, 30);
    run(w, 8);
    const held = w.snapshot().objectives[0];
    expect(held.held).toBe(true);
    const score = w.teamKills[0];
    run(w, 5);
    expect(w.teamKills[0] - score).toBeGreaterThanOrEqual(4);
    expect(w.teamKills[1]).toBe(0);
  });

  it("the team over the point limit wins", () => {
    const w = world("dom", "arena", 1); // 8 points
    const a = add(w, "a", 0);
    add(w, "b", 1);
    const p0 = w.snapshot().objectives[0];
    put(a, p0.x, 0, p0.z);
    run(w, 20);
    expect(w.phase).toBe("ended");
    expect(w.teamKills[0]).toBeGreaterThanOrEqual(8);
  });
});

describe("capture the flag", () => {
  const flags = (w: GameWorld) => w.snapshot().objectives.filter((o) => o.kind === "flag");

  it("a flag per team at its base; carrying the enemy flag home scores; a death drops it and a teammate returns it", () => {
    const w = world("ctf", "arena", 25);
    const a = add(w, "a", 0); // red, west
    const a2 = add(w, "a2", 0);
    const b = add(w, "b", 1);
    const [red, blue] = flags(w).sort((x, y) => x.team - y.team);
    expect(red.team).toBe(0);
    expect(blue.team).toBe(1);
    // Opposite ends of the map (which colour holds which end depends on the map).
    expect(Math.sign(red.x)).not.toBe(Math.sign(blue.x));
    put(b, 0, 0, 30);
    put(a2, 0, 0, -30);
    // Red takes the blue flag.
    put(a, blue.x, 0, blue.z);
    let ev = run(w, 0.2);
    expect(ev.some((e) => e.type === "objective" && e.action === "taken" && e.player === "a")).toBe(true);
    expect(flags(w).find((f) => f.team === 1)!.carrier).toBe("a");
    // The carrier is killed: the flag drops where they fell.
    put(a, 0, 0, 0);
    run(w, 0.1);
    slay(w, a, b);
    ev = run(w, 0.1);
    expect(ev.some((e) => e.type === "objective" && e.action === "dropped")).toBe(true);
    const dropped = flags(w).find((f) => f.team === 1)!;
    expect(dropped.carrier).toBe("");
    expect(dropped.held).toBe(true);
    // A blue player touches their own fallen flag: it goes home.
    put(b, dropped.x, 0, dropped.z);
    ev = run(w, 0.2);
    expect(ev.some((e) => e.type === "objective" && e.action === "returned")).toBe(true);
    expect(flags(w).find((f) => f.team === 1)!.held).toBe(false);
    // Red takes it again and carries it onto their own flag.
    a.respawnTimer = 0;
    run(w, 0.1);
    put(b, 0, 0, 30);
    put(a2, blue.x, 0, blue.z);
    run(w, 0.2);
    expect(flags(w).find((f) => f.team === 1)!.carrier).toBe("a2");
    put(a2, red.x, 0, red.z);
    ev = run(w, 0.2);
    expect(ev.some((e) => e.type === "objective" && e.action === "captured" && e.player === "a2")).toBe(true);
    expect(w.teamKills[0]).toBe(1);
    expect(flags(w).find((f) => f.team === 1)!.carrier).toBe("");
  });

  it("the third capture ends the match", () => {
    const w = world("ctf", "warehouse", 25);
    const a = add(w, "a", 0);
    add(w, "b", 1);
    const [red, blue] = flags(w).sort((x, y) => x.team - y.team);
    for (let i = 0; i < 3; i++) {
      put(a, blue.x, 0, blue.z);
      run(w, 0.1);
      put(a, red.x, 0, red.z);
      run(w, 0.1);
    }
    expect(w.teamKills[0]).toBe(3);
    expect(w.phase).toBe("ended");
    void ARENA;
    void WAREHOUSE;
  });
});

describe("bots in objective modes", () => {
  const play = (mode: MatchMode, seconds: number) => {
    const w = new GameWorld({ ...DEFAULT_MATCH, mode, mapId: "warehouse", timeLimit: 0, killLimit: 999 }, 11);
    const bots = new BotManager(w, "hard", 3);
    for (let i = 0; i < 8; i++) bots.addBot(PLAYER_COLORS[i % PLAYER_COLORS.length]);
    w.startMatch();
    let confirms = 0;
    for (let i = 0; i < seconds * TICK_RATE; i++) {
      const ev = w.step(bots.think());
      bots.observe(ev);
      for (const e of ev) if (e.type === "objective" && (e.action === "confirm" || e.action === "deny" || e.action === "capture" || e.action === "captured")) confirms++;
    }
    return { w, confirms };
  };

  it("go for tags and points", { timeout: 120000 }, () => {
    expect(play("tkc", 90).confirms).toBeGreaterThan(0);
    const dom = play("dom", 90);
    expect(dom.w.teamKills[0] + dom.w.teamKills[1]).toBeGreaterThan(0);
  });

  it("play capture the flag without trouble", { timeout: 120000 }, () => {
    const { w } = play("ctf", 90);
    expect(w.players.size).toBe(8);
  });
});
