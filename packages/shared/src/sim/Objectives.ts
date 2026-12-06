import { MODES, type MatchMode } from "../modes";
import type { MapDef } from "../maps/types";
import type { Vec3 } from "../math";
import type { GameEvent, ObjectiveSnapshot } from "../protocol";
import type { SimPlayer } from "./SimPlayer";

/** What the objective system needs from the match. */
export interface ObjectiveHost {
  readonly players: ReadonlyMap<string, SimPlayer>;
  readonly map: MapDef;
  mode(): MatchMode;
  teamOf(p: SimPlayer): number;
  /** Height of the walkable floor at (x, z), or null. */
  groundAt(x: number, z: number): number | null;
  emit(e: GameEvent): void;
  /** Add to a team's total (or only the player's points when `team` is -1) and let the match check its limit. */
  score(team: number, amount: number, player: SimPlayer | null): void;
}

/** A tag stays this long (s). */
const TAG_LIFE = 25;
const TAG_RADIUS = 1.7;
/** Confirming an enemy's tag / denying a teammate's (team kill confirmed). */
const CONFIRM = 20;
const DENY = 10;
const FLAG_RADIUS = 1.9;
/** A flag lying away from its base goes home after this long (s). */
const FLAG_RETURN = 20;
const POINT_RADIUS = 4.5;
/** Seconds one player alone needs to take a point; more players are faster (up to three). */
const CAPTURE_TIME = 7;
/** Points held by a team earn this much each second. */
const POINT_RATE = 1;

interface Item extends ObjectiveSnapshot {
  born: number;
  /** Tag: the player it came from. Flag: where it belongs. */
  victim: string;
  home: Vec3;
  /** Point: -1 (red) .. 1 (blue). */
  ctl: number;
  /** Flag: seconds lying away from base. */
  away: number;
}

const dist2d = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * Tags (kill confirmed), control points (domination) and flags (capture the flag): created per mode,
 * updated every live tick, scored through the host.
 */
export class Objectives {
  private items: Item[] = [];
  private nextId = 0;
  private held = 0;

  constructor(private readonly host: ObjectiveHost) {}

  clear() {
    this.items = [];
    this.held = 0;
  }

  /** A fresh match: the mode's fixed objectives (points, flags). */
  reset() {
    this.clear();
    const kind = MODES[this.host.mode()].kind;
    const spawns = this.host.map.spawns.map((s) => s.pos);
    if (spawns.length === 0) return;
    // Team homes: the spawn area on each side (red holds the west unless the map says east).
    const redWest = this.host.map.redSide !== "east";
    const side = (red: boolean) => spawns.filter((p) => ((red === redWest) ? p.x < -2 : p.x > 2));
    const centroid = (list: Vec3[]): Vec3 => {
      const n = Math.max(1, list.length);
      return { x: list.reduce((a, p) => a + p.x, 0) / n, y: list.reduce((a, p) => a + p.y, 0) / n, z: list.reduce((a, p) => a + p.z, 0) / n };
    };
    const nearest = (to: Vec3, taken: Vec3[] = []) => {
      let best = spawns[0];
      let bd = Infinity;
      for (const p of spawns) {
        if (taken.includes(p)) continue;
        const d = dist2d(p, to);
        if (d < bd) {
          bd = d;
          best = p;
        }
      }
      return best;
    };
    const red = centroid(side(true));
    const blue = centroid(side(false));
    if (kind === "flags") {
      for (const team of [0, 1]) {
        const home = nearest(team === 0 ? red : blue);
        this.items.push(this.make("flag", home, team, ""));
      }
    } else if (kind === "points") {
      // Three points A, B, C from the red side to the blue side, each on open floor (clear of walls all round).
      const floor = spawns[0].y;
      const open = (x: number, z: number) => {
        const g = this.host.groundAt(x, z);
        return g !== null && Math.abs(g - floor) < 0.35;
      };
      const clear = (x: number, z: number) => {
        if (!open(x, z)) return false;
        for (let k = 0; k < 8; k++) if (!open(x + Math.cos((k * Math.PI) / 4) * 2.6, z + Math.sin((k * Math.PI) / 4) * 2.6)) return false;
        return true;
      };
      const taken: Vec3[] = [];
      ["A", "B", "C"].forEach((label, i) => {
        const t = 0.18 + i * 0.32;
        const want = { x: red.x + (blue.x - red.x) * t, y: floor, z: red.z + (blue.z - red.z) * t };
        let spot: Vec3 | null = null;
        for (let r = 0; r <= 16 && !spot; r += 2) {
          for (let k = 0; k < (r === 0 ? 1 : 12) && !spot; k++) {
            const x = want.x + Math.cos((k * Math.PI) / 6) * r;
            const z = want.z + Math.sin((k * Math.PI) / 6) * r;
            if (clear(x, z) && taken.every((o) => dist2d(o, { x, y: floor, z }) > 9)) spot = { x, y: floor, z };
          }
        }
        spot ??= nearest(want, taken);
        taken.push(spot);
        this.items.push(this.make("point", spot, -1, label));
      });
    }
  }

  private make(kind: Item["kind"], at: Vec3, team: number, label: string): Item {
    return { id: this.nextId++, kind, x: at.x, y: at.y, z: at.z, team, progress: kind === "tag" ? 1 : 0, held: false, carrier: "", label, born: 0, victim: "", home: { x: at.x, y: at.y, z: at.z }, ctl: 0, away: 0 };
  }

  /** A player died: a tag drops (kill confirmed), a carried flag falls. */
  onDeath(victim: SimPlayer, time: number) {
    const mode = this.host.mode();
    const kind = MODES[mode].kind;
    if (kind === "tags") {
      const tag = this.make("tag", victim.pos, MODES[mode].team ? this.host.teamOf(victim) : -1, "");
      tag.born = time;
      tag.victim = victim.id;
      this.items.push(tag);
    } else if (kind === "flags") this.drop(victim);
  }

  private drop(p: SimPlayer) {
    for (const f of this.items) {
      if (f.kind !== "flag" || f.carrier !== p.id) continue;
      f.carrier = "";
      f.x = p.pos.x;
      f.y = p.pos.y;
      f.z = p.pos.z;
      f.held = true;
      f.away = 0;
      this.host.emit({ type: "objective", action: "dropped", player: p.id, team: f.team });
    }
  }

  /** Whoever stands on something it can take, nearest first. */
  private near(at: Vec3, radius: number, filter: (p: SimPlayer) => boolean): SimPlayer | null {
    let best: SimPlayer | null = null;
    let bd = radius;
    for (const p of this.host.players.values()) {
      if (!p.alive || p.pending || !filter(p) || Math.abs(p.pos.y - at.y) > 2.4) continue;
      const d = dist2d(p.pos, at);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  update(dt: number, time: number) {
    const mode = this.host.mode();
    const kind = MODES[mode].kind;
    if (kind === "tags") this.updateTags(time);
    else if (kind === "points") this.updatePoints(dt);
    else if (kind === "flags") this.updateFlags(dt);
  }

  private updateTags(time: number) {
    const mode = this.host.mode();
    const teams = MODES[mode].team;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const t = this.items[i];
      const age = time - t.born;
      if (age > TAG_LIFE) {
        this.items.splice(i, 1);
        continue;
      }
      t.progress = 1 - age / TAG_LIFE;
      const taker = this.near(t, TAG_RADIUS, (p) => p.id !== t.victim);
      if (!taker) continue;
      this.items.splice(i, 1);
      if (!teams) {
        this.host.emit({ type: "objective", action: "confirm", player: taker.id, team: -1 });
        this.host.score(-1, CONFIRM, taker);
      } else {
        const mine = this.host.teamOf(taker);
        const deny = mine === t.team;
        this.host.emit({ type: "objective", action: deny ? "deny" : "confirm", player: taker.id, team: mine });
        this.host.score(mine, deny ? DENY : CONFIRM, taker);
      }
    }
  }

  private updatePoints(dt: number) {
    for (const pt of this.items) {
      if (pt.kind !== "point") continue;
      const here = [0, 0];
      for (const p of this.host.players.values()) {
        if (!p.alive || p.pending || Math.abs(p.pos.y - pt.y) > 3 || dist2d(p.pos, pt) > POINT_RADIUS) continue;
        const team = this.host.teamOf(p);
        if (team === 0 || team === 1) here[team]++;
      }
      const wasHeld = pt.held;
      // Only one side on the point moves it toward that side; both on it holds it still.
      if ((here[0] > 0) !== (here[1] > 0)) {
        const team = here[0] > 0 ? 0 : 1;
        const power = Math.min(3, here[team]);
        pt.ctl += (team === 0 ? -1 : 1) * (dt / CAPTURE_TIME) * (0.6 + 0.4 * power);
        pt.ctl = Math.max(-1, Math.min(1, pt.ctl));
      }
      pt.progress = Math.abs(pt.ctl);
      pt.team = pt.ctl === 0 ? -1 : pt.ctl < 0 ? 0 : 1;
      pt.held = pt.progress >= 1;
      if (pt.held && !wasHeld) {
        const taker = [...this.host.players.values()].find((p) => p.alive && !p.pending && this.host.teamOf(p) === pt.team && dist2d(p.pos, pt) <= POINT_RADIUS);
        this.host.emit({ type: "objective", action: "capture", player: taker?.id ?? "", team: pt.team });
      }
    }
    // Held points pay their team every second.
    this.held += dt;
    while (this.held >= 1) {
      this.held -= 1;
      for (const pt of this.items) if (pt.kind === "point" && pt.held) this.host.score(pt.team, POINT_RATE, null);
    }
  }

  private updateFlags(dt: number) {
    const flags = this.items.filter((i) => i.kind === "flag");
    for (const f of flags) {
      const carrier = f.carrier ? this.host.players.get(f.carrier) : undefined;
      if (f.carrier && (!carrier || !carrier.alive)) {
        // The carrier left: it falls where it was last seen.
        f.carrier = "";
        f.held = true;
        f.away = 0;
        this.host.emit({ type: "objective", action: "dropped", player: carrier?.id ?? "", team: f.team });
      }
      if (carrier && carrier.alive && f.carrier) {
        f.x = carrier.pos.x;
        f.y = carrier.pos.y;
        f.z = carrier.pos.z;
        continue;
      }
      // Lying away from its base: it goes home by itself after a while.
      if (f.held) {
        f.away += dt;
        if (f.away >= FLAG_RETURN) this.sendHome(f, "");
      }
      const atBase = !f.held;
      const toucher = this.near(f, FLAG_RADIUS, () => true);
      if (!toucher) continue;
      const team = this.host.teamOf(toucher);
      if (team !== f.team) {
        // An enemy lifts it.
        f.carrier = toucher.id;
        f.held = true;
        f.away = 0;
        this.host.emit({ type: "objective", action: "taken", player: toucher.id, team });
      } else if (!atBase) {
        // A teammate touches their own fallen flag: it goes home.
        this.sendHome(f, toucher.id);
      }
    }
    // Capture: carrying the enemy flag onto your own flag while it is at home.
    for (const own of flags) {
      if (own.held) continue;
      const taker = this.near(own, FLAG_RADIUS, (p) => this.host.teamOf(p) === own.team);
      if (!taker) continue;
      const enemy = flags.find((f) => f.team !== own.team && f.carrier === taker.id);
      if (!enemy) continue;
      this.sendHome(enemy, taker.id, false);
      this.host.emit({ type: "objective", action: "captured", player: taker.id, team: own.team });
      this.host.score(own.team, 1, taker);
    }
  }

  private sendHome(f: Item, by: string, announce = true) {
    f.carrier = "";
    f.held = false;
    f.away = 0;
    f.x = f.home.x;
    f.y = f.home.y;
    f.z = f.home.z;
    if (announce) this.host.emit({ type: "objective", action: "returned", player: by, team: f.team });
  }

  /** Where a bot of `p` could usefully go: the nearest tag, an unheld point, or the flag job. */
  goalFor(p: SimPlayer): Vec3 | null {
    const mode = this.host.mode();
    const kind = MODES[mode].kind;
    const team = this.host.teamOf(p);
    let best: Vec3 | null = null;
    let bd = Infinity;
    const consider = (at: Vec3) => {
      const d = dist2d(p.pos, at);
      if (d < bd) {
        bd = d;
        best = at;
      }
    };
    if (kind === "tags") {
      for (const t of this.items) if (t.kind === "tag" && t.victim !== p.id) consider(t);
    } else if (kind === "points") {
      for (const t of this.items) if (t.kind === "point" && !(t.held && t.team === team)) consider(t);
    } else if (kind === "flags") {
      const mine = this.items.find((f) => f.kind === "flag" && f.team === team);
      const theirs = this.items.find((f) => f.kind === "flag" && f.team !== team);
      if (theirs && theirs.carrier === p.id && mine) consider(mine.home);
      else if (mine && mine.held && !mine.carrier) consider(mine);
      else if (theirs && !theirs.carrier) consider(theirs);
      else if (theirs && theirs.carrier && mine) consider(mine.home);
    }
    return best;
  }

  snapshot(): ObjectiveSnapshot[] {
    return this.items.map((i) => ({ id: i.id, kind: i.kind, x: i.x, y: i.y, z: i.z, team: i.team, progress: i.progress, held: i.held, carrier: i.carrier, label: i.label }));
  }
}
