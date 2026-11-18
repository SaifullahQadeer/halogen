import type { MapDef, PlayerSnapshot } from "@halogen/shared";
import { h } from "./dom";

/** Pixels per metre of the pre-rendered plan (drawn once per map). */
const PPM = 4;
/** Metres from the centre to the radar's edge. */
const RANGE = 34;
/** How long an enemy stays on the radar after firing (s). */
const SPOT_TIME = 2.6;

export interface RadarPlayer {
  p: PlayerSnapshot;
  x: number;
  z: number;
  yaw: number;
}

interface Marker {
  el: HTMLElement;
  kind: "" | "friend" | "enemy";
  color: number;
}

const css = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

/**
 * Circular radar (top-left). The map's collision footprint is drawn once into a
 * canvas; each frame only CSS transforms move it and a few pooled marker divs,
 * so the compositor does the work and nothing is repainted (like Nameplates).
 * Teammates always show (pinned to the rim when out of range); enemies appear
 * for a moment after they fire, like a sound ping.
 */
export class Minimap {
  readonly el: HTMLElement;
  private readonly world: HTMLElement;
  private readonly markers: HTMLElement;
  private readonly self: HTMLElement;
  private readonly north: HTMLElement;
  private plan: HTMLCanvasElement | null = null;
  private planHalf = 0;
  private readonly pool: Marker[] = [];
  private readonly spotted = new Map<string, number>();
  private clock = 0;
  private size = 0;

  constructor() {
    this.world = h("div", { class: "mm-world" });
    this.markers = h("div", { class: "mm-markers" });
    this.self = h("div", { class: "mm-self" }, h("i", { class: "mm-cone" }), h("i", { class: "mm-me" }));
    this.north = h("div", { class: "mm-north" }, "N");
    this.el = h("div", { class: "minimap" }, h("div", { class: "mm-clip" }, this.world, this.markers, this.self), h("div", { class: "mm-ring" }), this.north);
  }

  /** Pre-render the plan of `map` (call when the map changes). */
  setMap(map: MapDef) {
    const half = map.halfSize + 4;
    const px = Math.ceil(half * 2 * PPM);
    const c = document.createElement("canvas");
    c.width = px;
    c.height = px;
    c.className = "mm-plan";
    const g = c.getContext("2d")!;
    const X = (x: number) => (x + half) * PPM;
    const H = map.halfSize;
    // Ground and a faint 10 m grid.
    g.fillStyle = "rgb(26, 32, 40)";
    g.fillRect(X(-H), X(-H), H * 2 * PPM, H * 2 * PPM);
    g.strokeStyle = "rgba(255,255,255,0.05)";
    g.lineWidth = 1;
    for (let v = -Math.floor(H / 10) * 10; v <= H; v += 10) {
      g.beginPath();
      g.moveTo(X(v), X(-H));
      g.lineTo(X(v), X(H));
      g.moveTo(X(-H), X(v));
      g.lineTo(X(H), X(v));
      g.stroke();
    }
    // Solids, tallest drawn last and brightest; low cover warmer.
    const solids = map.boxes.filter((b) => b.collide !== false && b.size[1] > 0.4 && b.pos[1] + b.size[1] / 2 > 0.5 && b.size[0] < 80 && b.size[2] < 80);
    solids.sort((a, b) => a.pos[1] + a.size[1] / 2 - (b.pos[1] + b.size[1] / 2));
    for (const b of solids) {
      const top = b.pos[1] + b.size[1] / 2;
      const t = Math.min(1, top / 8);
      g.fillStyle = top < 1.6 ? "rgba(214, 170, 120, 0.72)" : `rgb(${Math.round(92 + 80 * t)},${Math.round(102 + 80 * t)},${Math.round(116 + 80 * t)})`;
      const yaw = b.rot ? 2 * Math.atan2(b.rot[1], b.rot[3]) : 0;
      g.save();
      g.translate(X(b.pos[0]), X(b.pos[2]));
      g.rotate(-yaw);
      g.fillRect((-b.size[0] / 2) * PPM, (-b.size[2] / 2) * PPM, b.size[0] * PPM, b.size[2] * PPM);
      g.restore();
    }
    for (const cy of map.cylinders ?? []) {
      if (cy.collide === false) continue;
      g.fillStyle = "rgb(150, 158, 170)";
      g.beginPath();
      g.arc(X((cy.from[0] + cy.to[0]) / 2), X((cy.from[2] + cy.to[2]) / 2), Math.max(2, cy.radius * PPM), 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = "rgba(255,255,255,0.25)";
    g.lineWidth = 2;
    g.strokeRect(X(-H), X(-H), H * 2 * PPM, H * 2 * PPM);
    this.plan?.remove();
    this.world.append(c);
    this.plan = c;
    this.planHalf = half;
  }

  /** An enemy fired: show them for a moment. */
  ping(id: string) {
    this.spotted.set(id, this.clock);
  }

  set visible(on: boolean) {
    this.el.classList.toggle("hidden", !on);
  }

  private marker(i: number, kind: Marker["kind"], color: number): Marker {
    let m = this.pool[i];
    if (!m) {
      m = { el: h("i", { class: "mm-dot" }), kind: "", color: -1 };
      this.markers.append(m.el);
      this.pool.push(m);
    }
    if (m.kind !== kind) {
      m.kind = kind;
      m.el.className = `mm-dot ${kind}`;
    }
    if (m.color !== color) {
      m.color = color;
      m.el.style.setProperty("--c", css(color));
    }
    return m;
  }

  update(dt: number, me: RadarPlayer, others: RadarPlayer[], teamMode: boolean, rotate: boolean) {
    this.clock += dt;
    if (!this.plan || this.el.classList.contains("hidden")) return;
    if (!this.size) this.size = this.el.clientWidth || 184;
    const r = this.size / 2;
    const scale = r / RANGE; // css px per metre
    const rot = rotate ? me.yaw : 0;
    const cos = Math.cos(rot),
      sin = Math.sin(rot);
    // World → radar: centre on me, turn so my forward points up.
    const k = scale / PPM;
    this.world.style.transform = `translate(${r.toFixed(2)}px,${r.toFixed(2)}px) rotate(${rot.toFixed(4)}rad) scale(${k.toFixed(4)}) translate(${(-(me.x + this.planHalf) * PPM).toFixed(2)}px,${(-(me.z + this.planHalf) * PPM).toFixed(2)}px)`;
    this.self.style.transform = rotate ? "" : `rotate(${(-me.yaw).toFixed(4)}rad)`;

    let n = 0;
    const myTeam = me.p.color;
    const edge = r - 7;
    for (const o of others) {
      if (!o.p.alive || o.p.pending) continue;
      const friend = teamMode && o.p.color === myTeam;
      let alpha = 1;
      if (!friend) {
        const at = this.spotted.get(o.p.id);
        if (at === undefined) continue;
        const age = this.clock - at;
        if (age > SPOT_TIME) {
          this.spotted.delete(o.p.id);
          continue;
        }
        alpha = Math.min(1, (SPOT_TIME - age) / 0.6);
      }
      const dx = o.x - me.x,
        dz = o.z - me.z;
      let sx = (dx * cos - dz * sin) * scale;
      let sy = (dx * sin + dz * cos) * scale;
      const d = Math.hypot(sx, sy);
      if (d > edge) {
        if (!friend) continue; // enemies only inside the radar
        sx *= edge / d;
        sy *= edge / d;
        alpha = 0.7;
      }
      const m = this.marker(n++, friend ? "friend" : "enemy", friend || teamMode ? o.p.color : 0xff4d5e);
      m.el.style.transform = `translate(${(r + sx).toFixed(1)}px,${(r + sy).toFixed(1)}px) rotate(${(rot - o.yaw).toFixed(3)}rad)`;
      m.el.style.opacity = alpha.toFixed(2);
    }
    for (let i = n; i < this.pool.length; i++) if (this.pool[i].el.style.opacity !== "0") this.pool[i].el.style.opacity = "0";

    // North marker rides the ring: world north (−z) sits `rot` clockwise from straight up.
    const rr = r - 1;
    this.north.style.transform = `translate(${(Math.sin(rot) * rr).toFixed(1)}px, ${(-Math.cos(rot) * rr).toFixed(1)}px)`;
  }

  reset() {
    this.spotted.clear();
    this.size = 0;
  }
}
